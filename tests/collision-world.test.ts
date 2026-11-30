import { describe, expect, it } from "vitest";
import { createSharedAabbCollisionWorld, DEFAULT_ACOUSTIC_MATERIALS, type AcousticCollisionSnapshot } from "../src/index.js";

const request = { origin: [0, 0, 0] as const, destination: [10, 0, 0] as const, fidelity: "high" as const, maxHits: 8, ignoreColliderIds: [] };
const wall = { id: "wall", min: [4, -2, -2] as const, max: [6, 2, 2] as const, material: DEFAULT_ACOUSTIC_MATERIALS.wood };

describe("shared collision world adapter", () => {
  it("reads the host snapshot and returns real in-segment material thickness", async () => {
    let snapshot: AcousticCollisionSnapshot = { revision: 1, colliders: [wall] };
    const world = createSharedAabbCollisionWorld({ getSnapshot: () => snapshot, metersPerUnit: 0.5 });
    const hit = await world.traceSegment(request);
    expect(hit.revision).toBe(1);
    expect(hit.obstacles[0]?.thicknessMeters).toBeCloseTo(1);
    snapshot = { revision: 2, colliders: [] };
    expect(world.getRevision()).toBe(2);
    expect((await world.traceSegment(request)).obstacles).toEqual([]);
  });
  it("excludes self colliders, disabled colliders and blockers outside the segment", async () => {
    const world = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: [wall, { ...wall, id: "behind", min: [-5, -2, -2], max: [-2, 2, 2] }, { ...wall, id: "beyond", min: [12, -2, -2], max: [14, 2, 2] }, { ...wall, id: "disabled", enabled: false }] }) });
    expect((await world.traceSegment({ ...request, ignoreColliderIds: ["wall"] })).obstacles).toEqual([]);
  });
  it("handles origin inside a volume, parallel misses and zero-length segments", async () => {
    const world = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: [wall] }) });
    expect((await world.traceSegment({ ...request, origin: [5, 0, 0] })).obstacles[0]?.thicknessMeters).toBeCloseTo(1);
    expect((await world.traceSegment({ ...request, origin: [0, 3, 0], destination: [10, 3, 0] })).obstacles).toEqual([]);
    expect((await world.traceSegment({ ...request, destination: request.origin })).obstacles).toEqual([]);
  });
  it("signals truncation without pretending omitted barriers are absent", async () => {
    const world = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: [wall, { ...wall, id: "second", min: [7, -2, -2], max: [8, 2, 2] }] }) });
    const result = await world.traceSegment({ ...request, maxHits: 1 });
    expect(result.truncated).toBe(true);
    expect(result.obstacles.map(hit => hit.obstacleId)).toEqual(["wall"]);
  });
  it("rejects invalid input, world limits, duplicate ids and aborted work", async () => {
    expect(() => createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: [] }), metersPerUnit: 0 })).toThrow();
    const world = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: [wall] }) });
    expect(() => world.traceSegment({ ...request, origin: [NaN, 0, 0] })).toThrow();
    expect(() => world.traceSegment({ ...request, maxHits: 0 })).toThrow();
    const controller = new AbortController(); controller.abort();
    expect(() => world.traceSegment({ ...request, signal: controller.signal })).toThrow();
    const limited = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: [wall, { ...wall, id: "other" }] }), maxColliders: 1 });
    expect(() => limited.traceSegment(request)).toThrow();
    const duplicate = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: [wall, wall] }) });
    expect(() => duplicate.traceSegment(request)).toThrow();
    const inverted = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: [{ ...wall, min: [7, -2, -2] }] }) });
    expect(() => inverted.traceSegment(request)).toThrow();
  });
});
