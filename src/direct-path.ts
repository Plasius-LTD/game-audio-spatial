import { isAcousticId, normalizeAcousticMaterial, type AcousticMaterialProfile } from "./materials.js";
import type { GameAudioSpatialParameters } from "@plasius/game-audio";
export interface AcousticObstacleSample { readonly obstacleId: string; readonly material: AcousticMaterialProfile; readonly thicknessMeters: number; }
export interface AcousticOcclusionInput { readonly distanceMeters: number; readonly obstacles: readonly AcousticObstacleSample[]; }
export interface AcousticOcclusionEstimate extends Pick<GameAudioSpatialParameters, "gain" | "lowPassHz"> { readonly hardClipped: boolean; readonly reasonCodes: readonly string[]; }

export function estimateAcousticOcclusion(input: AcousticOcclusionInput): AcousticOcclusionEstimate {
  const reasonCodes: string[] = [];
  const distanceMeters = Math.max(0, finiteOr(input.distanceMeters, 0));
  let gain = 1 / (1 + distanceMeters * 0.08);
  let lowPassHz = 20_000;
  let hardClipped = false;
  if (distanceMeters > 0) reasonCodes.push("distance-attenuation");
  for (const obstacle of input.obstacles) {
    const thickness = Math.max(0, finiteOr(obstacle.thicknessMeters, 0));
    const transmission = clampUnit(obstacle.material.transmission);
    const absorption = clampUnit(obstacle.material.absorption);
    const materialLowPass = Math.max(20, finiteOr(obstacle.material.lowPassHz, 20_000));
    if (obstacle.material.hardClip || transmission <= 0) {
      hardClipped = true;
      gain = 0;
      lowPassHz = Math.min(lowPassHz, materialLowPass);
      reasonCodes.push("hard-clip:" + obstacle.material.materialId);
      continue;
    }
    const thicknessLoss = Math.min(0.95, thickness * (1 - transmission) * 0.3);
    const materialGain = Math.max(0, transmission * (1 - absorption * 0.35) - thicknessLoss);
    gain *= materialGain;
    lowPassHz = Math.min(lowPassHz, materialLowPass);
    reasonCodes.push("obstructed:" + obstacle.material.materialId);
  }
  return Object.freeze({ gain: clampUnit(gain), lowPassHz: Math.round(lowPassHz), hardClipped, reasonCodes: Object.freeze(reasonCodes) });
}
function clampUnit(value: number): number { return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0; }
function finiteOr(value: number, fallback: number): number { return Number.isFinite(value) ? value : fallback; }

export type AcousticPosition = readonly [number, number, number];
/** World-space axis-aligned bounds supplied by scene/physics adapters. */
export interface AcousticObstacleBounds {
  readonly obstacleId: string;
  readonly min: AcousticPosition;
  readonly max: AcousticPosition;
  readonly material: AcousticMaterialProfile;
}
export interface AcousticSceneEstimate extends AcousticOcclusionEstimate, Required<Pick<GameAudioSpatialParameters, "pan" | "distanceGain" | "spread" | "reverbSend">> {
  readonly obstacleIds: readonly string[];
}

/** Bounds and poses use a local acoustic frame in metres. */
export function isAcousticPosition(value: unknown): value is AcousticPosition {
  return Array.isArray(value) && value.length === 3 && value.every(coordinate => typeof coordinate === "number" && Number.isFinite(coordinate) && Math.abs(coordinate) <= 1_000_000);
}
/** Validate projected bounds without inventing host coordinate conversions. */
export function normalizeAcousticObstacle(value: AcousticObstacleBounds): AcousticObstacleBounds {
  if (!value || !value.material || !isAcousticId(value.obstacleId) || !isAcousticPosition(value.min) || !isAcousticPosition(value.max)
    || value.min.some((coordinate, axis) => coordinate > value.max[axis]!)) throw new RangeError("Invalid acoustic bounds");
  return Object.freeze({ obstacleId: value.obstacleId, min: Object.freeze([...value.min]) as AcousticPosition,
    max: Object.freeze([...value.max]) as AcousticPosition, material: normalizeAcousticMaterial(value.material) });
}

export interface AcousticSceneInput {
  readonly listener: AcousticPosition;
  readonly emitter: AcousticPosition;
  readonly obstacles: readonly AcousticObstacleBounds[];
  readonly enabled?: boolean;
  readonly listenerRight?: AcousticPosition;
  readonly emitterRadiusMeters?: number;
}

/** Sample a bounded direct path. Hosts can use raycast hits with estimateAcousticOcclusion instead. */
export function sampleAcousticScene(input: AcousticSceneInput): AcousticSceneEstimate {
  const validPosition = isAcousticPosition;
  const right = input.listenerRight ?? [1, 0, 0];
  const radius = input.emitterRadiusMeters ?? 0;
  if (!validPosition(input.listener) || !validPosition(input.emitter) || !validPosition(right) || !Array.isArray(input.obstacles) || input.obstacles.length > 256
    || !Number.isFinite(radius) || radius < 0 || radius > 1000) throw new RangeError("Invalid acoustic scene");
  const direction = input.emitter.map((value, axis) => value - input.listener[axis]!);
  const distance = Math.hypot(...direction);
  const samples: AcousticObstacleSample[] = [];
  for (const obstacle of input.obstacles as readonly AcousticObstacleBounds[]) {
    if (!validPosition(obstacle.min) || !validPosition(obstacle.max) || obstacle.min.some((value, axis) => value > obstacle.max[axis]!)) throw new RangeError("Invalid acoustic bounds");
    if (input.enabled === false) continue;
    let enter = 0;
    let exit = 1;
    // Segment/slab intersection yields actual distance travelled inside each obstacle.
    for (let axis = 0; axis < 3; axis++) {
      const delta = direction[axis]!;
      const origin = input.listener[axis]!;
      if (Math.abs(delta) < 1e-10) {
        if (origin < obstacle.min[axis]! || origin > obstacle.max[axis]!) exit = -1;
      } else {
        const a = (obstacle.min[axis]! - origin) / delta;
        const b = (obstacle.max[axis]! - origin) / delta;
        enter = Math.max(enter, Math.min(a, b));
        exit = Math.min(exit, Math.max(a, b));
      }
    }
    if (exit > enter && distance > 0) samples.push({ obstacleId: obstacle.obstacleId, material: obstacle.material, thicknessMeters: (exit - enter) * distance });
  }
  const rightLength = Math.hypot(...right);
  const pan = distance && rightLength ? direction.reduce((sum, value, axis) => sum + value * right[axis]!, 0) / (distance * rightLength) : 0;
  return Object.freeze({ ...estimateAcousticOcclusion({ distanceMeters: distance, obstacles: samples }), pan: Math.max(-1, Math.min(1, pan)),
    distanceGain: 1 / (1 + distance * 0.08), spread: radius > 0 ? radius / (distance + radius) : 0, reverbSend: 0,
    obstacleIds: Object.freeze(samples.map(sample => sample.obstacleId)) });
}

/** Exponential smoothing is stable across variable host update rates. */
export function smoothAcousticParameters(
  previous: { gain: number; lowPassHz: number; pan: number },
  target: { gain: number; lowPassHz: number; pan: number },
  elapsedSeconds: number,
  timeConstantSeconds = 0.08,
): { gain: number; lowPassHz: number; pan: number } {
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0 || !Number.isFinite(timeConstantSeconds) || timeConstantSeconds <= 0
    || ![previous.gain, previous.lowPassHz, previous.pan, target.gain, target.lowPassHz, target.pan].every(Number.isFinite)) throw new RangeError("Invalid acoustic transition");
  const amount = 1 - Math.exp(-elapsedSeconds / timeConstantSeconds);
  return { gain: previous.gain + (target.gain - previous.gain) * amount, lowPassHz: previous.lowPassHz + (target.lowPassHz - previous.lowPassHz) * amount, pan: previous.pan + (target.pan - previous.pan) * amount };
}
