import { describe, expect, it, vi } from "vitest";
import { ACOUSTIC_QUALITY_PROFILES, createAcousticOcclusionScheduler, createSharedAabbCollisionWorld, DEFAULT_ACOUSTIC_MATERIALS, type AcousticCollisionWorld, type AcousticTraceResult } from "../src/index.js";

function clearWorld(trace = vi.fn<AcousticCollisionWorld["traceSegment"]>(() => ({ revision: 1, obstacles: [] }))) { return { metersPerUnit: 1, getRevision: () => 1, traceSegment: trace }; }
function setup(world: AcousticCollisionWorld = clearWorld()) { const scheduler = createAcousticOcclusionScheduler({ world, enabled: true }); scheduler.setListener([10, 0, 0]); scheduler.upsertEmitter({ id: "voice", position: [0, 0, 0], radiusMeters: 0.5 }); return scheduler; }

describe("bounded acoustic scheduling", () => {
  it("starts at high fidelity and applies material-only gain once", async () => {
    const world = clearWorld(); const scheduler = setup(world);
    const report = await scheduler.update(0);
    expect(report.queriesStarted).toBe(9);
    expect(world.traceSegment).toHaveBeenCalledTimes(9);
    expect(scheduler.getEstimate("voice")?.gain).toBe(1);
    expect(scheduler.getEstimate("voice")?.sampledRays).toBe(9);
    expect((await scheduler.update(1)).queriesStarted).toBe(0);
    expect((await scheduler.update(50)).queriesStarted).toBe(9);
    expect(scheduler.getSnapshot()).not.toHaveProperty("position");
  });
  it("blends partial visibility by path energy and preserves muffling", async () => {
    const trace = vi.fn<AcousticCollisionWorld["traceSegment"]>(request => ({ revision: 1, obstacles: request.origin[1] > 0 ? [{ obstacleId: "wall", thicknessMeters: 0.1, material: DEFAULT_ACOUSTIC_MATERIALS.wood }] : [] }));
    const scheduler = setup(clearWorld(trace)); await scheduler.update(0);
    const gains = trace.mock.calls.map(([request]) => request.origin[1] > 0 ? (0.45 * (1 - 0.35 * 0.35) - 0.1 * 0.55 * 0.3) ** 2 : 1);
    expect(scheduler.getEstimate("voice")?.gain).toBeCloseTo(Math.sqrt(gains.reduce((a, b) => a + b, 0) / gains.length));
    expect(scheduler.getEstimate("voice")?.lowPassHz).toBeLessThan(20_000);
  });
  it("uses coarse low-tier occlusion instead of disabling obstruction", async () => {
    const world = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: [{ id: "wall", min: [4, -5, -5], max: [5, 5, 5], material: DEFAULT_ACOUSTIC_MATERIALS.stone }] }) });
    const scheduler = setup(world); scheduler.setQuality(ACOUSTIC_QUALITY_PROFILES.low);
    expect((await scheduler.update(0)).queriesStarted).toBe(1);
    expect(scheduler.getEstimate("voice")?.gain).toBeLessThan(0.3);
    expect((await scheduler.update(199)).queriesStarted).toBe(0);
    expect((await scheduler.update(200)).queriesStarted).toBe(1);
  });
  it("bounds query work and rotates emitters fairly", async () => {
    const world = clearWorld(); const scheduler = createAcousticOcclusionScheduler({ world, enabled: true, maxQueriesPerUpdate: 9, maxEmitters: 3 });
    scheduler.setListener([10, 0, 0]);
    for (const id of ["a", "b", "c"]) scheduler.upsertEmitter({ id, position: [0, 0, 0] });
    expect(() => scheduler.upsertEmitter({ id: "d", position: [0, 0, 0] })).toThrow();
    for (const time of [0, 1, 2]) expect((await scheduler.update(time)).queriesStarted).toBe(9);
    for (const id of ["a", "b", "c"]) expect(scheduler.getEstimate(id)).toBeDefined();
    expect(scheduler.getSnapshot().emitterCount).toBe(3);
  });
  it("performs no queries when disabled and resets prior obstruction", async () => {
    const world = clearWorld(vi.fn<AcousticCollisionWorld["traceSegment"]>(() => ({ revision: 1, obstacles: [{ obstacleId: "sealed", thicknessMeters: 1, material: DEFAULT_ACOUSTIC_MATERIALS.sealedBarrier }] })));
    const scheduler = setup(world); await scheduler.update(0); expect(scheduler.getEstimate("voice")?.hardClipped).toBe(true);
    scheduler.setEnabled(false); expect(scheduler.getEstimate("voice")?.gain).toBe(1);
    expect((await scheduler.update(100)).queriesStarted).toBe(0);
    scheduler.setEnabled(true); expect((await scheduler.update(101)).queriesStarted).toBe(9);
  });
  it("does not queue overlapping update batches and ignores changed poses", async () => {
    const resolvers: Array<(value: AcousticTraceResult) => void> = [];
    const world: AcousticCollisionWorld = { metersPerUnit: 1, getRevision: () => 1, traceSegment: () => new Promise(resolve => resolvers.push(resolve)) };
    const scheduler = setup(world); scheduler.setQuality(ACOUSTIC_QUALITY_PROFILES.low);
    const pending = scheduler.update(0); await Promise.resolve();
    expect((await scheduler.update(1)).skipped).toBe("in-flight");
    scheduler.upsertEmitter({ id: "voice", position: [1, 0, 0] });
    for (const resolve of resolvers) resolve({ revision: 1, obstacles: [] });
    expect((await pending).estimatesApplied).toBe(0);
    expect(scheduler.getEstimate("voice")).toBeUndefined();
  });
  it("discards changed world revisions and samples the fresh world at the next cadence", async () => {
    let revision = 1; const resolvers: Array<(value: AcousticTraceResult) => void> = [];
    const world: AcousticCollisionWorld = { metersPerUnit: 1, getRevision: () => revision, traceSegment: () => new Promise(resolve => resolvers.push(resolve)) };
    const scheduler = setup(world); scheduler.setQuality(ACOUSTIC_QUALITY_PROFILES.low);
    const pending = scheduler.update(0); await Promise.resolve(); revision = 2;
    for (const resolve of resolvers.splice(0)) resolve({ revision: 1, obstacles: [] });
    expect((await pending).estimatesApplied).toBe(0);
    expect((await scheduler.update(1)).queriesStarted).toBe(0);
    const next = scheduler.update(200); await Promise.resolve();
    for (const resolve of resolvers) resolve({ revision: 2, obstacles: [] });
    expect((await next).estimatesApplied).toBe(1);
  });
  it("times out non-cooperative queries without unbounded later work", async () => {
    vi.useFakeTimers();
    try {
      const trace = vi.fn<AcousticCollisionWorld["traceSegment"]>(() => new Promise<AcousticTraceResult>(() => {}));
      const scheduler = createAcousticOcclusionScheduler({ world: clearWorld(trace), enabled: true, queryTimeoutMs: 20, maxConcurrentQueries: 1 });
      scheduler.upsertEmitter({ id: "voice", position: [0, 0, 0] }); scheduler.setQuality(ACOUSTIC_QUALITY_PROFILES.low);
      const first = scheduler.update(0); await vi.advanceTimersByTimeAsync(21);
      expect((await first).failedQueries).toBe(1);
      expect((await scheduler.update(1000)).queriesStarted).toBe(0);
      expect(trace).toHaveBeenCalledTimes(1); scheduler.dispose();
    } finally { vi.useRealTimers(); }
  });
  it("cancels pending queries on dispose and removes emitters without stale callbacks", async () => {
    const trace = vi.fn<AcousticCollisionWorld["traceSegment"]>((request) => new Promise<AcousticTraceResult>((_resolve, reject) => request.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true })));
    const onEstimate = vi.fn(); const scheduler = createAcousticOcclusionScheduler({ world: clearWorld(trace), enabled: true, onEstimate });
    scheduler.upsertEmitter({ id: "voice", position: [0, 0, 0] }); scheduler.setQuality(ACOUSTIC_QUALITY_PROFILES.low);
    const pending = scheduler.update(0); await Promise.resolve();
    expect(scheduler.removeEmitter("voice")).toBe(true); scheduler.dispose();
    expect((await pending).estimatesApplied).toBe(0);
    expect(onEstimate).not.toHaveBeenCalled();
    expect((await scheduler.update(10)).skipped).toBe("disposed");
    expect(scheduler.getSnapshot().emitterCount).toBe(0);
  });
  it("retains good estimates after rejection/truncation and isolates callback errors", async () => {
    const world = clearWorld(); const scheduler = createAcousticOcclusionScheduler({ world, enabled: true, onEstimate: () => { throw new Error("host"); } });
    scheduler.upsertEmitter({ id: "voice", position: [0, 0, 0] }); scheduler.setQuality(ACOUSTIC_QUALITY_PROFILES.low);
    expect((await scheduler.update(0)).estimatesApplied).toBe(1);
    world.traceSegment.mockImplementation(() => { throw new Error("backend"); });
    expect((await scheduler.update(200)).failedQueries).toBe(1);
    expect(scheduler.getEstimate("voice")?.gain).toBe(1);
    world.traceSegment.mockImplementation(() => ({ revision: 1, obstacles: [], truncated: true }));
    expect((await scheduler.update(400)).failedQueries).toBe(1);
  });
  it("rejects malformed quality, pose, limits and non-finite timestamps", async () => {
    expect(() => createAcousticOcclusionScheduler({ world: clearWorld(), enabled: true, maxEmitters: 0 })).toThrow();
    const scheduler = setup();
    expect(() => scheduler.setListener([Infinity, 0, 0])).toThrow();
    expect(() => scheduler.upsertEmitter({ id: "", position: [0, 0, 0] })).toThrow();
    expect(() => scheduler.setQuality({ ...ACOUSTIC_QUALITY_PROFILES.low, raysPerEmitter: 0 })).toThrow();
    await expect(scheduler.update(NaN)).rejects.toThrow();
  });
  it("preserves low-tier cadence while listeners, emitters and world revisions move", async () => {
    let revision = 1;
    const traceSegment = vi.fn<AcousticCollisionWorld["traceSegment"]>(() => ({ revision, obstacles: [] }));
    const scheduler = setup({ metersPerUnit: 1, getRevision: () => revision, traceSegment });
    scheduler.setQuality(ACOUSTIC_QUALITY_PROFILES.low); await scheduler.update(0);
    for (let frame = 1; frame < 12; frame += 1) {
      revision += 1;
      scheduler.setListener([10, frame, 0]);
      scheduler.upsertEmitter({ id: "voice", position: [frame, 0, 0] });
      expect((await scheduler.update(frame * 16)).queriesStarted).toBe(0);
    }
    expect((await scheduler.update(200)).queriesStarted).toBe(1);
  });
  it("supports caller cancellation and cancels a whole batch at its deadline", async () => {
    vi.useFakeTimers();
    try {
      const traceSegment = vi.fn<AcousticCollisionWorld["traceSegment"]>(request => new Promise((_resolve, reject) => request.signal?.addEventListener("abort", () => reject(new Error("cancelled")))));
      const scheduler = createAcousticOcclusionScheduler({ enabled: true, world: clearWorld(traceSegment), queryTimeoutMs: 1000, maxUpdateMs: 25 });
      scheduler.upsertEmitter({ id: "voice", position: [0, 0, 0] });
      const controller = new AbortController();
      const pending = scheduler.update(0, { signal: controller.signal });
      controller.abort();
      expect((await pending).estimatesApplied).toBe(0);
      expect((await scheduler.update(1, { signal: controller.signal })).skipped).toBe("cancelled");
      const deadline = scheduler.update(100);
      await vi.advanceTimersByTimeAsync(26);
      expect((await deadline).estimatesApplied).toBe(0);
      expect(scheduler.getSnapshot().outstandingQueries).toBe(0);
      scheduler.dispose();
    } finally { vi.useRealTimers(); }
  });
  it("releases backpressure after a late backend settlement without applying the stale response", async () => {
    vi.useFakeTimers();
    try {
      let resolvePending: ((result: AcousticTraceResult) => void) | undefined;
      const traceSegment = vi.fn<AcousticCollisionWorld["traceSegment"]>(() => new Promise(resolve => { resolvePending = resolve; }));
      const scheduler = createAcousticOcclusionScheduler({ enabled: true, world: clearWorld(traceSegment), queryTimeoutMs: 10, maxConcurrentQueries: 1, quality: ACOUSTIC_QUALITY_PROFILES.low });
      scheduler.upsertEmitter({ id: "voice", position: [0, 0, 0] });
      const pending = scheduler.update(0); await vi.advanceTimersByTimeAsync(11); await pending;
      expect(scheduler.getSnapshot().outstandingQueries).toBe(1);
      resolvePending?.({ revision: 1, obstacles: [] }); await Promise.resolve();
      expect(scheduler.getEstimate("voice")).toBeUndefined();
      expect(scheduler.getSnapshot().outstandingQueries).toBe(0);
      traceSegment.mockReturnValue({ revision: 1, obstacles: [] });
      expect((await scheduler.update(200)).estimatesApplied).toBe(1);
    } finally { vi.useRealTimers(); }
  });
  it("checks the world again after a host callback changes it and rejects malformed results", async () => {
    let revision = 1;
    const traceSegment = vi.fn<AcousticCollisionWorld["traceSegment"]>(() => ({ revision, obstacles: [] }));
    const scheduler = createAcousticOcclusionScheduler({ enabled: true, world: { metersPerUnit: 1, getRevision: () => revision, traceSegment }, quality: ACOUSTIC_QUALITY_PROFILES.low, onEstimate: () => { revision += 1; } });
    scheduler.upsertEmitter({ id: "a", position: [0, 0, 0] }); scheduler.upsertEmitter({ id: "b", position: [0, 0, 0] });
    expect((await scheduler.update(0)).estimatesApplied).toBe(1);
    traceSegment.mockReturnValue({ revision, obstacles: [{ obstacleId: "wall", thicknessMeters: NaN, material: DEFAULT_ACOUSTIC_MATERIALS.wood }] });
    expect((await scheduler.update(200)).failedQueries).toBe(2);
  });

});
