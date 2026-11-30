import { estimateAcousticOcclusion } from "./materials.js";
import type { AcousticEmitter, AcousticTraceRequest, AcousticTraceResult, AcousticVector3, AcousticWorldRevision, SampledAcousticEstimate } from "./types.js";
import { boundedNumber, identifier, material, revision } from "./validation.js";

function cross(a: AcousticVector3, b: AcousticVector3): AcousticVector3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function buildRays(emitter: AcousticEmitter, listener: AcousticVector3, count: number, metersPerUnit: number, template: Omit<AcousticTraceRequest, "origin" | "destination" | "ignoreColliderIds">): readonly AcousticTraceRequest[] {
  const delta: AcousticVector3 = [listener[0] - emitter.position[0], listener[1] - emitter.position[1], listener[2] - emitter.position[2]];
  const distance = Math.hypot(...delta);
  const direction: AcousticVector3 = distance > 1e-12 ? [delta[0] / distance, delta[1] / distance, delta[2] / distance] : [0, 0, 1];
  const perpendicular = cross(direction, Math.abs(direction[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
  const length = Math.hypot(...perpendicular);
  const right: AcousticVector3 = [perpendicular[0] / length, perpendicular[1] / length, perpendicular[2] / length];
  const up = cross(right, direction);
  const radius = (emitter.radiusMeters ?? 0.15) / metersPerUnit;
  return Array.from({ length: count }, (_, index) => {
    const angle = index * 2.399963229728653;
    const r = index === 0 ? 0 : radius * Math.sqrt(index / (count - 1));
    const x = Math.cos(angle) * r; const y = Math.sin(angle) * r;
    const origin = Object.freeze(emitter.position.map((component, axis) => component + right[axis]! * x + up[axis]! * y) as [number, number, number]);
    return Object.freeze({ ...template, origin, destination: listener, ignoreColliderIds: emitter.ignoreColliderIds ?? [] });
  });
}

export function validateTraceResult(result: AcousticTraceResult, expectedRevision: AcousticWorldRevision, maxHits: number): AcousticTraceResult {
  if (!result || revision(result.revision) !== expectedRevision || result.truncated || !Array.isArray(result.obstacles) || result.obstacles.length > maxHits) throw new TypeError("Incomplete or stale acoustic trace.");
  const seen = new Set<string>();
  for (const obstacle of result.obstacles) {
    identifier(obstacle.obstacleId);
    if (seen.has(obstacle.obstacleId)) throw new TypeError("Duplicate acoustic obstacle.");
    seen.add(obstacle.obstacleId);
    boundedNumber(obstacle.thicknessMeters, "obstacle thickness", 0, 1e15);
    material(obstacle.material);
  }
  return result;
}

export function blendPaths(paths: readonly AcousticTraceResult[], worldRevision: AcousticWorldRevision): SampledAcousticEstimate {
  let energy = 0; let logCutoff = 0; let minimumCutoff = 20_000;
  const reasons = new Set<string>();
  for (const path of paths) {
    // The playback panner owns distance attenuation. Applying it here duplicates distance loss.
    const estimate = estimateAcousticOcclusion({ distanceMeters: 0, obstacles: path.obstacles });
    const pathEnergy = estimate.gain ** 2;
    energy += pathEnergy;
    logCutoff += pathEnergy * Math.log(estimate.lowPassHz);
    minimumCutoff = Math.min(minimumCutoff, estimate.lowPassHz);
    for (const reason of estimate.reasonCodes) if (reasons.size < 16) reasons.add(reason);
  }
  return Object.freeze({ gain: Math.sqrt(energy / paths.length), lowPassHz: energy > 0 ? Math.round(Math.exp(logCutoff / energy)) : minimumCutoff, hardClipped: energy === 0, reasonCodes: Object.freeze([...reasons]), sampledRays: paths.length, worldRevision });
}

export function neutralEstimate(worldRevision: AcousticWorldRevision): SampledAcousticEstimate {
  return Object.freeze({ gain: 1, lowPassHz: 20_000, hardClipped: false, reasonCodes: Object.freeze([]), sampledRays: 0, worldRevision });
}
