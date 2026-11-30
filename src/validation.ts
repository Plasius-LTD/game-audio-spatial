import type { AcousticMaterialProfile } from "./materials.js";
import type { AcousticQualityProfile, AcousticVector3, AcousticWorldRevision } from "./types.js";

export function boundedNumber(value: number, name: string, min: number, max: number, integer = false): number {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) throw new RangeError(`${name} is outside its supported range.`);
  return value;
}
export function identifier(value: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256 || [...value].some(character => character.charCodeAt(0) < 32)) throw new TypeError("Invalid acoustic identifier.");
  return value;
}
export function revision(value: AcousticWorldRevision): AcousticWorldRevision {
  if (typeof value === "string") return identifier(value);
  return boundedNumber(value, "world revision", 0, Number.MAX_SAFE_INTEGER, true);
}
export function vector(value: AcousticVector3): AcousticVector3 {
  if (!Array.isArray(value) || value.length !== 3) throw new TypeError("Expected an acoustic position tuple.");
  return Object.freeze(value.map(component => boundedNumber(component, "coordinate", -1e12, 1e12)) as [number, number, number]);
}
export function equalVector(a: AcousticVector3, b: AcousticVector3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}
export function material(value: AcousticMaterialProfile): void {
  if (!value || typeof value !== "object") throw new TypeError("Invalid acoustic material.");
  identifier(value.materialId);
  boundedNumber(value.transmission, "transmission", 0, 1);
  boundedNumber(value.absorption, "absorption", 0, 1);
  boundedNumber(value.lowPassHz, "cutoff", 20, 100_000);
  if (value.hardClip !== undefined && typeof value.hardClip !== "boolean") throw new TypeError("Invalid hard-clip policy.");
}
export function quality(value: AcousticQualityProfile): AcousticQualityProfile {
  if (!value || !["low", "balanced", "high"].includes(value.id)) throw new TypeError("Invalid acoustic quality.");
  boundedNumber(value.raysPerEmitter, "rays per emitter", 1, 33, true);
  boundedNumber(value.updateIntervalMs, "update interval", 1, 60_000);
  boundedNumber(value.maxQueriesPerUpdate, "query cap", 1, 1024, true);
  boundedNumber(value.maxEmittersPerUpdate, "emitter update cap", 1, 4096, true);
  boundedNumber(value.maxHitsPerRay, "hit cap", 1, 64, true);
  return Object.freeze({ ...value });
}
export function abortError(): Error {
  const error = new Error("Acoustic query cancelled."); error.name = "AbortError"; return error;
}
