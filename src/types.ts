import type { AcousticMaterialProfile, AcousticObstacleSample, AcousticOcclusionEstimate } from "./materials.js";

/** Right-handed, Y-up world coordinates, matching the GPU/physics tuple convention. */
export type AcousticVector3 = readonly [number, number, number];
/** Shared convention; metres per unit is specified separately by the collision adapter. */
export const ACOUSTIC_COORDINATE_CONVENTION = Object.freeze({ handedness: "right-handed", upAxis: "y", groundPlane: "xz", up: Object.freeze([0, 1, 0] as const) });
/** Stable identity of an immutable collision-world snapshot. Change it whenever blockers change. */
export type AcousticWorldRevision = string | number;
/** Backend geometry request. Coarse still includes occlusion; it never means disabled. */
export type AcousticFidelity = "low" | "balanced" | "high";

/** Bounded material query along the closed source-listener segment. */
export interface AcousticTraceRequest {
  readonly origin: AcousticVector3;
  readonly destination: AcousticVector3;
  readonly fidelity: AcousticFidelity;
  readonly maxHits: number;
  readonly ignoreColliderIds: readonly string[];
  readonly signal?: AbortSignal;
}
/** All intersected solids, with actual traversed thickness. Truncated results are not applied. */
export interface AcousticTraceResult {
  readonly revision: AcousticWorldRevision;
  readonly obstacles: readonly AcousticObstacleSample[];
  readonly truncated?: boolean;
}
/** Host-owned collision port. Implementations must bound synchronous work and honour cancellation. */
export interface AcousticCollisionWorld {
  readonly metersPerUnit: number;
  getRevision(): AcousticWorldRevision;
  traceSegment(request: AcousticTraceRequest): AcousticTraceResult | Promise<AcousticTraceResult>;
}
/** Coarse acoustic view of a host collider. The host owns its bounds and material mapping. */
export interface AcousticAabbCollider {
  readonly id: string;
  readonly min: AcousticVector3;
  readonly max: AcousticVector3;
  readonly material: AcousticMaterialProfile;
  readonly enabled?: boolean;
}
/** Immutable host snapshot shared with the collision/rendering world. */
export interface AcousticCollisionSnapshot {
  readonly revision: AcousticWorldRevision;
  readonly colliders: readonly AcousticAabbCollider[];
}
/** Source pose; non-diegetic music and UI do not need an emitter. */
export interface AcousticEmitter {
  readonly id: string;
  readonly position: AcousticVector3;
  readonly radiusMeters?: number;
  readonly ignoreColliderIds?: readonly string[];
}
/** Tunable query workload, independent of sample rate and uninterrupted audio playback. */
export interface AcousticQualityProfile {
  readonly id: AcousticFidelity;
  readonly raysPerEmitter: number;
  readonly updateIntervalMs: number;
  readonly maxQueriesPerUpdate: number;
  readonly maxEmittersPerUpdate: number;
  readonly maxHitsPerRay: number;
}
/** Material-only transmission. Distance attenuation is the playback engine's responsibility. */
export interface SampledAcousticEstimate extends AcousticOcclusionEstimate {
  readonly sampledRays: number;
  readonly worldRevision: AcousticWorldRevision;
}
/** Bounded diagnostics without positions, asset URLs or speech content. */
export interface AcousticUpdateReport {
  readonly queriesStarted: number;
  readonly failedQueries: number;
  readonly estimatesApplied: number;
  readonly discardedEstimates: number;
  readonly skipped?: "disabled" | "disposed" | "in-flight" | "backpressure" | "world-unavailable" | "cancelled";
}
/** Local health and workload counters; no analytics transport is owned here. */
export interface AcousticSchedulerSnapshot {
  readonly enabled: boolean;
  readonly disposed: boolean;
  readonly quality: AcousticFidelity;
  readonly emitterCount: number;
  readonly inFlight: boolean;
  readonly outstandingQueries: number;
}
/** Stateful sampling, driven by the host's existing update loop. */
export interface AcousticOcclusionScheduler {
  setListener(position: AcousticVector3): void;
  upsertEmitter(emitter: AcousticEmitter): void;
  removeEmitter(id: string): boolean;
  setQuality(profile: AcousticQualityProfile): void;
  setEnabled(enabled: boolean): void;
  update(nowMs: number, options?: { readonly signal?: AbortSignal }): Promise<AcousticUpdateReport>;
  getEstimate(id: string): SampledAcousticEstimate | undefined;
  getSnapshot(): AcousticSchedulerSnapshot;
  dispose(): void;
}
/** Runtime bounds are deliberately independent from the selected quality profile. */
export interface AcousticSchedulerOptions {
  readonly world: AcousticCollisionWorld;
  /** Host-resolved game.audio.sfx-occlusion.enabled. Required; no implicit rollout. */
  readonly enabled: boolean;
  readonly quality?: AcousticQualityProfile;
  readonly maxEmitters?: number;
  readonly maxQueriesPerUpdate?: number;
  readonly maxEmittersPerUpdate?: number;
  readonly maxConcurrentQueries?: number;
  readonly queryTimeoutMs?: number;
  readonly maxUpdateMs?: number;
  readonly onEstimate?: (emitterId: string, estimate: SampledAcousticEstimate) => void;
}
