# @plasius/game-audio-spatial

## Scene Sampling

`sampleAcousticScene({ listener, emitter, obstacles, enabled, listenerRight })`
accepts world-space positions and up to 256 axis-aligned obstacle bounds from the
host's scene/physics adapter. It measures segment thickness through each crossed
obstacle and returns distance/material attenuation, filter cutoff, pan and hit IDs.
An explicit `enabled: false` retains distance/pan while bypassing obstacles.
`listenerRight` defaults to world +X. Supply the camera's right axis for rotated listeners.
`smoothAcousticParameters(previous, target, elapsedSeconds)` smooths transitions.
For oriented geometry, the host can pass physics raycast thickness samples directly
to `estimateAcousticOcclusion`. This direct-path approximation does not simulate
diffraction, reflections or room reverb.

## Propagation and Host Adapters

`sampleAcousticPropagation` adds explicit zones, door/portal openness and optional
host-owned `pathSample` hits. Supply a portal route when listener/emitter zones
differ; absent connectivity is an explicit disconnected-zone hard clip. Closed
wood/glass doors transmit muffled sound; only no-transmission materials seal it.
`distanceGain` remains separate from material gain, and `spread`/`reverbSend` are
bounded presentation hints. The host supplies any trusted room impulse response.
`smoothAcousticPropagation` accepts/preserves full estimates as smoothing state.

`createAcousticSceneAdapter({ project, samplePaths })` samples projected snapshots
with default limits of 64 obstacle samples across four query paths, 250 ms maximum
snapshot age, an 8 ms deadline and four concurrent operations. Controls can lower
budgets, skip work or cancel. Stale, unavailable, cancelled or timed-out providers
return distance/pan fallback with stable reason codes. An ignored cancellation
retains its capacity slot until the provider actually settles, preventing retry
storms. The adapter does not retry or retain world state.

The adapter checks the original capture time after projection and again after
optional path sampling. A capture made during projection is valid. Ages from
zero through `maximumSnapshotAgeMs` inclusive are accepted. Future or expired
captures return `stale` with `stale-snapshot`. Omit `nowEpochMs` to read the
current epoch at each check. Passing a value fixes the clock for that sample
while the cancellation timer continues to run.

`projectAcousticObjects` processes a bounded prefix with an explicit world-metre
projector. Validate `@plasius/scene-object` manifests with its existing validator;
do not reinterpret viewport/local bounds as metres. `@plasius/scene-runtime`
composition/layout remains host-owned and is not physical world authority.

`createPhysicsAcousticPathSampler` injects the published
`@plasius/gpu-physics/collision` `sweepSphereAabb` query and a `readBodies` callback.
It reuses forward/reverse sweeps to measure path thickness without duplicating
collision logic. Read bodies for the committed
`PhysicsWorldSnapshot.authoritativeTransformRevision`; preserve the original
wall-clock capture time. `simulationTimeMs` is not an epoch timestamp.

```ts
import { sweepSphereAabb } from "@plasius/gpu-physics/collision";
import { createAcousticSceneAdapter, createPhysicsAcousticPathSampler } from "@plasius/game-audio-spatial";

// Host callbacks project validated, revision-owned data into world metres.
const adapter = createAcousticSceneAdapter({
  project: projectCommittedWorldSnapshot,
  samplePaths: createPhysicsAcousticPathSampler({ sweepSphereAabb, readBodies }),
});
const result = await adapter.sample(worldSnapshot, { listener, emitter }, {
  enabled: storedAudioFlags.sfxOcclusion, signal, maximumObstacles: 32,
});
runtime.updateSpatial(commandId, result.estimate);
```

The only package dependency is the lightweight core contract, imported as types.
Scene, renderer and physics implementations remain optional host ports and can be
lazy-loaded by the host. See [the adapter design](docs/design/acoustic-propagation-adapters.md)
and [TDR 0001](docs/tdrs/tdr-0001-acoustic-adapter-pipeline.md).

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

## Usage

```ts
import {
  packageDescriptor,
  GAME_AUDIO_SPATIAL_PACKAGE,
  GAME_AUDIO_SPATIAL_FEATURE_FLAG_ID,
} from "@plasius/game-audio-spatial";

console.log(packageDescriptor.packageName === GAME_AUDIO_SPATIAL_PACKAGE);
console.log(packageDescriptor.featureFlagId === GAME_AUDIO_SPATIAL_FEATURE_FLAG_ID);
```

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


## Resident voxel paths

`sampleResidentVoxelAcoustics` traverses a bounded known-resident uniform
collision grid and coalesces contiguous identical acoustic material into
continuous thickness runs. The existing propagation model then estimates
source-relative distance, pan, gain and filtering, including optional wrapped X.
Missing collision or exhausted enabled budgets return conservative silence,
distinct from deliberate host-disabled distance/pan fallback. Consumers should
gate or stop incomplete enabled paths rather than assume instantaneous
WebAudio gain smoothing. See [resident voxel acoustics](./docs/resident-voxel-acoustics.md)
for the structural read port and optional real native geometry/WebAudio fixture.
