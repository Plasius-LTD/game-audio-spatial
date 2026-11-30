import { ACOUSTIC_QUALITY_PROFILES } from "./quality.js";
import { blendPaths, buildRays, neutralEstimate, validateTraceResult } from "./sampling.js";
import type { AcousticEmitter, AcousticOcclusionScheduler, AcousticSchedulerOptions, AcousticTraceRequest, AcousticTraceResult, AcousticUpdateReport, AcousticVector3, AcousticWorldRevision, SampledAcousticEstimate } from "./types.js";
import { boundedNumber, equalVector, identifier, quality, revision, vector } from "./validation.js";

interface EmitterState {
  emitter: AcousticEmitter;
  poseVersion: number;
  dirty: boolean;
  lastAttemptMs: number;
  estimate?: SampledAcousticEstimate;
}
interface SelectedEmitter {
  id: string;
  state: EmitterState;
  poseVersion: number;
  requests: readonly AcousticTraceRequest[];
  results: Array<AcousticTraceResult | null | undefined>;
}
interface MutableReport {
  queriesStarted: number;
  failedQueries: number;
  estimatesApplied: number;
  discardedEstimates: number;
  skipped?: AcousticUpdateReport["skipped"];
}
function report(skipped?: AcousticUpdateReport["skipped"]): MutableReport {
  return { queriesStarted: 0, failedQueries: 0, estimatesApplied: 0, discardedEstimates: 0, ...(skipped ? { skipped } : {}) };
}
function normalizeEmitter(input: AcousticEmitter): AcousticEmitter {
  identifier(input.id);
  const position = vector(input.position);
  const radiusMeters = boundedNumber(input.radiusMeters ?? 0.15, "source radius", 0, 1e6);
  if (input.ignoreColliderIds !== undefined && (!Array.isArray(input.ignoreColliderIds) || input.ignoreColliderIds.length > 64)) throw new RangeError("Invalid emitter collider exclusions.");
  const ignoreColliderIds = Object.freeze((input.ignoreColliderIds ?? []).map(identifier));
  return Object.freeze({ id: input.id, position, radiusMeters, ignoreColliderIds });
}
function sameEmitter(a: AcousticEmitter, b: AcousticEmitter): boolean {
  return equalVector(a.position, b.position) && a.radiusMeters === b.radiusMeters && a.ignoreColliderIds?.length === b.ignoreColliderIds?.length && (a.ignoreColliderIds ?? []).every((id, i) => id === b.ignoreColliderIds?.[i]);
}

/**
 * Samples the host collision world without blocking playback. One batch is active at a time;
 * unresolved non-cooperative queries continue consuming concurrency until they actually settle.
 */
export function createAcousticOcclusionScheduler(options: AcousticSchedulerOptions): AcousticOcclusionScheduler {
  const world = options.world;
  if (!world || typeof world.traceSegment !== "function" || typeof world.getRevision !== "function") throw new TypeError("A collision-world query port is required.");
  boundedNumber(world.metersPerUnit, "metres per unit", 1e-9, 1e9);
  if (typeof options.enabled !== "boolean") throw new TypeError("A resolved acoustic rollout flag is required.");
  const maxEmitters = boundedNumber(options.maxEmitters ?? 256, "emitter cap", 1, 4096, true);
  const maxQueries = boundedNumber(options.maxQueriesPerUpdate ?? 1024, "query cap", 1, 1024, true);
  const maxEmitterUpdates = boundedNumber(options.maxEmittersPerUpdate ?? 4096, "emitter update cap", 1, 4096, true);
  const maxConcurrent = boundedNumber(options.maxConcurrentQueries ?? 8, "concurrency cap", 1, 64, true);
  const timeoutMs = boundedNumber(options.queryTimeoutMs ?? 100, "query timeout", 1, 5000);
  const maxUpdateMs = boundedNumber(options.maxUpdateMs ?? 250, "batch timeout", 1, 10_000);
  const emitters = new Map<string, EmitterState>();
  let selectedQuality = quality(options.quality ?? ACOUSTIC_QUALITY_PROFILES.high);
  let listener: AcousticVector3 = Object.freeze([0, 0, 0]);
  let listenerVersion = 0; let generation = 0; let cursor = 0;
  let enabled = options.enabled; let disposed = false; let inFlight = false;
  let outstandingQueries = 0; let activeBatch: AbortController | undefined;

  const assertActive = (): void => { if (disposed) throw new Error("Acoustic scheduler is disposed."); };
  const markDirty = (): void => { for (const state of emitters.values()) state.dirty = true; };
  const emit = (id: string, estimate: SampledAcousticEstimate): void => {
    try { options.onEstimate?.(id, estimate); } catch { /* Host diagnostics must not break sampling. */ }
  };
  const safeRevision = (): AcousticWorldRevision => {
    try { return revision(world.getRevision()); } catch { return "unavailable"; }
  };

  const trace = (request: AcousticTraceRequest, expectedRevision: AcousticWorldRevision, batch: AbortController, counters: MutableReport): Promise<AcousticTraceResult | null> => {
    if (batch.signal.aborted || outstandingQueries >= maxConcurrent) return Promise.resolve(null);
    return new Promise(resolve => {
      let finished = false;
      const controller = new AbortController();
      const finish = (result: AcousticTraceResult | null): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        batch.signal.removeEventListener("abort", onAbort);
        if (result === null) counters.failedQueries += 1;
        resolve(result);
      };
      const onAbort = (): void => { controller.abort(); finish(null); };
      const timer = setTimeout(onAbort, timeoutMs);
      batch.signal.addEventListener("abort", onAbort, { once: true });
      outstandingQueries += 1; counters.queriesStarted += 1;
      let raw: AcousticTraceResult | Promise<AcousticTraceResult>;
      try { raw = world.traceSegment({ ...request, signal: controller.signal }); }
      catch { outstandingQueries -= 1; finish(null); return; }
      // Do not release a concurrency slot merely because a non-cooperative query timed out.
      void Promise.resolve(raw).then(result => {
        outstandingQueries -= 1;
        if (finished) return;
        try { finish(validateTraceResult(result, expectedRevision, request.maxHits)); }
        catch { finish(null); }
      }, () => { outstandingQueries -= 1; finish(null); });
    });
  };

  return {
    setListener(position) {
      assertActive(); const next = vector(position);
      if (!equalVector(listener, next)) { listener = next; listenerVersion += 1; }
    },
    upsertEmitter(input) {
      assertActive(); const emitter = normalizeEmitter(input); const existing = emitters.get(emitter.id);
      if (existing) {
        if (!sameEmitter(existing.emitter, emitter)) { existing.emitter = emitter; existing.poseVersion += 1; }
        return;
      }
      if (emitters.size >= maxEmitters) throw new RangeError("Acoustic emitter capacity reached.");
      const state: EmitterState = { emitter, poseVersion: 0, dirty: true, lastAttemptMs: Number.NEGATIVE_INFINITY };
      if (!enabled) state.estimate = neutralEstimate(safeRevision());
      emitters.set(emitter.id, state);
    },
    removeEmitter(id) { return emitters.delete(id); },
    setQuality(profile) {
      assertActive(); selectedQuality = quality(profile); generation += 1; markDirty(); activeBatch?.abort();
    },
    setEnabled(value) {
      assertActive(); if (typeof value !== "boolean") throw new TypeError("Invalid acoustic rollout flag.");
      if (enabled === value) return;
      enabled = value; generation += 1; markDirty(); activeBatch?.abort();
      if (!enabled) for (const [id, state] of emitters) { state.estimate = neutralEstimate(safeRevision()); emit(id, state.estimate); }
    },
    async update(nowMs, updateOptions = {}) {
      boundedNumber(nowMs, "update timestamp", 0, Number.MAX_SAFE_INTEGER);
      if (disposed) return report("disposed");
      if (!enabled) return report("disabled");
      if (updateOptions.signal?.aborted) return report("cancelled");
      if (inFlight) return report("in-flight");
      if (outstandingQueries >= maxConcurrent) return report("backpressure");
      let worldRevision: AcousticWorldRevision;
      try { worldRevision = revision(world.getRevision()); } catch { return report("world-unavailable"); }
      const counters = report();
      const capturedGeneration = generation; const capturedListenerVersion = listenerVersion;
      const batch = new AbortController();
      const selected: SelectedEmitter[] = [];
      const entries = [...emitters.entries()];
      let queriesLeft = Math.min(maxQueries, selectedQuality.maxQueriesPerUpdate);
      const raysPerEmitter = Math.min(selectedQuality.raysPerEmitter, queriesLeft);
      const emitterLimit = Math.min(maxEmitterUpdates, selectedQuality.maxEmittersPerUpdate);
      let inspected = 0;
      while (inspected < entries.length && selected.length < emitterLimit && queriesLeft >= raysPerEmitter) {
        const index = (cursor + inspected) % entries.length; inspected += 1;
        const [id, state] = entries[index]!;
        const due = state.dirty || nowMs < state.lastAttemptMs || nowMs - state.lastAttemptMs >= selectedQuality.updateIntervalMs;
        if (!due) continue;
        state.dirty = false; state.lastAttemptMs = nowMs;
        const requests = buildRays(state.emitter, listener, raysPerEmitter, world.metersPerUnit, { fidelity: selectedQuality.id, maxHits: selectedQuality.maxHitsPerRay });
        selected.push({ id, state, poseVersion: state.poseVersion, requests, results: new Array<AcousticTraceResult | null | undefined>(requests.length).fill(undefined) });
        queriesLeft -= requests.length;
      }
      if (entries.length > 0) cursor = (cursor + inspected) % entries.length;
      if (selected.length === 0) return counters;
      inFlight = true; activeBatch = batch;
      const abortBatch = (): void => { batch.abort(); };
      updateOptions.signal?.addEventListener("abort", abortBatch, { once: true });
      const deadline = setTimeout(abortBatch, maxUpdateMs);
      const tasks = selected.flatMap(item => item.requests.map((request, index) => ({ item, request, index })));
      let taskIndex = 0;
      const worker = async (): Promise<void> => {
        while (!batch.signal.aborted && taskIndex < tasks.length) {
          const task = tasks[taskIndex++]!;
          task.item.results[task.index] = await trace(task.request, worldRevision, batch, counters);
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(maxConcurrent, tasks.length) }, () => worker()));
        for (const item of selected) {
          let freshWorld = false;
          try { freshWorld = revision(world.getRevision()) === worldRevision; } catch { /* Retain previous estimates. */ }
          const fresh = !disposed && enabled && !batch.signal.aborted && generation === capturedGeneration && listenerVersion === capturedListenerVersion && freshWorld && emitters.get(item.id) === item.state && item.state.poseVersion === item.poseVersion;
          if (!fresh || item.results.some(result => result === null || result === undefined)) {
            counters.discardedEstimates += 1;
            continue;
          }
          const result = blendPaths(item.results as AcousticTraceResult[], worldRevision);
          item.state.estimate = result; counters.estimatesApplied += 1; emit(item.id, result);
        }
      } finally {
        clearTimeout(deadline); updateOptions.signal?.removeEventListener("abort", abortBatch);
        inFlight = false; activeBatch = undefined;
      }
      return counters;
    },
    getEstimate: id => emitters.get(id)?.estimate,
    getSnapshot: () => Object.freeze({ enabled, disposed, quality: selectedQuality.id, emitterCount: emitters.size, inFlight, outstandingQueries }),
    dispose() { if (disposed) return; disposed = true; generation += 1; activeBatch?.abort(); emitters.clear(); },
  };
}
