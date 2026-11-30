import { describe, expect, it, vi } from "vitest";
import { createGpuPerformanceGovernor, createQualityLadderAdapter } from "@plasius/gpu-performance";
import { createAcousticOcclusionScheduler, createAcousticPerformanceAdapter, type AcousticTraceRequest } from "../src/index.js";

describe("existing GPU performance governor integration", () => {
  it("reduces ray detail and cadence under pressure and restores high quality on recovery", async () => {
    const traceSegment = vi.fn((_request: AcousticTraceRequest) => ({ revision: 1, obstacles: [] }));
    const scheduler = createAcousticOcclusionScheduler({ enabled: true, world: { metersPerUnit: 1, getRevision: () => 1, traceSegment } });
    scheduler.upsertEmitter({ id: "speaker", position: [0, 0, 0] });
    const adapter = createAcousticPerformanceAdapter(options => createQualityLadderAdapter(options), scheduler);
    const governor = createGpuPerformanceGovernor({
      device: { deviceClass: "desktop", mode: "flat", refreshRateHz: 60, supportsWebGpu: true },
      modules: [adapter],
      adaptation: { sampleWindowSize: 4, minimumSamplesBeforeAdjustment: 4, degradeCooldownFrames: 1, upgradeCooldownFrames: 1, minStableFramesForRecovery: 2 },
    });
    expect(adapter.getCurrentLevel().id).toBe("high");
    expect((await scheduler.update(0)).queriesStarted).toBe(9);
    for (let frame = 0; frame < 4; frame += 1) governor.recordFrame({ frameTimeMs: 24 });
    expect(adapter.getCurrentLevel().id).toBe("balanced");
    expect((await scheduler.update(1)).queriesStarted).toBe(5);
    governor.recordFrame({ frameTimeMs: 24 });
    expect(adapter.getCurrentLevel().id).toBe("low");
    expect((await scheduler.update(2)).queriesStarted).toBe(1);
    expect(traceSegment.mock.lastCall?.[0].fidelity).toBe("low");
    for (let frame = 0; frame < 100; frame += 1) governor.recordFrame({ frameTimeMs: 8 });
    expect(adapter.getCurrentLevel().id).toBe("high");
    expect((await scheduler.update(3)).queriesStarted).toBe(9);
    expect(scheduler.getEstimate("speaker")?.gain).toBe(1);
    scheduler.dispose();
  });
});
