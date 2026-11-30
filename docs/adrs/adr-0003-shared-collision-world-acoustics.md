# ADR 0003: Shared collision world acoustics and adaptive sampling

- Status: Proposed
- Date: 2026-11-30
- Scope: Feature [site #887](https://github.com/Plasius-LTD/plasius-ltd-site/issues/887), Story [site #895](https://github.com/Plasius-LTD/plasius-ltd-site/issues/895), Task [#2](https://github.com/Plasius-LTD/game-audio-spatial/issues/2).
- Rollout: host-resolved `game.audio.sfx-occlusion.enabled`.

## Context

Playback needs material-dependent obstruction from the same collision positions used
by rendering. The inspected GPU renderer exposes triangle/BVH records and CPU
reference intersection, but no reusable collision-world query service. Acoustic
work must remain bounded and independent of uninterrupted Web Audio playback.

## Decision

Expose a revisioned segment-query port with explicit metres per world unit. Ship a
bounded reference adapter that reads the host's immutable shared AABB snapshot
through `getSnapshot()` on every query. It does not maintain another collision
world or change authoritative geometry. The shared renderer triangle adapter
below, and future voxel/GPU backends, implement the same port and honour its
fidelity, hit limit and abort signal.

Sample deterministic source-aperture rays. Estimate material transmission with the
existing estimator at distance zero, average squared gains, then take the square
root. Playback owns distance attenuation exactly once. Partial visibility is an
occlusion approximation; it is not physical diffraction, reflection or reverb.

Start with nine rays at 20 Hz. Balanced uses five rays at 12 Hz; low uses one ray
at 5 Hz and asks the adapter for coarse geometry. Every tier retains occlusion.
Global query/emitter limits and fair rotation bound work independently of tier.
No package-local FPS controller is introduced. An injected factory from
`@plasius/gpu-performance` creates the real quality ladder and applies changes to
the sampler, preserving the existing governor's hysteresis and policy ownership.

Only one update batch is in flight. Timeout, cancellation, changing poses, world
revisions, removal and teardown prevent stale results from reaching playback.
Failures retain the previous valid estimate. Disabled rollout performs no queries
and exposes neutral obstruction. Web Audio smooths parameter application on its
audio clock; frame rate does not become the audio playback clock.

## Acceptance and limitations

Tests cover bounded work and fairness, all quality tiers, material transmission,
partial visibility, segment bounds, inside-volume paths, self exclusions,
cancellation/timeouts, stale results, invalid data and disable/teardown. Public
entrypoints remain compatible; new contracts use right-handed Y-up tuple vectors.
The AABB adapter is a coarse reference backend with an explicit collider cap,
not a mesh-accurate BVH or a claim of GPU execution. Material presets are authored
game values, not calibrated acoustic measurements. Query timeout cannot interrupt
a synchronous host backend; that backend must enforce its own computational bound.

## Shared renderer BVH adapter

High and balanced sampling can traverse the host's existing CPU-accessible
`WavefrontMeshAcceleration` nodes and triangles. The adapter neither rebuilds
acceleration nor clones topology. It delegates two-sided triangle intersection to
the renderer's exported `intersectWavefrontReferenceTriangle`, injected by the
host, and bounds visited nodes and tested triangles for each query. Malformed
cycles, exhausted budgets, missing CPU geometry and unsupported instanced/TLAS
layouts produce an explicitly truncated result, never a false clear path.

The host explicitly maps each mesh to an acoustic collider/material and authored
effective thickness. Repeated triangles, coplanar edges and an entry/exit pair for
the same authored collider are charged once. Separate walls must have separate
mesh/collider bindings; arbitrary render meshes are not inferred to be watertight
solids. Optical transmission never becomes acoustic transmission implicitly.

Low quality can delegate to a host-provided shared AABB world, but only when both
world ports declare the same units and revision. This makes geometry reduction
real while preserving the same authoritative world. Without a coarse backend,
low quality retains exact triangle traversal with the reduced ray count/cadence.

The first adapter supports world-space, non-instanced CPU BVHs. GPU-only buffers
and renderer instance TLAS/BLAS transforms need a later backend. This is CPU
geometry reuse, not GPU execution or GPU readback.
