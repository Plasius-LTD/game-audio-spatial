import type { AcousticOcclusionScheduler, AcousticQualityProfile } from "./types.js";

/** Authoring defaults, not measured guarantees for particular devices. Every level retains occlusion. */
export const ACOUSTIC_QUALITY_PROFILES = Object.freeze({
  low: Object.freeze({ id: "low", raysPerEmitter: 1, updateIntervalMs: 200, maxQueriesPerUpdate: 16, maxEmittersPerUpdate: 16, maxHitsPerRay: 16 }),
  balanced: Object.freeze({ id: "balanced", raysPerEmitter: 5, updateIntervalMs: 1000 / 12, maxQueriesPerUpdate: 40, maxEmittersPerUpdate: 8, maxHitsPerRay: 16 }),
  high: Object.freeze({ id: "high", raysPerEmitter: 9, updateIntervalMs: 50, maxQueriesPerUpdate: 72, maxEmittersPerUpdate: 8, maxHitsPerRay: 32 }),
} satisfies Record<string, AcousticQualityProfile>);

/** Structurally compatible options consumed by gpu-performance's real quality-ladder factory. */
export interface AcousticQualityLadderOptions {
  id: string;
  domain: "custom";
  authority: "non-authoritative-simulation";
  importance: "high";
  levels: readonly { id: string; label: string; config: AcousticQualityProfile }[];
  initialLevel: "high";
  onLevelChange(event: { readonly currentLevel: { readonly config: AcousticQualityProfile } }): void;
}

/**
 * Delegate adaptation policy to the host's installed @plasius/gpu-performance factory.
 * Pass `options => createQualityLadderAdapter(options)` to preserve its inferred return type.
 */
export function createAcousticPerformanceAdapter<TAdapter>(
  factory: (options: AcousticQualityLadderOptions) => TAdapter,
  scheduler: Pick<AcousticOcclusionScheduler, "setQuality">,
  id = "audio.occlusion",
): TAdapter {
  scheduler.setQuality(ACOUSTIC_QUALITY_PROFILES.high);
  return factory({
    id,
    domain: "custom",
    authority: "non-authoritative-simulation",
    importance: "high",
    initialLevel: "high",
    levels: [ACOUSTIC_QUALITY_PROFILES.low, ACOUSTIC_QUALITY_PROFILES.balanced, ACOUSTIC_QUALITY_PROFILES.high].map(profile => ({ id: profile.id, label: `Audio occlusion: ${profile.id}`, config: profile })),
    onLevelChange: event => scheduler.setQuality(event.currentLevel.config),
  });
}
