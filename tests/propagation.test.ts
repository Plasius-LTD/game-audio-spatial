import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ACOUSTIC_MATERIALS as materials, normalizeAcousticMaterial, sampleAcousticScene,
  sampleAcousticPropagation, smoothAcousticPropagation, createAcousticSceneAdapter,
  projectAcousticObjects, createPhysicsAcousticPathSampler, smoothAcousticParameters, type AcousticSceneSnapshot } from "../src/index.js";

const listener = [-3, 0, 0] as const, emitter = [3, 0, 0] as const;
const wall = { obstacleId: "wall", min: [-0.2, -1, -1] as const, max: [0.2, 1, 1] as const, material: materials.stone };
const zones = [{ zoneId: "a", reverbSend: 0.3 }, { zoneId: "b", reverbSend: 0.2 }];
const door = { portalId: "door", zoneA: "a", zoneB: "b", openFraction: 1, material: materials.sealedBarrier, thicknessMeters: 0.2, kind: "door" as const };
const scene = { listener, emitter, obstacles: [], zones, portals: [door], portalIds: ["door"], listenerZoneId: "a", emitterZoneId: "b", emitterRadiusMeters: 0.5 };
const snapshot: AcousticSceneSnapshot = { snapshotId: "frame-1", capturedAtEpochMs: 100, obstacles: [wall], zones, portals: [door] };
afterEach(() => { vi.useRealTimers(); });

describe("portable acoustic propagation", () => {
  it("normalizes material defaults and keeps distance separate from obstruction", () => {
    expect(normalizeAcousticMaterial({ materialId: "custom", transmission: 2, absorption: -1 })).toMatchObject({ transmission: 1, absorption: 0, lowPassHz: 20000 });
    expect(() => normalizeAcousticMaterial({ materialId: "bad/id" })).toThrow();
    expect(() => normalizeAcousticMaterial({ absorption: NaN })).toThrow();
    const direct = sampleAcousticScene({ listener, emitter, obstacles: [wall] });
    expect(direct.distanceGain).toBeGreaterThan(direct.gain);
    expect(direct.reverbSend).toBe(0);
    expect(sampleAcousticScene({ listener, emitter, obstacles: [], emitterRadiusMeters: 1 }).spread).toBeGreaterThan(0);
    expect(smoothAcousticParameters(direct, direct, 0)).toEqual({ gain: direct.gain, lowPassHz: direct.lowPassHz, pan: direct.pan });
    expect(normalizeAcousticMaterial()).toMatchObject({ transmission: 1, absorption: 0 });
    expect(() => normalizeAcousticMaterial({ hardClip: "yes" } as never)).toThrow();
  });
  it("models open/closed doors and disconnected zones without suppressing disabled fallback", () => {
    const open = sampleAcousticPropagation(scene);
    const closed = sampleAcousticPropagation({ ...scene, portals: [{ ...door, openFraction: 0 }] });
    const partial = sampleAcousticPropagation({ ...scene, portals: [{ ...door, openFraction: 0.5 }] });
    expect(open.gain).toBeCloseTo(open.distanceGain);
    expect(open.reverbSend).toBeGreaterThan(0);
    expect(open.spread).toBeGreaterThan(0);
    expect(closed).toMatchObject({ hardClipped: true, gain: 0 });
    expect(partial.gain).toBeGreaterThan(0); expect(partial.gain).toBeLessThan(open.gain);
    expect(sampleAcousticPropagation({ ...scene, portalIds: [] }).reasonCodes).toContain("disconnected-zones");
    const disabled = sampleAcousticPropagation({ ...scene, portalIds: [], enabled: false });
    expect(disabled.gain).toBe(disabled.distanceGain); expect(disabled.pan).toBeGreaterThan(0);
  });
  it("uses host path thickness instead of double-counting bounds and validates scene contracts", () => {
    const sampled = sampleAcousticPropagation({ ...scene, obstacles: [wall], pathSample: { pathId: "ray", distanceMeters: 7,
      portalIds: ["door"], obstacles: [{ obstacleId: "thin", material: materials.glass, thicknessMeters: 0.1 }] } });
    expect(sampled.obstacleIds).toEqual(["thin"]);
    expect(sampled.lowPassHz).toBe(5200);
    for (const invalid of [{ ...scene, portals: [{ ...door, openFraction: -1 }] }, { ...scene, zones: [...zones, zones[0]] },
      { ...scene, portalIds: ["missing"] }, { ...scene, emitterZoneId: "missing" }, { ...scene, emitterRadiusMeters: -1 },
      { ...scene, pathSample: { pathId: "short", distanceMeters: 1, obstacles: [] } }]) expect(() => sampleAcousticPropagation(invalid as never)).toThrow(RangeError);
    for (const invalid of [{ ...scene, zones: Array(65).fill(zones[0]) }, { ...scene, portals: Array(129).fill(door) },
      { ...scene, zones: [{ zoneId: "a", reverbSend: 2 }, zones[1]] },
      { ...scene, portalIds: ["door", "door"] }, { ...scene, portals: [{ ...door, zoneB: "missing" }] },
      { ...scene, portals: [{ ...door, thicknessMeters: -1 }] },
      { ...scene, pathSample: { pathId: "bad-hit", distanceMeters: 6, obstacles: [{ obstacleId: "hit", thicknessMeters: -1, material: materials.wood }] } }]) expect(() => sampleAcousticPropagation(invalid as never)).toThrow();
    expect(sampleAcousticPropagation({ listener, emitter, obstacles: [] }).reverbSend).toBe(0);
  });
  it("smooths spread/wet/distance hints and keeps sealed paths silent", () => {
    const target = sampleAcousticPropagation(scene);
    const previous = { ...target, gain: 0.1, distanceGain: 0.1, spread: 0, reverbSend: 0 };
    const next = smoothAcousticPropagation(previous, target, 0.1);
    expect(next.gain).toBeGreaterThan(previous.gain); expect(next.gain).toBeLessThan(target.gain);
    expect(next.reverbSend).toBeGreaterThan(0); expect(next.spread).toBeGreaterThan(0);
    expect(smoothAcousticPropagation(previous, { ...target, hardClipped: true, gain: 0 }, 0.1).gain).toBe(0);
    expect(() => smoothAcousticPropagation(previous, { ...target, reverbSend: NaN }, 0.1)).toThrow();
  });
});

describe("scene/physics adapter budgets", () => {
  it.each([
    // The clock advances only inside the providers, independently of the timeout timer.
    { name: "fresh during projection", capture: 1001, projection: 1002, paths: 1002, status: "sampled", calls: 1 },
    { name: "expired during projection", capture: 1000, projection: 1251, paths: 1251, status: "stale", calls: 0 },
    { name: "expired during path sampling", capture: 1000, projection: 1200, paths: 1251, status: "stale", calls: 1 },
    { name: "exact maximum age", capture: 1000, projection: 1200, paths: 1250, status: "sampled", calls: 1 },
    { name: "future at projection", capture: 1003, projection: 1002, paths: 1003, status: "stale", calls: 0 },
    { name: "clock moved behind capture", capture: 1000, projection: 1002, paths: 999, status: "stale", calls: 1 },
    { name: "explicit fixed clock", capture: 1000, projection: 1400, paths: 1500, status: "sampled", calls: 1, fixed: 1000 },
  ])("checks snapshot freshness after awaits: $name", async ({ capture, projection, paths, status, calls, fixed }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1000);
    const samplePaths = vi.fn(async () => {
      await Promise.resolve();
      vi.setSystemTime(paths);
      return [];
    });
    const adapter = createAcousticSceneAdapter({
      async project() {
        await Promise.resolve();
        vi.setSystemTime(projection);
        return { ...snapshot, capturedAtEpochMs: capture };
      },
      samplePaths,
    });
    const result = await adapter.sample(null, { listener, emitter }, {
      maximumSnapshotAgeMs: 250, timeoutMs: 1000, ...(fixed === undefined ? {} : { nowEpochMs: fixed }),
    });
    expect(result.status).toBe(status);
    expect(samplePaths).toHaveBeenCalledTimes(calls);
    if (status === "stale") expect(result.estimate.reasonCodes).toContain("stale-snapshot");
  });

  it("projects only a bounded prefix and validates world bounds", () => {
    const project = vi.fn((id: number) => id === 2 ? undefined : { ...wall, obstacleId: `wall-${id}` });
    const result = projectAcousticObjects([1, 2, 3], project, 2);
    expect(result).toMatchObject({ processedCount: 2, omittedCount: 1 });
    expect(result.obstacles).toHaveLength(1); expect(project).toHaveBeenCalledTimes(2);
    expect(() => projectAcousticObjects([1], () => ({ ...wall, min: [9, 0, 0] }), 1)).toThrow();
  });
  it("samples fresh snapshots, bounds obstacles and skips stale/disabled/zero-budget work", async () => {
    const project = vi.fn((source: AcousticSceneSnapshot) => source);
    const adapter = createAcousticSceneAdapter({ project });
    const fresh = await adapter.sample({ ...snapshot, obstacles: [wall, wall] }, { listener, emitter }, { nowEpochMs: 110, maximumObstacles: 1 });
    expect(fresh.status).toBe("sampled"); expect(fresh.estimate.reasonCodes).toContain("obstacle-budget-exhausted");
    expect((await adapter.sample(snapshot, { listener, emitter }, { nowEpochMs: 500, maximumSnapshotAgeMs: 50 })).status).toBe("stale");
    project.mockClear();
    expect((await adapter.sample(snapshot, { listener, emitter }, { enabled: false })).status).toBe("disabled");
    expect((await adapter.sample(snapshot, { listener, emitter }, { maximumObstacles: 0 })).status).toBe("skipped");
    expect(project).not.toHaveBeenCalled();
  });
  it("honors query paths, cancellation and deadlines without leaking adapter errors", async () => {
    const query = vi.fn(async () => [{ pathId: "clear", distanceMeters: 6, obstacles: [] }]);
    const adapter = createAcousticSceneAdapter({ project: (source: AcousticSceneSnapshot) => source, samplePaths: query });
    expect((await adapter.sample(snapshot, { listener, emitter }, { nowEpochMs: 100 })).estimate.obstacleIds).toEqual([]);
    const controller = new AbortController(); controller.abort();
    expect((await adapter.sample(snapshot, { listener, emitter }, { signal: controller.signal })).status).toBe("cancelled");
    const failed = createAcousticSceneAdapter({ project: () => { throw new Error("private-world-content"); } });
    expect(JSON.stringify(await failed.sample(snapshot, { listener, emitter }))).not.toContain("private-world-content");
    vi.useFakeTimers();
    let finish!: (value: AcousticSceneSnapshot) => void;
    const slowQuery = vi.fn();
    const slow = createAcousticSceneAdapter({ project: () => new Promise<AcousticSceneSnapshot>(resolve => { finish = resolve; }), samplePaths: slowQuery });
    const pending = slow.sample(snapshot, { listener, emitter }, { nowEpochMs: 100, timeoutMs: 5 });
    await vi.advanceTimersByTimeAsync(6);
    expect((await pending).status).toBe("timeout");
    finish(snapshot); await Promise.resolve();
    expect(slowQuery).not.toHaveBeenCalled();
  });
  it("reuses injected physics sweep queries with bounded body work", () => {
    const sweepSphereAabb = vi.fn(() => ({ time: 0.25 }));
    const samplePaths = createPhysicsAcousticPathSampler({ sweepSphereAabb, readBodies: (source: typeof snapshot & { bodies: typeof wall[] }) => source.bodies });
    const paths = samplePaths({ ...snapshot, bodies: [wall, wall] }, { listener: [-2, 0, 0], emitter: [2, 0, 0] },
      { signal: new AbortController().signal, maximumObstacles: 1, maximumPaths: 4 });
    expect(paths[0].obstacles[0].thicknessMeters).toBe(2);
    expect(paths[0].truncated).toBe(true);
    expect(sweepSphereAabb).toHaveBeenCalledTimes(2);
  });
  it("validates controls, provider snapshots and query budgets", async () => {
    const adapter = createAcousticSceneAdapter({ project: () => snapshot });
    for (const controls of [{ maximumObstacles: -1 }, { maximumPaths: 5 }, { timeoutMs: 0 }, { maximumSnapshotAgeMs: -1 },
      { nowEpochMs: NaN }, { enabled: "true" }, { signal: {} }]) {
      await expect(adapter.sample(snapshot, { listener, emitter }, controls as never)).rejects.toThrow(RangeError);
    }
    expect(() => createAcousticSceneAdapter({ project: null } as never)).toThrow();
    expect(() => createAcousticSceneAdapter({ project: () => snapshot }, { maximumConcurrentSamples: 0 })).toThrow();
    expect((await adapter.sample(snapshot, { listener, emitter }, { nowEpochMs: 100, deadlineEpochMs: 99 })).status).toBe("timeout");
    expect((await adapter.sample(snapshot, { listener, emitter }, { nowEpochMs: 99 })).status).toBe("stale");
    const malformed = createAcousticSceneAdapter({ project: () => ({ ...snapshot, snapshotId: "bad/id" }) });
    expect((await malformed.sample(snapshot, { listener, emitter })).status).toBe("unavailable");
    const overBudget = createAcousticSceneAdapter({ project: () => snapshot, samplePaths: () => Array(5).fill({ pathId: "path", distanceMeters: 6, obstacles: [] }) });
    expect((await overBudget.sample(snapshot, { listener, emitter }, { nowEpochMs: 100 })).estimate.reasonCodes).toContain("adapter-contract-invalid");
    const alternatives = createAcousticSceneAdapter({ project: () => snapshot, samplePaths: () => [
      { pathId: "blocked", distanceMeters: 6, obstacles: [{ obstacleId: "sealed", thicknessMeters: 1, material: materials.sealedBarrier }] },
      { pathId: "clear", distanceMeters: 7, obstacles: [] },
    ] });
    expect((await alternatives.sample(snapshot, { listener, emitter }, { nowEpochMs: 100 })).estimate.pathId).toBe("clear");
  });
  it("retains capacity for an ignored abort and handles in-flight caller cancellation", async () => {
    vi.useFakeTimers();
    let finish!: (value: AcousticSceneSnapshot) => void;
    const project = vi.fn(() => new Promise<AcousticSceneSnapshot>(resolve => { finish = resolve; }));
    const adapter = createAcousticSceneAdapter({ project }, { maximumConcurrentSamples: 1 });
    const controller = new AbortController();
    const pending = adapter.sample(snapshot, { listener, emitter }, { nowEpochMs: 100, signal: controller.signal });
    controller.abort();
    expect((await pending).status).toBe("cancelled");
    expect((await adapter.sample(snapshot, { listener, emitter }, { nowEpochMs: 100 })).estimate.reasonCodes).toContain("sampling-capacity-limited");
    expect(project).toHaveBeenCalledTimes(1);
    finish(snapshot); await vi.advanceTimersByTimeAsync(0);
    project.mockImplementationOnce(async () => snapshot);
    expect((await adapter.sample(snapshot, { listener, emitter }, { nowEpochMs: 100 })).status).toBe("sampled");
  });
  it("rejects invalid physics ports and intervals, and avoids queries for empty budgets", () => {
    const readBodies = vi.fn(() => [wall]);
    const sweepSphereAabb = vi.fn(() => null as { time: number } | null);
    const query = createPhysicsAcousticPathSampler({ readBodies, sweepSphereAabb });
    const context = { signal: new AbortController().signal, maximumObstacles: 1, maximumPaths: 1 };
    expect(query(null, { listener, emitter }, { ...context, maximumObstacles: 0 })).toEqual([]);
    expect(readBodies).not.toHaveBeenCalled();
    expect(query(null, { listener, emitter }, context)[0].obstacles).toHaveLength(0);
    sweepSphereAabb.mockReturnValue({ time: 2 });
    expect(() => query(null, { listener, emitter }, context)).toThrow();
    expect(() => createPhysicsAcousticPathSampler({ readBodies, sweepSphereAabb, rayRadiusMeters: -1 })).toThrow();
    const controller = new AbortController(); controller.abort();
    expect(() => query(null, { listener, emitter }, { ...context, signal: controller.signal })).toThrow();
    expect(() => query(null, { listener, emitter }, { ...context, maximumPaths: 9 })).toThrow();
  });
});
