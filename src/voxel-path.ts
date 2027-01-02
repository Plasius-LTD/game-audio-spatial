import { isAcousticPosition, sampleAcousticScene, type AcousticObstacleSample, type AcousticPosition } from "./direct-path.js";
import { normalizeAcousticMaterial, type AcousticMaterialProfile } from "./materials.js";
import { sampleAcousticPropagation, type AcousticPropagationEstimate } from "./propagation.js";

export const MAX_VOXEL_ACOUSTIC_CELLS = 4096;
export const MAX_VOXEL_ACOUSTIC_RUNS = 256;

/** The host supplies known collision occupancy and approved acoustic material
 * coefficients. Undefined means absent/unknown residency, never implicit air. */
export type ResidentVoxelAcousticCell =
  | { readonly kind: "air" }
  | { readonly kind: "material"; readonly material: AcousticMaterialProfile };

export interface ResidentVoxelAcousticGrid {
  readonly origin: AcousticPosition;
  readonly cellSizeMeters: number;
  /** Optional X-periodic topology in metres, exact whole grid cells only. */
  readonly wrapXMeters?: number;
  readCell(x: number, y: number, z: number): ResidentVoxelAcousticCell | undefined;
}

export interface ResidentVoxelAcousticInput {
  readonly listener: AcousticPosition;
  readonly emitter: AcousticPosition;
  readonly listenerRight?: AcousticPosition;
  readonly emitterRadiusMeters?: number;
  readonly enabled?: boolean;
  readonly grid: ResidentVoxelAcousticGrid;
  readonly maximumCells?: number;
  readonly maximumRuns?: number;
}

export interface ResidentVoxelAcousticResult {
  /** Only an explicitly disabled host policy yields clear fallback. Incomplete
   * enabled collision evidence yields conservative zero gain, not audible leakage. */
  readonly status: "sampled" | "disabled" | "unavailable" | "budget-exhausted";
  readonly estimate: AcousticPropagationEstimate;
  readonly sampledCellCount: number;
  readonly materialRuns: readonly AcousticObstacleSample[];
  readonly distanceMeters: number;
}

const PARAMETER_EPSILON = 1e-12;
const axes = [0, 1, 2] as const;
function sameMaterial(a: AcousticMaterialProfile, b: AcousticMaterialProfile): boolean {
  return a.materialId === b.materialId && a.transmission === b.transmission &&
    a.absorption === b.absorption && a.lowPassHz === b.lowPassHz && a.hardClip === b.hardClip;
}
function frozenRuns(runs: AcousticObstacleSample[]): readonly AcousticObstacleSample[] {
  return Object.freeze(runs.map(run => Object.freeze({ ...run })));
}

/** Walk exact positive-length intervals through a resident, uniform collision
 * voxel grid. Contiguous equivalent material cells form one physical run:
 * subdividing a wall does not multiply its transmission coefficient. Only
 * grid traversal is performed here; existing propagation owns acoustic loss. */
export function sampleResidentVoxelAcoustics(input: ResidentVoxelAcousticInput): ResidentVoxelAcousticResult {
  const { grid } = input;
  const maximumCells = input.maximumCells ?? 1024;
  const maximumRuns = input.maximumRuns ?? MAX_VOXEL_ACOUSTIC_RUNS;
  if (!grid || !isAcousticPosition(grid.origin) || typeof grid.readCell !== "function" ||
      !isAcousticPosition(input.listener) || !isAcousticPosition(input.emitter) ||
      !Number.isFinite(grid.cellSizeMeters) || grid.cellSizeMeters < 0.125 || grid.cellSizeMeters > 4 ||
      !Number.isInteger(maximumCells) || maximumCells < 1 || maximumCells > MAX_VOXEL_ACOUSTIC_CELLS ||
      !Number.isInteger(maximumRuns) || maximumRuns < 1 || maximumRuns > MAX_VOXEL_ACOUSTIC_RUNS ||
      (input.enabled !== undefined && typeof input.enabled !== "boolean")) throw new RangeError("Invalid resident voxel acoustics");
  let wrapCells: number | undefined;
  if (grid.wrapXMeters !== undefined) {
    const width = grid.wrapXMeters;
    const cells = width / grid.cellSizeMeters;
    if (!Number.isFinite(width) || width <= 0 || width > 1_000_000 || !Number.isSafeInteger(cells) || cells < 2) {
      throw new RangeError("Invalid acoustic wrap width");
    }
    wrapCells = cells;
  }
  const deltaX = input.emitter[0] - input.listener[0];
  // On an exact half-period tie, deterministic Math.round chooses one branch.
  const wrappedDeltaX = grid.wrapXMeters === undefined ? deltaX :
    deltaX - Math.round(deltaX / grid.wrapXMeters) * grid.wrapXMeters;
  const emitter: AcousticPosition = grid.wrapXMeters === undefined ? input.emitter :
    [input.listener[0] + wrappedDeltaX, input.emitter[1], input.emitter[2]];
  // Traversal retains unwrapped world-cell coordinates; propagation is
  // translation-invariant and uses an in-range local X frame at large seams.
  const localListener: AcousticPosition = wrapCells === undefined ? input.listener : [0, input.listener[1], input.listener[2]];
  const localEmitter: AcousticPosition = wrapCells === undefined ? emitter : [wrappedDeltaX, emitter[1], emitter[2]];
  const pose = {
    listener: localListener, emitter: localEmitter,
    ...(input.listenerRight === undefined ? {} : { listenerRight: input.listenerRight }),
    ...(input.emitterRadiusMeters === undefined ? {} : { emitterRadiusMeters: input.emitterRadiusMeters }),
  };
  // Validate the adjusted pose, range and direction through the existing sampler.
  const clear = sampleAcousticScene({ ...pose, obstacles: [] });
  const distanceMeters = Math.hypot(...axes.map(axis => localEmitter[axis] - localListener[axis]));
  let sampledCellCount = 0;
  const runs: AcousticObstacleSample[] = [];
  const fallback = (status: "unavailable" | "budget-exhausted", reason: string): ResidentVoxelAcousticResult => Object.freeze({
    status, distanceMeters, sampledCellCount, materialRuns: frozenRuns(runs),
    estimate: Object.freeze({ ...clear, gain: 0, hardClipped: true, lowPassHz: 400,
      portalIds: Object.freeze([]), zoneIds: Object.freeze([]),
      reasonCodes: Object.freeze([...clear.reasonCodes, reason]) }),
  });
  if (input.enabled === false) return Object.freeze({
    status: "disabled", distanceMeters, sampledCellCount, materialRuns: frozenRuns(runs),
    estimate: sampleAcousticPropagation({ ...pose, obstacles: [], enabled: false }),
  });
  const complete = (): ResidentVoxelAcousticResult => {
    const materialRuns = frozenRuns(runs);
    return Object.freeze({ status: "sampled", distanceMeters, sampledCellCount, materialRuns,
      estimate: sampleAcousticPropagation({ ...pose, obstacles: [],
        pathSample: { pathId: "resident-voxel-direct", distanceMeters, obstacles: materialRuns } }) });
  };
  if (distanceMeters === 0) return complete();
  const start = axes.map(axis => (input.listener[axis] - grid.origin[axis]) / grid.cellSizeMeters);
  const end = axes.map(axis => (emitter[axis] - grid.origin[axis]) / grid.cellSizeMeters);
  const direction = axes.map(axis => end[axis]! - start[axis]!);
  // Half-open ownership: a negative ray starting exactly at a face belongs to
  // the cell below that face; a tangent ray does not double-count its neighbor.
  const cell = axes.map(axis => Math.floor(start[axis]!) -
    (direction[axis]! < 0 && Number.isInteger(start[axis]!) ? 1 : 0));
  const step = direction.map(Math.sign);
  const crossing = (axis: typeof axes[number]): number => {
    const d = direction[axis]!;
    if (d === 0) return Infinity;
    const face = cell[axis]! + (d > 0 ? 1 : 0);
    return (face - start[axis]!) / d;
  };
  const next = axes.map(crossing);
  let parameter = 0;
  let previousMaterial: AcousticMaterialProfile | undefined;
  while (parameter < 1) {
    const boundary = Math.min(1, ...next);
    if (boundary > parameter) {
      if (sampledCellCount >= maximumCells) return fallback("budget-exhausted", "voxel-cell-budget-exhausted");
      const x = wrapCells === undefined ? cell[0]! : ((cell[0]! % wrapCells) + wrapCells) % wrapCells;
      let value: ResidentVoxelAcousticCell | undefined;
      try { value = grid.readCell(x, cell[1]!, cell[2]!); } catch {
        return fallback("unavailable", "voxel-read-unavailable");
      }
      sampledCellCount++;
      if (value?.kind === "air") previousMaterial = undefined;
      else if (value?.kind === "material") {
        let material: AcousticMaterialProfile;
        try {
          const supplied = value.material;
          if (!supplied || typeof supplied.materialId !== "string" ||
              ![supplied.transmission, supplied.absorption, supplied.lowPassHz].every(Number.isFinite)) {
            throw new RangeError("Missing voxel material coefficients");
          }
          material = normalizeAcousticMaterial(supplied);
        } catch {
          return fallback("unavailable", "voxel-material-unavailable");
        }
        const thicknessMeters = (boundary - parameter) * distanceMeters;
        if (previousMaterial && sameMaterial(previousMaterial, material)) {
          const last = runs[runs.length - 1]!;
          runs[runs.length - 1] = { ...last, thicknessMeters: Math.min(distanceMeters, last.thicknessMeters + thicknessMeters) };
        } else {
          if (runs.length >= maximumRuns) return fallback("budget-exhausted", "voxel-run-budget-exhausted");
          // Bound identifiers independently of the caller's material ID length.
          runs.push({ obstacleId: "voxel-run-" + runs.length, material, thicknessMeters });
        }
        previousMaterial = material;
      } else return fallback("unavailable", "voxel-cell-unavailable");
      parameter = boundary;
    }
    if (parameter >= 1) break;
    // Cross all tied faces at once; corner/edge contact has zero volume.
    let advanced = false;
    for (const axis of axes) if (next[axis]! <= boundary + PARAMETER_EPSILON) {
      cell[axis] = cell[axis]! + step[axis]!;
      // Recalculate from the integer face rather than accumulating rounded
      // strides. An exact endpoint face then divides identical terms, yielding
      // exactly 1; a genuinely positive fractional final cell remains sampled.
      next[axis] = crossing(axis);
      advanced = true;
    }
    if (!advanced) return fallback("unavailable", "voxel-grid-progress-invalid");
  }
  return complete();
}
