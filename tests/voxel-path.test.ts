import { describe, expect, it } from "vitest";
import { DEFAULT_ACOUSTIC_MATERIALS, estimateAcousticOcclusion, sampleResidentVoxelAcoustics, type ResidentVoxelAcousticGrid, type ResidentVoxelAcousticCell } from "../src/index.js";

const air: ResidentVoxelAcousticCell = { kind: "air" };
const stone: ResidentVoxelAcousticCell = { kind: "material", material: DEFAULT_ACOUSTIC_MATERIALS.stone };
const wood: ResidentVoxelAcousticCell = { kind: "material", material: DEFAULT_ACOUSTIC_MATERIALS.wood };
const barrier: ResidentVoxelAcousticCell = { kind: "material", material: DEFAULT_ACOUSTIC_MATERIALS.sealedBarrier };
const grid = (size: number, readCell: ResidentVoxelAcousticGrid["readCell"], wrapXMeters?: number): ResidentVoxelAcousticGrid => ({
  origin: [0, 0, 0], cellSizeMeters: size, readCell, ...(wrapXMeters === undefined ? {} : { wrapXMeters }),
});
describe("resident voxel direct acoustics", () => {
  it("coalesces identical continuous wall thickness independently of native resolution", () => {
    const sample = (size: number) => sampleResidentVoxelAcoustics({
      listener: [0.25, 0.25, 0.25], emitter: [4.25, 0.25, 0.25],
      grid: grid(size, x => x * size >= 1 && x * size < 2 ? stone : air),
    });
    const coarse = sample(1), fine = sample(0.5), finer = sample(0.125);
    const expected = estimateAcousticOcclusion({ distanceMeters: 4, obstacles: [
      { obstacleId: "wall", thicknessMeters: 1, material: DEFAULT_ACOUSTIC_MATERIALS.stone },
    ] });
    for (const result of [coarse, fine, finer]) {
      expect(result.status).toBe("sampled");
      expect(result.materialRuns).toHaveLength(1);
      expect(result.materialRuns[0]!.thicknessMeters).toBeCloseTo(1, 12);
      expect(result.estimate.gain).toBeCloseTo(expected.gain, 12);
      expect(result.estimate.lowPassHz).toBe(expected.lowPassHz);
      expect(result.estimate.pan).toBe(1);
      expect(Object.isFrozen(result.materialRuns[0])).toBe(true);
    }
    expect(fine.sampledCellCount).toBeGreaterThan(coarse.sampledCellCount);
    expect(finer.sampledCellCount).toBeGreaterThan(fine.sampledCellCount);
  });
  it("keeps separate barriers or coefficients separate, and samples fractional/diagonal thickness", () => {
    const result = sampleResidentVoxelAcoustics({
      listener: [0.25, 0.25, 0.25], emitter: [5.25, 0.25, 0.25],
      grid: grid(1, x => x === 0 || x === 2 ? stone : x === 3 ? wood : x === 4 ? {
        kind: "material", material: { ...DEFAULT_ACOUSTIC_MATERIALS.wood, transmission: 0.8 },
      } : air),
    });
    expect(result.materialRuns.map(run => run.material.materialId)).toEqual(["stone", "stone", "wood", "wood"]);
    for (const [index, expected] of [0.75, 1, 1, 1].entries()) expect(result.materialRuns[index]!.thicknessMeters).toBeCloseTo(expected, 12);
    const read: string[] = [];
    const diagonal = sampleResidentVoxelAcoustics({
      listener: [0.25, 0.25, 0.25], emitter: [2.25, 2.25, 0.25],
      grid: grid(1, (x, y, z) => { read.push(`${x}:${y}:${z}`); return x === 1 ? stone : air; }),
    });
    expect(read).toEqual(["0:0:0", "1:1:0", "2:2:0"]);
    expect(diagonal.materialRuns[0]!.thicknessMeters).toBeCloseTo(Math.sqrt(2), 12);
  });
  it("honors half-open signed cell boundaries, exact negative direction and seam-shortest paths", () => {
    const read: number[] = [];
    const reverse = sampleResidentVoxelAcoustics({ listener: [0, 0.5, 0.5], emitter: [-2, 0.5, 0.5],
      grid: grid(1, x => { read.push(x); return x === -1 ? stone : air; }) });
    expect(read).toEqual([-1, -2]);
    expect(reverse.materialRuns[0]!.thicknessMeters).toBe(1);
    expect(reverse.estimate.pan).toBe(-1);
    const wrapped: number[] = [];
    const seam = sampleResidentVoxelAcoustics({ listener: [99999.5, 0.5, 0.5], emitter: [1.5, 0.5, 0.5],
      grid: grid(0.5, x => { wrapped.push(x); return x === 199999 || x === 0 ? stone : air; }, 100000) });
    expect(wrapped).toEqual([199999, 0, 1, 2]);
    expect(seam.distanceMeters).toBe(2);
    expect(seam.materialRuns).toHaveLength(1);
    expect(seam.materialRuns[0]!.thicknessMeters).toBe(1);
    expect(seam.estimate.pan).toBe(1);
    const backwards = sampleResidentVoxelAcoustics({ listener: [1.5, 0.5, 0.5], emitter: [99999.5, 0.5, 0.5],
      grid: grid(0.5, x => x === 199999 || x === 0 ? stone : air, 100000) });
    expect(backwards.estimate.pan).toBe(-1);
    expect(backwards.estimate.gain).toBeCloseTo(seam.estimate.gain, 12);
  });
  it("preserves maximum-period seam travel, local propagation and explicit disabled fallback", () => {
    const forward = [999999.5, 0.5, 0.5] as const, end = [0.5, 0.5, 0.5] as const;
    for (const [listener, emitter, pan, expected] of [
      [forward, end, 1, [999999, 0]], [end, forward, -1, [0, 999999]],
    ] as const) {
      const read: number[] = [];
      const sample = sampleResidentVoxelAcoustics({
        listener, emitter, grid: grid(1, x => { read.push(x); return air; }, 1000000),
      });
      expect(sample.status).toBe("sampled");
      expect(read).toEqual(expected);
      expect(sample.distanceMeters).toBe(1);
      expect(sample.estimate.pan).toBe(pan);
      const disabled = sampleResidentVoxelAcoustics({
        listener, emitter, enabled: false,
        grid: grid(1, () => { throw Error("disabled must not read"); }, 1000000),
      });
      expect(disabled.status).toBe("disabled");
      expect(disabled.distanceMeters).toBe(1);
      expect(disabled.estimate.pan).toBe(pan);
      expect(disabled.estimate.gain).toBeCloseTo(sample.estimate.gain, 12);
    }
  });
  it("excludes a true endpoint face without hiding a genuinely occupied final interval", () => {
    for (const [listener, emitter, owned, beyond] of [
      [[0.5, 0.5, 0.5], [4, 0.5, 0.5], [0, 1, 2, 3], 4],
      [[3.5, 0.5, 0.5], [0, 0.5, 0.5], [3, 2, 1, 0], -1],
    ] as const) {
      for (const after of [undefined, barrier]) {
        const read: number[] = [];
        const result = sampleResidentVoxelAcoustics({ listener, emitter,
          grid: grid(1, x => { read.push(x); return x === beyond ? after : air; }),
          maximumCells: 4,
        });
        expect(read).toEqual(owned);
        expect(result.status).toBe("sampled");
        expect(result.estimate.gain).toBeGreaterThan(0);
        expect(result.materialRuns).toHaveLength(0);
      }
    }
    // Neither a real positive-length sliver nor a coarse epsilon clamp may
    // silently discard actual unknown occupancy.
    const sliver = sampleResidentVoxelAcoustics({
      listener: [0.5, 0.5, 0.5], emitter: [4 + 1e-13, 0.5, 0.5],
      grid: grid(1, x => x === 4 ? undefined : air),
    });
    expect(sliver.status).toBe("unavailable");
    expect(sliver.sampledCellCount).toBe(5);
    expect(sliver.estimate.gain).toBe(0);
  });
  it("fails closed for unknown or malformed material, bounded cells/runs and host read exception", () => {
    const sample = (read: ResidentVoxelAcousticGrid["readCell"], bounds = {}) => sampleResidentVoxelAcoustics({
      listener: [0.5, 0.5, 0.5], emitter: [5.5, 0.5, 0.5], grid: grid(1, read), ...bounds,
    });
    for (const result of [sample(x => x === 2 ? undefined : air), sample(() => { throw Error("source unavailable"); }),
      sample(() => ({ kind: "material", material: { materialId: "broken" } } as ResidentVoxelAcousticCell)),
      sample(() => air, { maximumCells: 1 }), sample(x => x % 2 ? wood : stone, { maximumRuns: 1 })]) {
      expect(["unavailable", "budget-exhausted"]).toContain(result.status);
      expect(result.estimate.gain).toBe(0);
      expect(result.estimate.hardClipped).toBe(true);
      expect(result.estimate.distanceGain).toBeGreaterThan(0);
    }
    expect(sample(() => barrier).estimate.hardClipped).toBe(true);
    const disabled = sample(() => { throw Error("must not sample"); }, { enabled: false });
    expect(disabled.status).toBe("disabled");
    expect(disabled.sampledCellCount).toBe(0);
    expect(disabled.estimate.gain).toBeCloseTo(disabled.estimate.distanceGain);
    expect(disabled.estimate.hardClipped).toBe(false);
  });
  it("validates inputs, zero distance and source relative pan", () => {
    const input = { listener: [1, 2, 3] as const, emitter: [1, 2, 3] as const, grid: grid(1, () => { throw Error("no ray"); }) };
    const zero = sampleResidentVoxelAcoustics(input);
    expect(zero.status).toBe("sampled");
    expect(zero.sampledCellCount).toBe(0);
    expect(zero.estimate.gain).toBe(1);
    expect(zero.estimate.pan).toBe(0);
    for (const size of [0, -1, NaN, 5]) expect(() => sampleResidentVoxelAcoustics({ ...input, grid: grid(size, () => air) })).toThrow();
    for (const wrap of [0, 1.1, Infinity]) expect(() => sampleResidentVoxelAcoustics({ ...input, grid: grid(1, () => air, wrap) })).toThrow();
    expect(() => sampleResidentVoxelAcoustics({ ...input, maximumCells: 0 })).toThrow();
    expect(() => sampleResidentVoxelAcoustics({ ...input, maximumRuns: 257 })).toThrow();
    const pan = sampleResidentVoxelAcoustics({ listener: [0.25, 0.25, 0.25], emitter: [2.25, 0.25, 0.25],
      listenerRight: [-1, 0, 0], grid: grid(1, () => air) });
    expect(pan.estimate.pan).toBe(-1);
  });
});
