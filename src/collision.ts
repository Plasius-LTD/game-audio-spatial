import type { AcousticObstacleSample } from "./materials.js";
import type { AcousticCollisionSnapshot, AcousticCollisionWorld, AcousticTraceRequest, AcousticTraceResult, AcousticVector3 } from "./types.js";
import { abortError, boundedNumber, identifier, material, revision, vector } from "./validation.js";

/** Settings for the bounded coarse reference adapter. */
export interface SharedAabbCollisionWorldOptions {
  readonly getSnapshot: () => AcousticCollisionSnapshot;
  readonly metersPerUnit?: number;
  /** Maximum collider count accepted in a snapshot. Default 4096; never silently truncates the world. */
  readonly maxColliders?: number;
}

function intersection(origin: AcousticVector3, delta: AcousticVector3, min: AcousticVector3, max: AcousticVector3): readonly [number, number] | null {
  let entry = 0; let exit = 1;
  for (const axis of [0, 1, 2] as const) {
    if (Math.abs(delta[axis]) < 1e-12) {
      if (origin[axis] < min[axis] || origin[axis] > max[axis]) return null;
      continue;
    }
    const first = (min[axis] - origin[axis]) / delta[axis];
    const second = (max[axis] - origin[axis]) / delta[axis];
    entry = Math.max(entry, Math.min(first, second));
    exit = Math.min(exit, Math.max(first, second));
    if (exit <= entry) return null;
  }
  return [entry, exit];
}

/**
 * Reads the host's current collision snapshot rather than copying it into a second world.
 * AABBs remain coarse at every requested tier. Mesh/GPU providers may honour fidelity differently.
 */
export function createSharedAabbCollisionWorld(options: SharedAabbCollisionWorldOptions): AcousticCollisionWorld {
  if (typeof options.getSnapshot !== "function") throw new TypeError("A collision snapshot getter is required.");
  const metersPerUnit = boundedNumber(options.metersPerUnit ?? 1, "metres per unit", 1e-9, 1e9);
  const maxColliders = boundedNumber(options.maxColliders ?? 4096, "collider cap", 1, 65_536, true);
  const read = (): AcousticCollisionSnapshot => {
    const snapshot = options.getSnapshot();
    if (!snapshot || !Array.isArray(snapshot.colliders)) throw new TypeError("Invalid collision snapshot.");
    revision(snapshot.revision);
    if (snapshot.colliders.length > maxColliders) throw new RangeError("Collision snapshot exceeds its collider cap.");
    return snapshot;
  };
  return {
    metersPerUnit,
    getRevision: () => read().revision,
    traceSegment(request: AcousticTraceRequest): AcousticTraceResult {
      if (request.signal?.aborted) throw abortError();
      const origin = vector(request.origin); const destination = vector(request.destination);
      boundedNumber(request.maxHits, "hit cap", 1, 64, true);
      if (!["low", "balanced", "high"].includes(request.fidelity)) throw new TypeError("Invalid acoustic fidelity.");
      if (!Array.isArray(request.ignoreColliderIds) || request.ignoreColliderIds.length > 64) throw new RangeError("Invalid collider exclusions.");
      const ignored = new Set(request.ignoreColliderIds.map(identifier));
      const snapshot = read();
      const delta: AcousticVector3 = [destination[0] - origin[0], destination[1] - origin[1], destination[2] - origin[2]];
      const length = Math.hypot(...delta);
      if (length === 0) return Object.freeze({ revision: snapshot.revision, obstacles: Object.freeze([]), truncated: false });
      const hits: Array<{ entry: number; sample: AcousticObstacleSample }> = [];
      const ids = new Set<string>();
      for (const collider of snapshot.colliders) {
        if (request.signal?.aborted) throw abortError();
        const id = identifier(collider.id);
        if (ids.has(id)) throw new TypeError("Duplicate acoustic collider identifier.");
        ids.add(id);
        if (collider.enabled === false || ignored.has(id)) continue;
        const min = vector(collider.min); const max = vector(collider.max);
        if (min.some((component, axis) => component > max[axis]!)) throw new RangeError("Collider bounds are inverted.");
        material(collider.material);
        const interval = intersection(origin, delta, min, max);
        if (interval) hits.push({ entry: interval[0], sample: Object.freeze({ obstacleId: id, material: Object.freeze({ ...collider.material }), thicknessMeters: (interval[1] - interval[0]) * length * metersPerUnit }) });
      }
      hits.sort((a, b) => a.entry - b.entry);
      return Object.freeze({ revision: snapshot.revision, obstacles: Object.freeze(hits.slice(0, request.maxHits).map(hit => hit.sample)), truncated: hits.length > request.maxHits });
    },
  };
}
