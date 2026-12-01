import { DEFAULT_ACOUSTIC_MATERIALS, clampAcousticUnit, isAcousticId, normalizeAcousticMaterial, type AcousticMaterialProfile } from "./materials.js";
import { estimateAcousticOcclusion, normalizeAcousticObstacle, sampleAcousticScene, smoothAcousticParameters,
  type AcousticObstacleBounds, type AcousticObstacleSample, type AcousticSceneEstimate, type AcousticSceneInput } from "./direct-path.js";

/** Host-owned acoustic region. Bounds must already be projected into world metres. */
export interface AcousticZone { readonly zoneId: string; readonly reverbSend?: number; readonly bounds?: Pick<AcousticObstacleBounds, "min" | "max">; }
/** A host-authored route edge; audio never decides whether a world door opened. */
export interface AcousticPortal {
  readonly portalId: string; readonly zoneA: string; readonly zoneB: string; readonly openFraction: number;
  readonly material?: AcousticMaterialProfile; readonly thicknessMeters?: number; readonly kind?: "door" | "portal";
}
export type AcousticDoor = AcousticPortal & { readonly kind: "door" };
/** Physics/pathfinding owns route selection and hit thickness. */
export interface AcousticPathSample {
  readonly pathId: string; readonly distanceMeters: number; readonly obstacles: readonly AcousticObstacleSample[];
  readonly portalIds?: readonly string[]; readonly truncated?: boolean;
}
/** Immutable projected snapshot; capture time is wall-clock epoch time, not simulation time. */
export interface AcousticSceneSnapshot {
  readonly snapshotId: string; readonly capturedAtEpochMs: number; readonly obstacles: readonly AcousticObstacleBounds[];
  readonly zones?: readonly AcousticZone[]; readonly portals?: readonly AcousticPortal[]; readonly truncated?: boolean;
}
export interface AcousticPropagationInput extends AcousticSceneInput {
  readonly zones?: readonly AcousticZone[]; readonly portals?: readonly AcousticPortal[]; readonly portalIds?: readonly string[];
  readonly listenerZoneId?: string; readonly emitterZoneId?: string; readonly pathSample?: AcousticPathSample;
}
/** Persist this result as the next smoothing state; identifiers are not telemetry. */
export interface AcousticPropagationEstimate extends AcousticSceneEstimate {
  readonly portalIds: readonly string[]; readonly zoneIds: readonly string[]; readonly pathId?: string;
}

function topology(zones: readonly AcousticZone[], portals: readonly AcousticPortal[]) {
  if (!Array.isArray(zones) || zones.length > 64 || !Array.isArray(portals) || portals.length > 128) throw new RangeError("Acoustic topology budget exceeded");
  const zoneMap = new Map<string, AcousticZone>();
  for (const zone of zones) {
    if (!zone || !isAcousticId(zone.zoneId) || zoneMap.has(zone.zoneId)
      || (zone.reverbSend !== undefined && (!Number.isFinite(zone.reverbSend) || zone.reverbSend < 0 || zone.reverbSend > 1))) throw new RangeError("Invalid acoustic zone");
    if (zone.bounds) normalizeAcousticObstacle({ obstacleId: zone.zoneId, ...zone.bounds, material: DEFAULT_ACOUSTIC_MATERIALS.air });
    zoneMap.set(zone.zoneId, zone);
  }
  const portalMap = new Map<string, AcousticPortal>();
  for (const portal of portals) {
    if (!portal || !isAcousticId(portal.portalId) || portalMap.has(portal.portalId) || !zoneMap.has(portal.zoneA) || !zoneMap.has(portal.zoneB)
      || portal.zoneA === portal.zoneB || !Number.isFinite(portal.openFraction) || portal.openFraction < 0 || portal.openFraction > 1
      || (portal.kind !== undefined && portal.kind !== "door" && portal.kind !== "portal")
      || (portal.thicknessMeters !== undefined && (!Number.isFinite(portal.thicknessMeters) || portal.thicknessMeters < 0 || portal.thicknessMeters > 1000))) throw new RangeError("Invalid acoustic portal");
    portalMap.set(portal.portalId, { ...portal, material: normalizeAcousticMaterial(portal.material ?? DEFAULT_ACOUSTIC_MATERIALS.wood) });
  }
  return { zoneMap, portalMap };
}

/** Combine bounded direct/path samples with explicit zone/door state. No route search is performed. */
export function sampleAcousticPropagation(input: AcousticPropagationInput): AcousticPropagationEstimate {
  const clear = sampleAcousticScene({ ...input, obstacles: [] });
  if (input.enabled === false) return Object.freeze({ ...clear, portalIds: Object.freeze([]), zoneIds: Object.freeze([]), reasonCodes: Object.freeze([...clear.reasonCodes, "occlusion-disabled"]) });
  if (!Array.isArray(input.obstacles) || input.obstacles.length > 256) throw new RangeError("Acoustic obstacle budget exceeded");
  const obstacles = input.obstacles.map(normalizeAcousticObstacle);
  const { zoneMap, portalMap } = topology(input.zones ?? [], input.portals ?? []);
  for (const zoneId of [input.listenerZoneId, input.emitterZoneId]) {
    if (zoneId !== undefined && !zoneMap.has(zoneId)) throw new RangeError("Unknown acoustic zone");
  }
  const path = input.pathSample;
  const directDistance = Math.hypot(...input.emitter.map((coordinate, axis) => coordinate - input.listener[axis]!));
  if (path && (!isAcousticId(path.pathId) || !Number.isFinite(path.distanceMeters) || path.distanceMeters < directDistance - 1e-6 || path.distanceMeters > 10_000_000
    || !Array.isArray(path.obstacles) || path.obstacles.length > 256 || (path.truncated !== undefined && typeof path.truncated !== "boolean"))) throw new RangeError("Invalid acoustic path");
  const route = path?.portalIds ?? input.portalIds ?? [];
  if (!Array.isArray(route) || route.length > 32 || new Set(route).size !== route.length) throw new RangeError("Invalid acoustic route");
  const portalSamples: AcousticObstacleSample[] = [];
  const portalReasons: string[] = [];
  let currentZone = input.listenerZoneId;
  for (const id of route) {
    const portal = portalMap.get(id);
    if (!portal) throw new RangeError("Unknown acoustic portal");
    if (currentZone !== undefined) {
      if (currentZone !== portal.zoneA && currentZone !== portal.zoneB) throw new RangeError("Disconnected acoustic route");
      currentZone = currentZone === portal.zoneA ? portal.zoneB : portal.zoneA;
    }
    portalReasons.push(`${portal.openFraction === 1 ? "portal-open" : "portal-obstructed"}:${portal.portalId}`);
    if (portal.openFraction === 1) continue;
    const material = portal.material!;
    portalSamples.push({ obstacleId: portal.portalId, thicknessMeters: portal.thicknessMeters ?? 0.1,
      material: { materialId: material.materialId, transmission: portal.openFraction + (1 - portal.openFraction) * material.transmission,
        absorption: material.absorption * (1 - portal.openFraction), lowPassHz: material.lowPassHz + (20_000 - material.lowPassHz) * portal.openFraction,
        hardClip: portal.openFraction === 0 && (material.hardClip === true || material.transmission === 0) } });
  }
  const base = path ? clear : sampleAcousticScene({ ...input, obstacles });
  const raySamples = path?.obstacles.map(sample => {
    if (!sample || !isAcousticId(sample.obstacleId) || !Number.isFinite(sample.thicknessMeters) || sample.thicknessMeters < 0 || sample.thicknessMeters > path.distanceMeters) throw new RangeError("Invalid acoustic hit");
    return { ...sample, material: normalizeAcousticMaterial(sample.material) };
  });
  const distanceGain = path ? 1 / (1 + path.distanceMeters * 0.08) : base.distanceGain;
  const estimate = path ? estimateAcousticOcclusion({ distanceMeters: path.distanceMeters, obstacles: [...raySamples!, ...portalSamples] })
    : estimateAcousticOcclusion({ distanceMeters: 0, obstacles: portalSamples });
  const disconnected = input.listenerZoneId !== undefined && input.emitterZoneId !== undefined && currentZone !== input.emitterZoneId;
  const gain = disconnected ? 0 : path ? estimate.gain : base.gain * estimate.gain;
  const loss = clampAcousticUnit(1 - gain / distanceGain);
  const reverb = zoneMap.get(input.listenerZoneId ?? "")?.reverbSend ?? 0;
  return Object.freeze({ ...base, gain, distanceGain, lowPassHz: disconnected ? 400 : Math.min(base.lowPassHz, estimate.lowPassHz),
    hardClipped: disconnected || base.hardClipped || estimate.hardClipped,
    spread: clampAcousticUnit(base.spread + loss * 0.35), reverbSend: clampAcousticUnit(reverb * (1 + loss * 0.5)),
    obstacleIds: Object.freeze(raySamples ? raySamples.map(sample => sample.obstacleId) : [...base.obstacleIds]),
    portalIds: Object.freeze([...route]), zoneIds: Object.freeze([...new Set([input.listenerZoneId, input.emitterZoneId].filter((id): id is string => id !== undefined))]),
    ...(path ? { pathId: path.pathId } : {}),
    reasonCodes: Object.freeze([...(path ? estimate.reasonCodes : [...base.reasonCodes, ...estimate.reasonCodes]), ...portalReasons,
      ...(path ? ["sampled-path"] : []), ...(path?.truncated ? ["obstacle-budget-exhausted"] : []), ...(disconnected ? ["disconnected-zones"] : [])]),
  });
}

/** Frame-time-independent smoothing of all presentation hints; hard no-transmission stays silent. */
export function smoothAcousticPropagation(previous: AcousticSceneEstimate, target: AcousticPropagationEstimate, elapsedSeconds: number, timeConstantSeconds = 0.08): AcousticPropagationEstimate {
  const common = smoothAcousticParameters(previous, target, elapsedSeconds, timeConstantSeconds);
  for (const state of [previous, target]) {
    if (![state.distanceGain, state.spread, state.reverbSend].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) throw new RangeError("Invalid acoustic hints");
  }
  const amount = 1 - Math.exp(-elapsedSeconds / timeConstantSeconds);
  const smooth = (from: number, to: number) => from + (to - from) * amount;
  return Object.freeze({ ...target, ...common, gain: target.hardClipped ? 0 : common.gain,
    distanceGain: smooth(previous.distanceGain, target.distanceGain), spread: smooth(previous.spread, target.spread), reverbSend: smooth(previous.reverbSend, target.reverbSend) });
}
