# Acoustic Propagation and Adapter Plan

Status: Accepted implementation plan. Tasks: #1, #2, #41, #42.
Feature: Plasius-LTD/plasius-ltd-site#887.
Flag: `game.audio.sfx-occlusion.enabled`.

Preserve the current direct-path API. Add distance-only gain, emitter-radius
spread and dry reverb defaults to its output. A propagation layer consumes
explicit host-owned zones, portal/door routes and optional physics path samples.
Portal openness interpolates closed-material transmission/filtering; only sealed
materials and disconnected zones hard-clip. Outputs include bounded spread/wet
hints and reusable smoothing state, not a claim of full reflection/diffraction.

Sampling adapters project immutable host snapshots, reject stale/future data,
honor zero-work/obstacle/path budgets, and bound asynchronous projection/query
work with cancellation and deadlines. Failure returns distance/pan fallback and
stable content-free reason codes, never provider errors or world coordinates.

`@plasius/scene-object` supplies validated objects, but bounds can be viewport or
local units; hosts must explicitly project to world metres. `@plasius/scene-runtime`
owns layout/composition, not authoritative physical coordinates.
`@plasius/gpu-physics` supplies committed world-snapshot revisions and the existing
`sweepSphereAabb` collision query. Inject that query and revision-owned body bounds
instead of reimplementing collision or importing renderer/GPU internals.

Tests cover open/closed/sealed doors, zones, material normalization, invalid
geometry, sampled paths, bounded/stale/cancelled/timed-out adapters and smoothing.
Require >=80% coverage and changed-source LCOV, docs/type/lint/build/pack checks
and approved main CI/CD. Disabling occlusion skips sampling while retaining
basic distance/pan; hosts retain world truth and remote flag evaluation.
