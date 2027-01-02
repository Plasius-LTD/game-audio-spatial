import type { GameAudioPackageDescriptor } from "@plasius/game-audio";
export type { GameAudioPackageDescriptor } from "@plasius/game-audio";
export const GAME_AUDIO_SPATIAL_PACKAGE = "@plasius/game-audio-spatial";
export const GAME_AUDIO_SPATIAL_ENV_PREFIX = "GAME_AUDIO_SPATIAL";
export const GAME_AUDIO_SPATIAL_FEATURE_FLAG_ID = "game.audio.sfx-occlusion.enabled";
export const packageDescriptor: GameAudioPackageDescriptor = Object.freeze({
  packageName: GAME_AUDIO_SPATIAL_PACKAGE, featureFlagId: GAME_AUDIO_SPATIAL_FEATURE_FLAG_ID,
  envPrefix: GAME_AUDIO_SPATIAL_ENV_PREFIX,
  summary: "Spatial acoustic obstruction and occlusion contracts for Plasius game audio.",
});
export { DEFAULT_ACOUSTIC_MATERIALS, normalizeAcousticMaterial, type AcousticMaterialProfile } from "./materials.js";
export * from "./direct-path.js";
export * from "./propagation.js";
export * from "./adapters.js";

export * from "./voxel-path.js";
