import type { AcousticMaterialProfile, AcousticObstacleSample } from "./materials.js";
import type { AcousticCollisionWorld, AcousticTraceRequest, AcousticTraceResult, AcousticVector3, AcousticWorldRevision } from "./types.js";
import { abortError, boundedNumber, identifier, material, revision, vector } from "./validation.js";

/** Structural subset of the renderer's CPU triangle record; no optical-to-acoustic inference. */
export interface SharedRendererTriangle {
  readonly meshId: number;
  readonly triangleId: number;
  readonly v0: readonly number[];
  readonly v1: readonly number[];
  readonly v2: readonly number[];
}
/** Matches WavefrontBvhNodeRecord; positive triangleCount identifies a leaf range. */
export interface SharedRendererBvhNode {
  readonly bounds: { readonly min: readonly number[]; readonly max: readonly number[] };
  readonly firstTriangle: number;
  readonly triangleCount: number;
  readonly leftChild: number;
  readonly rightChild: number;
}
/** Explicit layout/count prevents empty GPU-only arrays or a TLAS from masquerading as clear space. */
export interface SharedRendererCollisionSnapshot<TTriangle extends SharedRendererTriangle = SharedRendererTriangle> {
  readonly revision: AcousticWorldRevision;
  readonly acceleration: { readonly nodes: readonly SharedRendererBvhNode[]; readonly triangles: readonly TTriangle[] };
  readonly triangleCount: number;
  readonly layout: "world-triangles" | "instanced";
}
/** Authored effective thickness is charged once per distinct acoustic collider, not once per triangle. */
export interface AuthoredAcousticMesh {
  readonly colliderId: string;
  readonly material: AcousticMaterialProfile;
  readonly thicknessMeters: number;
}
/** Structurally compatible with the renderer's WavefrontReferenceRay. */
export interface AcousticRendererRay {
  readonly rayId: number;
  readonly parentRayId: number;
  readonly sourcePixelId: number;
  readonly sampleId: number;
  readonly bounce: number;
  readonly mediumRefId: number;
  readonly mediumStackDepth: number;
  readonly mediumStack: readonly [number, number, number, number];
  readonly flags: number;
  readonly origin: AcousticVector3;
  readonly direction: AcousticVector3;
  readonly throughput: readonly [number, number, number, number];
  readonly pixelX: number;
  readonly pixelY: number;
}
/** Host wires its existing acceleration and the existing renderer intersection export. */
export interface SharedRendererBvhCollisionWorldOptions<TTriangle extends SharedRendererTriangle> {
  readonly getSnapshot: () => SharedRendererCollisionSnapshot<TTriangle>;
  /** Return null only for an explicitly non-acoustic mesh. Never derive this from optical transparency. */
  readonly resolveMesh: (meshId: number) => AuthoredAcousticMesh | null;
  readonly intersectTriangle: (ray: AcousticRendererRay, triangle: TTriangle, options: { readonly maxDistance: number; readonly triangleIndex: number }) => { readonly distance: number } | null;
  readonly metersPerUnit?: number;
  readonly maxVisitedNodes?: number;
  readonly maxTestedTriangles?: number;
  /** Low-fidelity backend sharing the same world revision and units. */
  readonly coarseWorld?: AcousticCollisionWorld;
}

function coordinates(value: readonly number[]): AcousticVector3 {
  if (!Array.isArray(value) || value.length < 3) throw new TypeError("Invalid renderer vector.");
  return vector([value[0]!, value[1]!, value[2]!]);
}
function intersectsBounds(origin: AcousticVector3, delta: AcousticVector3, bounds: SharedRendererBvhNode["bounds"]): boolean {
  const min = coordinates(bounds.min); const max = coordinates(bounds.max);
  let entry = 0; let exit = 1;
  for (const axis of [0, 1, 2] as const) {
    if (min[axis] > max[axis]) throw new RangeError("Invalid renderer BVH bounds.");
    if (Math.abs(delta[axis]) < 1e-12) {
      if (origin[axis] < min[axis] || origin[axis] > max[axis]) return false;
    } else {
      const a = (min[axis] - origin[axis]) / delta[axis]; const b = (max[axis] - origin[axis]) / delta[axis];
      entry = Math.max(entry, Math.min(a, b)); exit = Math.min(exit, Math.max(a, b));
      // Planar triangle bounds have zero thickness and must still be visited.
      if (exit < entry) return false;
    }
  }
  return true;
}
function bindingFor(value: AuthoredAcousticMesh | null): AuthoredAcousticMesh | null {
  if (value === null) return null;
  if (!value || typeof value !== "object") throw new TypeError("Missing authored acoustic mesh binding.");
  identifier(value.colliderId); material(value.material);
  boundedNumber(value.thicknessMeters, "authored acoustic thickness", 0, 1e9);
  return value;
}
function sameBinding(a: AuthoredAcousticMesh, b: AuthoredAcousticMesh): boolean {
  return a.thicknessMeters === b.thicknessMeters && a.material.materialId === b.material.materialId && a.material.transmission === b.material.transmission && a.material.absorption === b.material.absorption && a.material.lowPassHz === b.material.lowPassHz && a.material.hardClip === b.material.hardClip;
}

/**
 * Bounded CPU traversal of the host's existing world-space renderer BVH. High/balanced
 * test exact triangles; low optionally uses same-revision coarse colliders. No topology is rebuilt.
 */
export function createSharedRendererBvhCollisionWorld<TTriangle extends SharedRendererTriangle>(options: SharedRendererBvhCollisionWorldOptions<TTriangle>): AcousticCollisionWorld {
  if (typeof options.getSnapshot !== "function" || typeof options.resolveMesh !== "function" || typeof options.intersectTriangle !== "function") throw new TypeError("Renderer snapshot, acoustic bindings and triangle intersection are required.");
  const metersPerUnit = boundedNumber(options.metersPerUnit ?? 1, "metres per unit", 1e-9, 1e9);
  const maxVisitedNodes = boundedNumber(options.maxVisitedNodes ?? 2048, "BVH node budget", 1, 65_536, true);
  const maxTestedTriangles = boundedNumber(options.maxTestedTriangles ?? 4096, "triangle budget", 1, 65_536, true);
  const coarse = options.coarseWorld;
  if (coarse && coarse.metersPerUnit !== metersPerUnit) throw new RangeError("Collision backends must share metres per unit.");
  const read = (): SharedRendererCollisionSnapshot<TTriangle> => { const snapshot = options.getSnapshot(); revision(snapshot.revision); return snapshot; };
  return {
    metersPerUnit,
    getRevision: () => read().revision,
    traceSegment(request): AcousticTraceResult | Promise<AcousticTraceResult> {
      if (request.signal?.aborted) throw abortError();
      const origin = vector(request.origin); const destination = vector(request.destination);
      boundedNumber(request.maxHits, "hit cap", 1, 64, true);
      if (!["low", "balanced", "high"].includes(request.fidelity)) throw new TypeError("Invalid acoustic fidelity.");
      if (!Array.isArray(request.ignoreColliderIds) || request.ignoreColliderIds.length > 64) throw new RangeError("Invalid collider exclusions.");
      const ignored = new Set(request.ignoreColliderIds.map(identifier));
      const snapshot = read();
      const incomplete = (): AcousticTraceResult => Object.freeze({ revision: snapshot.revision, obstacles: Object.freeze([]), truncated: true });
      if (request.fidelity === "low" && coarse) {
        if (coarse.getRevision() !== snapshot.revision) return incomplete();
        const result = coarse.traceSegment(request);
        const verify = (value: AcousticTraceResult): AcousticTraceResult => {
          if (request.signal?.aborted) throw abortError();
          return value.revision === snapshot.revision && read().revision === snapshot.revision ? value : incomplete();
        };
        return Promise.resolve(result).then(verify);
      }
      const delta: AcousticVector3 = [destination[0] - origin[0], destination[1] - origin[1], destination[2] - origin[2]];
      const distance = Math.hypot(...delta);
      try {
        const { nodes, triangles } = snapshot.acceleration;
        boundedNumber(snapshot.triangleCount, "renderer triangle count", 0, 100_000_000, true);
        if (snapshot.layout !== "world-triangles" || !Array.isArray(nodes) || !Array.isArray(triangles) || triangles.length !== snapshot.triangleCount || (nodes.length === 0) !== (triangles.length === 0)) return incomplete();
        if (triangles.length === 0 || distance === 0) return Object.freeze({ revision: snapshot.revision, obstacles: Object.freeze([]), truncated: false });
        const ray: AcousticRendererRay = { rayId: 0, parentRayId: 0, sourcePixelId: 0, sampleId: 0, bounce: 0, mediumRefId: 0, mediumStackDepth: 0, mediumStack: [0, 0, 0, 0], flags: 0, origin, direction: [delta[0] / distance, delta[1] / distance, delta[2] / distance], throughput: [1, 1, 1, 1], pixelX: 0, pixelY: 0 };
        const stack = [0]; const visited = new Set<number>(); const tested = new Set<number>();
        const meshes = new Map<number, AuthoredAcousticMesh | null>();
        const hits = new Map<string, { binding: AuthoredAcousticMesh; distance: number }>();
        while (stack.length > 0) {
          if (request.signal?.aborted) throw abortError();
          const index = stack.pop()!;
          if (!Number.isInteger(index) || index < 0 || index >= nodes.length || visited.has(index) || visited.size >= maxVisitedNodes) return incomplete();
          visited.add(index); const node = nodes[index]!;
          if (!intersectsBounds(origin, delta, node.bounds)) continue;
          boundedNumber(node.triangleCount, "leaf triangle count", 0, triangles.length, true);
          if (node.triangleCount === 0) { stack.push(node.rightChild, node.leftChild); continue; }
          boundedNumber(node.firstTriangle, "first leaf triangle", 0, triangles.length - 1, true);
          if (node.firstTriangle + node.triangleCount > triangles.length) return incomplete();
          for (let offset = 0; offset < node.triangleCount; offset += 1) {
            if (request.signal?.aborted) throw abortError();
            const triangleIndex = node.firstTriangle + offset;
            if (tested.has(triangleIndex) || tested.size >= maxTestedTriangles) return incomplete();
            tested.add(triangleIndex);
            const triangle = triangles[triangleIndex]!;
            boundedNumber(triangle.meshId, "mesh id", 0, Number.MAX_SAFE_INTEGER, true);
            coordinates(triangle.v0); coordinates(triangle.v1); coordinates(triangle.v2);
            const hit = options.intersectTriangle(ray, triangle, { maxDistance: distance, triangleIndex });
            if (hit === null) continue;
            if (!Number.isFinite(hit.distance) || hit.distance < 0 || hit.distance > distance) return incomplete();
            if (!meshes.has(triangle.meshId)) meshes.set(triangle.meshId, bindingFor(options.resolveMesh(triangle.meshId)));
            const binding = meshes.get(triangle.meshId)!;
            if (binding === null || ignored.has(binding.colliderId)) continue;
            const existing = hits.get(binding.colliderId);
            if (existing && !sameBinding(existing.binding, binding)) return incomplete();
            if (!existing || hit.distance < existing.distance) hits.set(binding.colliderId, { binding, distance: hit.distance });
            if (hits.size > request.maxHits) return incomplete();
          }
        }
        const obstacles: AcousticObstacleSample[] = [...hits.values()].sort((a, b) => a.distance - b.distance).map(({ binding }) => Object.freeze({ obstacleId: binding.colliderId, material: Object.freeze({ ...binding.material }), thicknessMeters: binding.thicknessMeters }));
        return Object.freeze({ revision: snapshot.revision, obstacles: Object.freeze(obstacles), truncated: false });
      } catch {
        if (request.signal?.aborted) throw abortError();
        return incomplete();
      }
    },
  };
}
