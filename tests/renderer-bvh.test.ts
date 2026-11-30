import { describe, expect, it, vi } from "vitest";
import { createWavefrontMeshAcceleration, intersectWavefrontReferenceTriangle, type WavefrontMeshAcceleration, type WavefrontMeshInput } from "@plasius/gpu-renderer";
import { createSharedRendererBvhCollisionWorld, createSharedAabbCollisionWorld, DEFAULT_ACOUSTIC_MATERIALS, type SharedRendererCollisionSnapshot } from "../src/index.js";

const request = { origin: [0, 0, 2] as const, destination: [0, 0, -2] as const, maxHits: 8, fidelity: "high" as const, ignoreColliderIds: [] };
const wall: WavefrontMeshInput = { id: 7, positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], indices: [0, 1, 2, 0, 2, 3] };
const binding = { colliderId: "wooden-wall", material: DEFAULT_ACOUSTIC_MATERIALS.wood, thicknessMeters: 0.12 };
function snapshot(acceleration = createWavefrontMeshAcceleration([wall])) { return { revision: 1, acceleration, triangleCount: acceleration.triangles.length, layout: "world-triangles" as const }; }
function world(options: Partial<Parameters<typeof createSharedRendererBvhCollisionWorld<WavefrontMeshAcceleration["triangles"][number]>>[0]> = {}) {
  return createSharedRendererBvhCollisionWorld({ getSnapshot: () => snapshot(), resolveMesh: () => binding, intersectTriangle: intersectWavefrontReferenceTriangle, ...options });
}

describe("shared renderer BVH acoustics", () => {
  it("uses actual renderer BVH records and two-sided triangle intersection with authored acoustic thickness", async () => {
    const acceleration = createWavefrontMeshAcceleration([wall]);
    const intersectTriangle = vi.fn(intersectWavefrontReferenceTriangle);
    const port = world({ getSnapshot: () => snapshot(acceleration), intersectTriangle });
    const result = await port.traceSegment(request);
    expect(result.truncated).toBe(false);
    expect(result.obstacles).toEqual([{ obstacleId: "wooden-wall", material: binding.material, thicknessMeters: 0.12 }]);
    expect(intersectTriangle.mock.calls[0]?.[1]).toBe(acceleration.triangles[0]);
    expect((await port.traceSegment({ ...request, origin: request.destination, destination: request.origin })).obstacles).toHaveLength(1);
  });
  it("deduplicates both triangles on an edge and entry/exit surfaces per authored collider", async () => {
    const acceleration = createWavefrontMeshAcceleration([{ ...wall, positions: [...wall.positions!, ...wall.positions!.map((coordinate, index) => index % 3 === 2 ? -0.1 : coordinate)], indices: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7] }]);
    expect((await world({ getSnapshot: () => snapshot(acceleration) }).traceSegment(request)).obstacles).toHaveLength(1);
  });
  it("preserves real triangle gaps and can use coarse same-revision geometry at low fidelity", async () => {
    const acceleration = createWavefrontMeshAcceleration([{ id: 7, positions: [-1, -1, 0, 1, -1, 0, -1, 1, 0] }]);
    const coarseWorld = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: [{ id: "wooden-wall", min: [-1, -1, -0.1], max: [1, 1, 0.1], material: binding.material }] }) });
    const port = world({ getSnapshot: () => snapshot(acceleration), coarseWorld });
    const gap = { ...request, origin: [0.75, 0.75, 2] as const, destination: [0.75, 0.75, -2] as const };
    expect((await port.traceSegment(gap)).obstacles).toEqual([]);
    expect((await port.traceSegment({ ...gap, fidelity: "low" })).obstacles).toHaveLength(1);
    expect((await port.traceSegment({ ...gap, fidelity: "balanced" })).obstacles).toEqual([]);
  });
  it("uses exact geometry at low fidelity when no coarse backend is supplied", async () => {
    expect((await world().traceSegment({ ...request, fidelity: "low" })).obstacles).toHaveLength(1);
  });
  it("honours finite segment bounds, collider exclusions and explicit non-acoustic meshes", async () => {
    expect((await world().traceSegment({ ...request, destination: [0, 0, 1] })).obstacles).toEqual([]);
    expect((await world().traceSegment({ ...request, ignoreColliderIds: ["wooden-wall"] })).obstacles).toEqual([]);
    expect((await world({ resolveMesh: () => null }).traceSegment(request)).obstacles).toEqual([]);
    expect((await world().traceSegment({ ...request, destination: request.origin })).obstacles).toEqual([]);
  });
  it("traverses interior BVH children and retains distinct walls as distinct obstacles", async () => {
    const meshes = Array.from({ length: 4 }, (_, id) => ({ ...wall, id, positions: wall.positions!.map((coordinate, index) => index % 3 === 2 ? -id * 0.25 : coordinate) }));
    const acceleration = createWavefrontMeshAcceleration(meshes);
    expect(acceleration.nodes[0]?.triangleCount).toBe(0);
    const port = world({ getSnapshot: () => snapshot(acceleration), resolveMesh: meshId => ({ ...binding, colliderId: `wall-${meshId}` }) });
    expect((await port.traceSegment(request)).obstacles.map(item => item.obstacleId)).toEqual(["wall-0", "wall-1", "wall-2", "wall-3"]);
    expect((await port.traceSegment({ ...request, maxHits: 1 })).truncated).toBe(true);
  });
  it("marks exhausted traversal and triangle budgets as truncated", async () => {
    expect((await world({ maxTestedTriangles: 1 }).traceSegment(request)).truncated).toBe(true);
    const acceleration = createWavefrontMeshAcceleration(Array.from({ length: 4 }, (_, id) => ({ ...wall, id })));
    expect((await world({ getSnapshot: () => snapshot(acceleration), maxVisitedNodes: 1 }).traceSegment(request)).truncated).toBe(true);
  });
  it("rejects cycles, invalid indices and incomplete CPU/GPU-only or instanced geometry", async () => {
    const original = snapshot();
    const cycle = { ...original, acceleration: { ...original.acceleration, nodes: [{ ...original.acceleration.nodes[0]!, triangleCount: 0, leftChild: 0, rightChild: 0 }] } };
    expect((await world({ getSnapshot: () => cycle }).traceSegment(request)).truncated).toBe(true);
    const outOfRange = { ...original, acceleration: { ...original.acceleration, nodes: [{ ...original.acceleration.nodes[0]!, firstTriangle: 10 }] } };
    expect((await world({ getSnapshot: () => outOfRange }).traceSegment(request)).truncated).toBe(true);
    expect((await world({ getSnapshot: () => ({ ...original, acceleration: { nodes: [], triangles: [] } }) }).traceSegment(request)).truncated).toBe(true);
    expect((await world({ getSnapshot: () => ({ ...original, layout: "instanced" }) }).traceSegment(request)).truncated).toBe(true);
    expect((await world({ getSnapshot: () => snapshot(createWavefrontMeshAcceleration([])) }).traceSegment(request)).obstacles).toEqual([]);
  });
  it("requires matching coarse revisions/units and rejects malformed acoustic bindings", async () => {
    const coarseWorld = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 2, colliders: [] }) });
    expect((await world({ coarseWorld }).traceSegment({ ...request, fidelity: "low" })).truncated).toBe(true);
    expect(() => world({ coarseWorld, metersPerUnit: 2 })).toThrow();
    expect((await world({ resolveMesh: () => ({ ...binding, thicknessMeters: NaN }) }).traceSegment(request)).truncated).toBe(true);
    expect((await world({ intersectTriangle: () => { throw new Error("renderer failure"); } }).traceSegment(request)).truncated).toBe(true);
    expect(() => world({ maxVisitedNodes: 0 })).toThrow();
  });
  it("reads newly published snapshots, handles cancellation and fails closed on malformed bounds", async () => {
    let current: SharedRendererCollisionSnapshot<WavefrontMeshAcceleration["triangles"][number]> = snapshot();
    const port = world({ getSnapshot: () => current });
    current = { ...snapshot(createWavefrontMeshAcceleration([])), revision: 2 };
    expect(port.getRevision()).toBe(2);
    expect((await port.traceSegment(request)).revision).toBe(2);
    const controller = new AbortController(); controller.abort();
    expect(() => port.traceSegment({ ...request, signal: controller.signal })).toThrow();
    const original = snapshot();
    current = { ...original, acceleration: { ...original.acceleration, nodes: [{ ...original.acceleration.nodes[0]!, bounds: { min: [2, 0, 0], max: [-2, 1, 1] } }] } };
    expect((await port.traceSegment(request)).truncated).toBe(true);
  });
});
