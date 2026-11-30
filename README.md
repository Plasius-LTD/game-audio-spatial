# @plasius/game-audio-spatial

[![npm version](https://img.shields.io/npm/v/@plasius/game-audio-spatial.svg)](https://www.npmjs.com/package/@plasius/game-audio-spatial)
[![Build Status](https://img.shields.io/github/actions/workflow/status/Plasius-LTD/game-audio-spatial/ci.yml?branch=main&label=build&style=flat)](https://github.com/Plasius-LTD/game-audio-spatial/actions/workflows/ci.yml)
[![coverage](https://img.shields.io/codecov/c/github/Plasius-LTD/game-audio-spatial)](https://codecov.io/gh/Plasius-LTD/game-audio-spatial)
[![License](https://img.shields.io/github/license/Plasius-LTD/game-audio-spatial)](./LICENSE)
[![Code of Conduct](https://img.shields.io/badge/code%20of%20conduct-yes-blue.svg)](./CODE_OF_CONDUCT.md)
[![Security Policy](https://img.shields.io/badge/security%20policy-yes-orange.svg)](./SECURITY.md)
[![Changelog](https://img.shields.io/badge/changelog-md-blue.svg)](./CHANGELOG.md)

Spatial acoustic obstruction and occlusion contracts for Plasius game audio.

Apache-2.0. ESM + CJS builds. TypeScript types included.

## Installation

```bash
npm install @plasius/game-audio-spatial
```

## Scope

This repository is part of the Plasius in-game audio package suite.

It owns:

- listener and emitter pose contracts
- acoustic material and obstacle profiles
- deterministic obstruction estimates for gain, low-pass, spread, and hard-clip hints
- adapter boundaries for scene and physics integrations

It does not own game-world authority, speech provider credentials, raw TTS generation, or product-specific feature-flag evaluation.

## Feature Flag

- `game.audio.sfx-occlusion.enabled`

## Collision-aware playback

The sampler reads the same **host-owned collision snapshot** that your game uses
for rendering and physics. The shared AABB adapter is an executable coarse
reference backend. A mesh, voxel or GPU collision service can implement the same
`AcousticCollisionWorld` port; the current renderer does not export such a query
service yet. No second authoritative world is created here.

```ts
import {
  createSharedAabbCollisionWorld,
  createAcousticOcclusionScheduler,
  DEFAULT_ACOUSTIC_MATERIALS,
  type AcousticCollisionSnapshot,
} from "@plasius/game-audio-spatial";

// The application owns this immutable snapshot and updates its revision whenever
// collision geometry/materials change. Use its existing world accessor here.
let sharedCollisionSnapshot: AcousticCollisionSnapshot = {
  revision: 1,
  colliders: [{
    id: "wooden-door",
    min: [4, -2, -2],
    max: [4.1, 2, 2],
    material: DEFAULT_ACOUSTIC_MATERIALS.wood,
  }],
};
const collisionWorld = createSharedAabbCollisionWorld({
  getSnapshot: () => sharedCollisionSnapshot,
  metersPerUnit: 1,
});
const acoustics = createAcousticOcclusionScheduler({
  world: collisionWorld,
  enabled: true, // supply the host's remotely resolved audio-occlusion flag
  onEstimate: (emitterId, estimate) => {
    // Apply estimate.gain and estimate.lowPassHz to the existing playback voice.
    // Smooth AudioParams on the audio clock; do not restart the voice.
  },
});
acoustics.setListener([10, 0, 0]);
acoustics.upsertEmitter({ id: "speaker", position: [0, 0, 0], radiusMeters: 0.2 });
await acoustics.update(0); // host monotonic milliseconds, called from its update loop
const transmission = acoustics.getEstimate("speaker");

// Host publishes an opened-door snapshot. It remains the world owner.
sharedCollisionSnapshot = { revision: 2, colliders: [] };
await acoustics.update(50);
acoustics.removeEmitter("speaker");
acoustics.dispose();
```

Coordinates are right-handed, Y-up tuples. `metersPerUnit` is explicit, so authored
source radii and traversed wall thickness remain meaningful across scene scales.
Use `ignoreColliderIds` on each emitter to exclude its own collider and, where
appropriate, the listener's collider. Both ray endpoints are clipped to the
source-listener segment, including sources inside a volume.

**Sampled gain is material-only.** The existing standalone
`estimateAcousticOcclusion({ distanceMeters, obstacles })` retains its historical
distance attenuation for compatibility. The new sampler calls that estimator at
distance zero so a Web Audio panner can apply distance exactly once.

## High-fidelity renderer geometry

When the renderer already has a CPU-accessible, world-space
`WavefrontMeshAcceleration`, use it directly. The adapter traverses its existing
BVH and delegates exact two-sided triangle tests to the renderer's existing
intersection function. It does not copy triangles, rebuild acceleration, or read
GPU buffers back to the CPU.

```ts
import { intersectWavefrontReferenceTriangle } from "@plasius/gpu-renderer";
import { createSharedRendererBvhCollisionWorld } from "@plasius/game-audio-spatial";

const detailedWorld = createSharedRendererBvhCollisionWorld({
  getSnapshot: () => ({
    revision: scene.collisionRevision, // host-owned authoritative snapshot revision
    acceleration: rendererConfig.meshAcceleration,
    triangleCount: rendererConfig.triangleCount,
    layout: rendererConfig.instancing ? "instanced" : "world-triangles",
  }),
  intersectTriangle: intersectWavefrontReferenceTriangle,
  resolveMesh: meshId => {
    const binding = scene.acousticMeshBindings.get(meshId);
    if (binding === undefined) throw new Error("Missing acoustic mesh binding.");
    return binding; // null is an explicitly authored non-acoustic mesh
  },
  coarseWorld: collisionWorld, // optional shared AABBs from the previous example
  metersPerUnit: 1,
});
```

`scene` and `rendererConfig` above are host-provided state, not new library globals.
Each acoustic binding explicitly supplies `{ colliderId, material,
thicknessMeters }`; return `null` only for intentionally non-acoustic meshes.
Optical glass transparency or visual material transmission is never interpreted
as acoustic transmission. Missing bindings must be supplied by the application.

High and balanced profiles use exact triangles; the low profile uses `coarseWorld`
when supplied and when units/revision agree. Without it, low retains triangle
accuracy with one ray and a lower update cadence. This preserves triangle openings
at higher quality while permitting coarser obstruction under load.

Repeated triangles on an edge and entry/exit faces sharing a collider ID are
charged once using its authored **effective thickness**. This supports thin/open
surfaces without pretending an arbitrary visual mesh is a closed solid. Distinct
walls must use distinct mesh/collider bindings. A single building mesh containing
several independent walls needs host partitioning or a richer collision backend;
this adapter cannot infer those solid boundaries.

Defaults cap each ray at 2048 visited BVH nodes and 4096 tested triangles. Cycles,
invalid leaf ranges, exhausted budgets, incomplete GPU-only CPU arrays and
instanced TLAS layouts return `truncated: true`; the scheduler retains its prior
valid result. A truly empty world is distinct from absent CPU geometry through
required `triangleCount` and `layout`. The renderer intersector's own source
intersection epsilon applies (currently 0.001 world units).

The first concrete adapter supports non-instanced **world-space CPU geometry**.
Instanced TLAS/BLAS transforms and GPU-only query dispatch remain separate backend
work. The AABB fallback can still represent a shared instanced world at low tier.

## Adaptive fidelity

| Profile | Rays per emitter | Update rate | Max queries per update | Max emitters per update |
|---|---:|---:|---:|---:|
| High (default) | 9 | 20 Hz | 72 | 8 |
| Balanced | 5 | 12 Hz | 40 | 8 |
| Low | 1 | 5 Hz | 16 | 16 |

All profiles preserve occlusion. Lower profiles pass a lower `fidelity` hint to
world queries. The shared renderer BVH adapter uses exact triangles for high and
balanced, and can select the shared AABB world for low. A standalone AABB adapter
remains coarse in every profile. The values above
are tuning defaults, not hardware performance guarantees. Pose and collision
revision changes still respect cadence, preventing moving scenes from bypassing
the workload reduction. World revision and pose mismatches discard stale results.

Use the existing governor instead of introducing an audio frame-rate controller:

```ts
import { createQualityLadderAdapter } from "@plasius/gpu-performance";
import { createAcousticPerformanceAdapter } from "@plasius/game-audio-spatial";

const audioBudget = createAcousticPerformanceAdapter(
  options => createQualityLadderAdapter(options),
  acoustics,
);
const unregister = governor.registerModule(audioBudget); // existing host governor
// Record normal CPU/GPU/frame timings through the host's governor as usual.
// At teardown, unregister() and acoustics.dispose().
```

The returned value is the **actual gpu-performance ladder**, with that package's
hysteresis, downgrade and recovery ownership. The factory is injected to avoid a
runtime dependency and duplicate governor installation. A dev dependency verifies
compatibility against the released package in tests. Hosts with GPU worker query
backends can additionally register their dispatch budgets using that package's
`createWorkerJobBudgetAdapter`.

## Bounds, failure and lifecycle

- At most 256 registered emitters by default; options can lower or raise the cap
  to 4096. Fair rotation prevents a fixed prefix from consuming every update.
- Optional `maxQueriesPerUpdate`, `maxEmittersPerUpdate` and
  `maxConcurrentQueries` cap work independently of the quality profile. Defaults
  allow the profile caps and at most eight concurrent queries.
- One batch is active at a time; overlapping `update()` calls do not queue work.
  Defaults are a 100 ms query timeout and 250 ms whole-batch deadline.
- Pass `{ signal }` to `update` for caller cancellation. Disabling or disposing
  aborts pending work. A query backend must honour abort and bound synchronous
  work; a JavaScript timeout cannot preempt synchronous code.
- Non-cooperative timed-out queries retain their concurrency slots until they
  really settle, preventing unbounded accumulation of stuck GPU/backend work.
- Async backends must return against the captured poses before those poses change;
  otherwise the strict freshness guard discards their results. The concrete CPU
  adapters finish synchronously. Long-latency worker/GPU backends need a separate
  bounded pose-tolerance or motion-prediction design before use for moving sources.
- Truncated, invalid, rejected, cancelled or stale results preserve the previous
  valid acoustic state. Disabling instead publishes neutral transmission and
  performs zero collision queries.
- AABB snapshots are limited to 4096 colliders by default and reject excess data
  instead of treating omitted walls as empty space. They use bounded linear
  intersection; use an accelerated backend for larger worlds.
- `getSnapshot()` and update reports expose counts and health without positions,
  speech content, asset URLs or automatic analytics transport.

Multi-ray energy blending approximates partial visibility. It does not implement
physical diffraction, reflections, room reverb or calibrated material acoustics.
Playback smoothing, HRTF, mixer buses, reverb and streaming belong in
`@plasius/game-audio-web`.

See [design](./docs/design/collision-aware-audio.md) and
[ADR 0003](./docs/adrs/adr-0003-shared-collision-world-acoustics.md).

## Development

```bash
npm install
npm run build
npm test
npm run test:coverage
npm run pack:check
```

## Governance

- Architecture decisions: [docs/adrs](./docs/adrs)
- Security policy: [SECURITY.md](./SECURITY.md)
- Code of conduct: [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)
- CLA and legal docs: [legal](./legal)

## License

Apache-2.0
<!-- BEGIN PLASIUS RELEASE INTEGRITY -->
## Release integrity

Production package publication runs only from `.github/workflows/cd.yml` on
protected `main`. The job verifies that the prepared commit is still the
current main commit and has an exact successful `ci.yml` push result before it
mutates release state. Public package CI runs on GitHub-hosted capacity so it
cannot execute on company-managed runners. npm publication runs on
GitHub-hosted Node.js 24 with
npm 11.5.1 or newer, uses the protected `production` environment and
short-lived npm OIDC with provenance, and has no long-lived npm write-token
fallback. Rollback disables CD; it never rewrites published package history.
<!-- END PLASIUS RELEASE INTEGRITY -->
