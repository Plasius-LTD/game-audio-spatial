import { describe, expect, it } from "vitest";
import { sampleAcousticScene, smoothAcousticParameters, DEFAULT_ACOUSTIC_MATERIALS as materials } from "../src/index.js";

describe("scene sampling", () => {
  const wall = { obstacleId: "wall", min: [-1, -1, -1] as const, max: [1, 1, 1] as const, material: materials.stone };
  it("computes crossed thickness and ignores walls outside the segment", () => {
    const clear = sampleAcousticScene({ listener: [-3, 0, 0], emitter: [3, 0, 0], obstacles: [] });
    const blocked = sampleAcousticScene({ listener: [-3, 0, 0], emitter: [3, 0, 0], obstacles: [wall] });
    expect(blocked.gain).toBeLessThan(clear.gain);
    expect(blocked.lowPassHz).toBe(2200);
    expect(blocked.obstacleIds).toEqual(["wall"]);
    expect(sampleAcousticScene({ listener: [-3, 3, 0], emitter: [3, 3, 0], obstacles: [wall] }).obstacleIds).toEqual([]);
    expect(sampleAcousticScene({ listener: [-4, 0, 0], emitter: [-3, 0, 0], obstacles: [wall] }).obstacleIds).toEqual([]);
  });
  it("supports hard clips, disabled occlusion, pan and coincident poses", () => {
    const input = { listener: [-3, 0, 0] as const, emitter: [3, 0, 0] as const, obstacles: [{ ...wall, material: materials.sealedBarrier }] };
    expect(sampleAcousticScene(input).gain).toBe(0);
    expect(sampleAcousticScene({ ...input, enabled: false }).gain).toBeGreaterThan(0);
    expect(sampleAcousticScene(input).pan).toBeGreaterThan(0);
    expect(sampleAcousticScene({ listener: [0, 0, 0], emitter: [0, 0, 0], obstacles: [] }).pan).toBe(0);
  });
  it("rejects invalid geometry and bounds obstacle work", () => {
    expect(() => sampleAcousticScene({ listener: [NaN, 0, 0], emitter: [0, 0, 0], obstacles: [] })).toThrow();
    expect(() => sampleAcousticScene({ listener: [0, 0, 0], emitter: [1, 0, 0], obstacles: Array(257).fill(wall) })).toThrow();
    expect(() => sampleAcousticScene({ listener: [0, 0, 0], emitter: [1, 0, 0], obstacles: [{ ...wall, min: [2, 2, 2] }] })).toThrow();
  });
  it("smooths transitions with a time-independent exponential response", () => {
    const previous = { gain: 1, lowPassHz: 20000, pan: -1 };
    const target = { gain: 0.2, lowPassHz: 2000, pan: 1 };
    const next = smoothAcousticParameters(previous, target, 0.1);
    expect(next.gain).toBeGreaterThan(0.2);
    expect(next.gain).toBeLessThan(1);
    expect(smoothAcousticParameters(previous, target, 0)).toEqual(previous);
    expect(() => smoothAcousticParameters(previous, target, -1)).toThrow();
  });
});
