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
