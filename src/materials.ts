/** Portable material coefficients; no renderer or physics implementation is required. */
export interface AcousticMaterialProfile { readonly materialId: string; readonly transmission: number; readonly absorption: number; readonly lowPassHz: number; readonly hardClip?: boolean; }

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

export function isAcousticId(value: unknown): value is string { return typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,127}$/iu.test(value); }
export function clampAcousticUnit(value: number): number { return Math.min(1, Math.max(0, value)); }

/** Missing values use air defaults; finite coefficients are normalized to supported ranges. */
export function normalizeAcousticMaterial(profile: Partial<AcousticMaterialProfile> = {}): AcousticMaterialProfile {
  const materialId = profile?.materialId ?? "custom";
  const transmission = profile?.transmission ?? 1, absorption = profile?.absorption ?? 0, lowPassHz = profile?.lowPassHz ?? 20_000;
  if (!profile || !isAcousticId(materialId) || ![transmission, absorption, lowPassHz].every(Number.isFinite)
    || (profile.hardClip !== undefined && typeof profile.hardClip !== "boolean")) throw new RangeError("Invalid acoustic material");
  return Object.freeze({ materialId, transmission: clampAcousticUnit(transmission), absorption: clampAcousticUnit(absorption),
    lowPassHz: Math.round(Math.min(20_000, Math.max(20, lowPassHz))), hardClip: profile.hardClip === true || transmission <= 0 });
}
