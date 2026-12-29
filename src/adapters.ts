import { isAcousticId } from "./materials.js";
import { isAcousticPosition, normalizeAcousticObstacle, sampleAcousticScene, type AcousticObstacleBounds, type AcousticObstacleSample, type AcousticPosition } from "./direct-path.js";
import { sampleAcousticPropagation, type AcousticPathSample, type AcousticPropagationEstimate, type AcousticPropagationInput, type AcousticSceneSnapshot } from "./propagation.js";

/** Projection must explicitly convert host units/transforms to world metres. */
export function projectAcousticObjects<T>(objects: readonly T[], project: (object: T) => AcousticObstacleBounds | undefined, maximumObjects = 64): {
  readonly obstacles: readonly AcousticObstacleBounds[]; readonly processedCount: number; readonly omittedCount: number;
} {
  if (!Array.isArray(objects) || typeof project !== "function" || !Number.isInteger(maximumObjects) || maximumObjects < 0 || maximumObjects > 256) throw new RangeError("Invalid acoustic projection budget");
  const processedCount = Math.min(objects.length, maximumObjects);
  const obstacles: AcousticObstacleBounds[] = [];
  for (let index = 0; index < processedCount; index++) {
    const obstacle = project(objects[index]!);
    if (obstacle !== undefined) obstacles.push(normalizeAcousticObstacle(obstacle));
  }
  return Object.freeze({ obstacles: Object.freeze(obstacles), processedCount, omittedCount: objects.length - processedCount });
}

export type AcousticAdapterInput = Omit<AcousticPropagationInput, "obstacles" | "zones" | "portals" | "pathSample" | "enabled">;
/** Budgets apply to all returned paths combined. Query implementations must honor cancellation. */
export interface AcousticQueryContext {
  readonly signal: AbortSignal; readonly maximumObstacles: number; readonly maximumPaths: number; readonly snapshotId?: string;
}
export interface AcousticSceneAdapterPorts<Source> {
  project(source: Source, context: AcousticQueryContext): AcousticSceneSnapshot | Promise<AcousticSceneSnapshot>;
  samplePaths?(source: Source, input: AcousticAdapterInput, context: AcousticQueryContext): readonly AcousticPathSample[] | Promise<readonly AcousticPathSample[]>;
}
export interface AcousticSamplingControls {
  readonly enabled?: boolean; readonly signal?: AbortSignal; readonly nowEpochMs?: number; readonly deadlineEpochMs?: number;
  readonly maximumSnapshotAgeMs?: number; readonly maximumObstacles?: number; readonly maximumPaths?: number; readonly timeoutMs?: number;
}
export interface AcousticSamplingResult {
  readonly status: "sampled" | "disabled" | "skipped" | "stale" | "cancelled" | "timeout" | "unavailable";
  readonly estimate: AcousticPropagationEstimate; readonly sampledPathCount: number; readonly sampledObstacleCount: number;
}

/** Bounded dependency isolation. Timed-out providers retain capacity until their actual work settles. */
export function createAcousticSceneAdapter<Source>(ports: AcousticSceneAdapterPorts<Source>, options: { maximumConcurrentSamples?: number } = {}) {
  const maximumConcurrent = options.maximumConcurrentSamples ?? 4;
  if (!ports || typeof ports.project !== "function" || (ports.samplePaths !== undefined && typeof ports.samplePaths !== "function")
    || !Number.isInteger(maximumConcurrent) || maximumConcurrent < 1 || maximumConcurrent > 32) throw new RangeError("Invalid acoustic adapter");
  let active = 0;
  return {
    async sample(source: Source, input: AcousticAdapterInput, controls: AcousticSamplingControls = {}): Promise<AcousticSamplingResult> {
      const maximumObstacles = controls.maximumObstacles ?? 64, maximumPaths = controls.maximumPaths ?? 4;
      const maximumAge = controls.maximumSnapshotAgeMs ?? 250, timeout = controls.timeoutMs ?? 8;
      const fixedNow = controls.nowEpochMs;
      const readClock = () => fixedNow ?? Date.now();
      const now = readClock();
      if (!Number.isInteger(maximumObstacles) || maximumObstacles < 0 || maximumObstacles > 256
        || !Number.isInteger(maximumPaths) || maximumPaths < 0 || maximumPaths > 4
        || !Number.isFinite(maximumAge) || maximumAge < 0 || maximumAge > 60_000 || !Number.isFinite(timeout) || timeout <= 0 || timeout > 1000
        || !Number.isFinite(now) || (controls.deadlineEpochMs !== undefined && !Number.isFinite(controls.deadlineEpochMs))
        || (controls.enabled !== undefined && typeof controls.enabled !== "boolean")
        || (controls.signal !== undefined && (!controls.signal || typeof controls.signal.aborted !== "boolean" || typeof controls.signal.addEventListener !== "function" || typeof controls.signal.removeEventListener !== "function"))) throw new RangeError("Invalid acoustic sampling controls");
      const clear = sampleAcousticScene({ ...input, obstacles: [], enabled: false });
      const fallback = (status: AcousticSamplingResult["status"], reason: string): AcousticSamplingResult => Object.freeze({ status,
        estimate: Object.freeze({ ...clear, portalIds: Object.freeze([]), zoneIds: Object.freeze([]), reasonCodes: Object.freeze([...clear.reasonCodes, reason]) }), sampledPathCount: 0, sampledObstacleCount: 0 });
      if (controls.enabled === false) return fallback("disabled", "occlusion-disabled");
      if (maximumObstacles === 0) return fallback("skipped", "sampling-budget-exhausted");
      if (controls.signal?.aborted) return fallback("cancelled", "sampling-cancelled");
      if (active >= maximumConcurrent) return fallback("skipped", "sampling-capacity-limited");
      const duration = Math.min(timeout, controls.deadlineEpochMs === undefined ? timeout : controls.deadlineEpochMs - now);
      if (duration <= 0) return fallback("timeout", "sampling-timeout");
      const controller = new AbortController();
      let terminal: "cancelled" | "timeout" | undefined;
      let rejectAbort!: () => void;
      const cancelled = new Promise<never>((_resolve, reject) => { rejectAbort = () => reject(new Error("Acoustic sampling cancelled")); });
      controller.signal.addEventListener("abort", rejectAbort, { once: true });
      const abort = () => { terminal = "cancelled"; controller.abort(); };
      controls.signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(() => { terminal = "timeout"; controller.abort(); }, duration);
      const context: AcousticQueryContext = { signal: controller.signal, maximumObstacles, maximumPaths };
      const assertActive = () => { if (controller.signal.aborted) throw new Error("Acoustic sampling cancelled"); };
      active++;
      const work = (async (): Promise<AcousticSamplingResult> => {
        const snapshot = await ports.project(source, context);
        assertActive();
        if (!snapshot || !isAcousticId(snapshot.snapshotId) || !Number.isFinite(snapshot.capturedAtEpochMs) || !Array.isArray(snapshot.obstacles)
          || (snapshot.truncated !== undefined && typeof snapshot.truncated !== "boolean")) throw new RangeError("Invalid acoustic snapshot");
        const capturedAt = snapshot.capturedAtEpochMs;
        const isFresh = () => {
          const age = readClock() - capturedAt;
          return age >= 0 && age <= maximumAge;
        };
        if (!isFresh()) return fallback("stale", "stale-snapshot");
        const bounds = snapshot.obstacles.slice(0, maximumObstacles);
        let paths: readonly AcousticPathSample[] = [];
        if (ports.samplePaths && maximumPaths > 0) {
          paths = await ports.samplePaths(source, input, { ...context, snapshotId: snapshot.snapshotId });
          assertActive();
          if (!isFresh()) return fallback("stale", "stale-snapshot");
        }
        if (!Array.isArray(paths) || paths.length > maximumPaths) throw new RangeError("Acoustic path budget exceeded");
        let sampledObstacleCount = 0;
        for (const path of paths) {
          if (!path || !Array.isArray(path.obstacles)) throw new RangeError("Invalid acoustic query result");
          sampledObstacleCount += path.obstacles.length;
        }
        if (sampledObstacleCount > maximumObstacles) throw new RangeError("Acoustic query obstacle budget exceeded");
        const projected = { ...input, obstacles: bounds, zones: snapshot.zones, portals: snapshot.portals };
        let estimate = sampleAcousticPropagation({ ...projected, ...(paths[0] ? { pathSample: paths[0] } : {}) });
        for (const path of paths.slice(1)) {
          const candidate = sampleAcousticPropagation({ ...projected, pathSample: path });
          if (candidate.gain > estimate.gain) estimate = candidate;
        }
        if (snapshot.truncated || snapshot.obstacles.length > bounds.length) estimate = Object.freeze({ ...estimate, reasonCodes: Object.freeze([...estimate.reasonCodes, "obstacle-budget-exhausted"]) });
        return Object.freeze({ status: "sampled", estimate, sampledPathCount: paths.length || 1,
          sampledObstacleCount: paths.length ? sampledObstacleCount : bounds.length });
      })().then(value => { active--; return value; }, error => { active--; throw error; });
      try { return await Promise.race([work, cancelled]); }
      catch (error) { return fallback(terminal ?? "unavailable", terminal ? `sampling-${terminal}` : error instanceof RangeError ? "adapter-contract-invalid" : "adapter-unavailable"); }
      finally {
        clearTimeout(timer); controller.signal.removeEventListener("abort", rejectAbort); controls.signal?.removeEventListener("abort", abort);
      }
    },
  };
}

/** Structural subset of @plasius/gpu-physics/collision's existing sweep API. */
export interface AcousticPhysicsSweepPort {
  sweepSphereAabb(moving: { readonly center: AcousticPosition; readonly radius: number }, displacement: AcousticPosition,
    target: Pick<AcousticObstacleBounds, "min" | "max">): { readonly time: number } | null;
}

/** Adapt committed body bounds through existing forward/reverse physics sweeps, never custom collision. */
export function createPhysicsAcousticPathSampler<Source>(ports: AcousticPhysicsSweepPort & {
  readBodies(source: Source): readonly AcousticObstacleBounds[]; readonly rayRadiusMeters?: number;
}) {
  const radius = ports?.rayRadiusMeters ?? 0.001;
  if (!ports || typeof ports.sweepSphereAabb !== "function" || typeof ports.readBodies !== "function" || !Number.isFinite(radius) || radius <= 0 || radius > 1) throw new RangeError("Invalid acoustic physics port");
  return (source: Source, input: AcousticAdapterInput, context: AcousticQueryContext): readonly AcousticPathSample[] => {
    if (!isAcousticPosition(input.listener) || !isAcousticPosition(input.emitter) || !Number.isInteger(context.maximumObstacles) || context.maximumObstacles < 0 || context.maximumObstacles > 256
      || !Number.isInteger(context.maximumPaths) || context.maximumPaths < 0 || context.maximumPaths > 4) throw new RangeError("Invalid acoustic physics query");
    if (context.signal.aborted) throw new DOMException("Acoustic query cancelled", "AbortError");
    if (context.maximumObstacles === 0 || context.maximumPaths === 0) return Object.freeze([]);
    const delta: AcousticPosition = [input.emitter[0] - input.listener[0], input.emitter[1] - input.listener[1], input.emitter[2] - input.listener[2]];
    const reverse: AcousticPosition = [-delta[0], -delta[1], -delta[2]];
    const distance = Math.hypot(...delta), bodies = ports.readBodies(source);
    if (!Array.isArray(bodies)) throw new RangeError("Invalid acoustic physics bounds");
    const samples: AcousticObstacleSample[] = [];
    if (distance > 0) for (const value of bodies.slice(0, context.maximumObstacles)) {
      const body = normalizeAcousticObstacle(value);
      const enter = ports.sweepSphereAabb({ center: input.listener, radius }, delta, body);
      if (!enter) continue;
      const exit = ports.sweepSphereAabb({ center: input.emitter, radius }, reverse, body);
      if (!exit || ![enter.time, exit.time].every(time => Number.isFinite(time) && time >= 0 && time <= 1)) throw new RangeError("Invalid acoustic physics interval");
      const thicknessMeters = Math.max(0, 1 - exit.time - enter.time) * distance;
      if (thicknessMeters > 0) samples.push({ obstacleId: body.obstacleId, material: body.material, thicknessMeters });
    }
    return Object.freeze([Object.freeze({ pathId: "physics-direct", distanceMeters: distance, obstacles: Object.freeze(samples),
      ...(input.portalIds ? { portalIds: input.portalIds } : {}), truncated: bodies.length > context.maximumObstacles })]);
  };
}
