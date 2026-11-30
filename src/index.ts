export interface GameAudioPackageDescriptor {
  readonly packageName: string;
  readonly featureFlagId: string;
  readonly envPrefix: string;
  readonly summary: string;
}

export const GAME_AUDIO_SPATIAL_PACKAGE = "@plasius/game-audio-spatial";
export const GAME_AUDIO_SPATIAL_ENV_PREFIX = "GAME_AUDIO_SPATIAL";
export const GAME_AUDIO_SPATIAL_FEATURE_FLAG_ID = "game.audio.sfx-occlusion.enabled";

export interface AcousticMaterialProfile { readonly materialId: string; readonly transmission: number; readonly absorption: number; readonly lowPassHz: number; readonly hardClip?: boolean; }
export interface AcousticObstacleSample { readonly obstacleId: string; readonly material: AcousticMaterialProfile; readonly thicknessMeters: number; }
export interface AcousticOcclusionInput { readonly distanceMeters: number; readonly obstacles: readonly AcousticObstacleSample[]; }
export interface AcousticOcclusionEstimate { readonly gain: number; readonly lowPassHz: number; readonly hardClipped: boolean; readonly reasonCodes: readonly string[]; }

export const DEFAULT_ACOUSTIC_MATERIALS = Object.freeze({
  air: Object.freeze({ materialId: "air", transmission: 1, absorption: 0, lowPassHz: 20_000 }),
  foliage: Object.freeze({ materialId: "foliage", transmission: 0.7, absorption: 0.2, lowPassHz: 8_000 }),
  wood: Object.freeze({ materialId: "wood", transmission: 0.45, absorption: 0.35, lowPassHz: 4_500 }),
  stone: Object.freeze({ materialId: "stone", transmission: 0.22, absorption: 0.65, lowPassHz: 2_200 }),
  metal: Object.freeze({ materialId: "metal", transmission: 0.18, absorption: 0.45, lowPassHz: 2_800 }),
  glass: Object.freeze({ materialId: "glass", transmission: 0.38, absorption: 0.25, lowPassHz: 5_200 }),
  water: Object.freeze({ materialId: "water", transmission: 0.3, absorption: 0.7, lowPassHz: 1_800 }),
  terrain: Object.freeze({ materialId: "terrain", transmission: 0.12, absorption: 0.8, lowPassHz: 1_400 }),
  sealedBarrier: Object.freeze({ materialId: "sealed-barrier", transmission: 0, absorption: 1, lowPassHz: 400, hardClip: true }),
} satisfies Record<string, AcousticMaterialProfile>);

export const packageDescriptor: GameAudioPackageDescriptor = Object.freeze({
  packageName: GAME_AUDIO_SPATIAL_PACKAGE,
  featureFlagId: GAME_AUDIO_SPATIAL_FEATURE_FLAG_ID,
  envPrefix: GAME_AUDIO_SPATIAL_ENV_PREFIX,
  summary: "Spatial acoustic obstruction and occlusion contracts for Plasius game audio.",
});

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
export interface AcousticSceneEstimate extends AcousticOcclusionEstimate {
  readonly pan: number;
  readonly obstacleIds: readonly string[];
}

/** Sample a bounded direct path. Hosts can use raycast hits with estimateAcousticOcclusion instead. */
export function sampleAcousticScene(input: {
  listener: AcousticPosition;
  emitter: AcousticPosition;
  obstacles: readonly AcousticObstacleBounds[];
  enabled?: boolean;
  listenerRight?: AcousticPosition;
}): AcousticSceneEstimate {
  const validPosition = (value: AcousticPosition) => value.length === 3 && value.every(Number.isFinite);
  const right = input.listenerRight ?? [1, 0, 0];
  if (!validPosition(input.listener) || !validPosition(input.emitter) || !validPosition(right) || input.obstacles.length > 256) throw new RangeError("Invalid acoustic scene");
  const direction = input.emitter.map((value, axis) => value - input.listener[axis]!);
  const distance = Math.hypot(...direction);
  const samples: AcousticObstacleSample[] = [];
  for (const obstacle of input.obstacles) {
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
  return Object.freeze({ ...estimateAcousticOcclusion({ distanceMeters: distance, obstacles: samples }), pan: Math.max(-1, Math.min(1, pan)), obstacleIds: Object.freeze(samples.map(sample => sample.obstacleId)) });
}

/** Exponential smoothing is stable across variable host update rates. */
export function smoothAcousticParameters(
  previous: { gain: number; lowPassHz: number; pan: number },
  target: { gain: number; lowPassHz: number; pan: number },
  elapsedSeconds: number,
  timeConstantSeconds = 0.08,
): { gain: number; lowPassHz: number; pan: number } {
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0 || !Number.isFinite(timeConstantSeconds) || timeConstantSeconds <= 0
    || !Object.values(previous).every(Number.isFinite) || !Object.values(target).every(Number.isFinite)) throw new RangeError("Invalid acoustic transition");
  const amount = 1 - Math.exp(-elapsedSeconds / timeConstantSeconds);
  return { gain: previous.gain + (target.gain - previous.gain) * amount, lowPassHz: previous.lowPassHz + (target.lowPassHz - previous.lowPassHz) * amount, pan: previous.pan + (target.pan - previous.pan) * amount };
}
