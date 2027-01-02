# ADR-0004: Resident voxel direct-path acoustics

## Status

Accepted — bounded portable path adapter, host rollout unchanged.

## Context

A native voxel collision world may contain many neighboring cells of the same physical material. Treating every voxel as an independent acoustic barrier multiplies interface transmission by voxel count: equivalent geometry changes loudness when its resolution or partition changes. A body list bounded by first-N candidates also cannot prove a clear path through missing resident collision.

## Decision

- Export `sampleResidentVoxelAcoustics` over an explicitly host-provided uniform metre grid, cell lookup and approved acoustic material coefficients. Traverse exact positive-length cell intervals along a direct segment using deterministic grid stepping. Cross tied grid faces together; half-open ownership excludes zero-volume grazing neighbors. Optional X-periodic topology chooses the shortest wrapped source displacement and canonical cell lookup, with deterministic half-period tie.
- Merge contiguous cells with equivalent normalized material coefficients into one run with actual accumulated thickness, including across resident boundaries. Air or changed coefficients end a run. Existing propagation owns gain, distance, pan, filter and other hints; no new transmission law or material defaults are introduced by the adapter.
- Bound lookup count (default 1,024, maximum 4,096) and material runs (maximum 256). Unknown/unloaded cells, invalid/incomplete material coefficients, reader failure or exhausted budgets return explicitly unavailable/budget-exhausted with conservative zero gain and low-pass hint, not a fabricated clear route. Explicitly disabled host policy remains a distinct distance/pan fallback and performs no lookup.
- Hosts decide presentation and admission using already evaluated flags, collision residency and listener pose. For incomplete enabled evidence, do not start or stop an active cue rather than assume published WebAudio parameter smoothing makes silence instantaneous. Do not use result status as terrain/world permission.
- Preserve existing direct, propagation, projected scene and physics adapter contracts. No collision engine, storage, network, browser microphone, providers or feature flag writes are introduced.

## Consequences

Physical wall thickness no longer changes attenuation solely because cells are subdivided. The explicit structural read port allows native collision occupancy without coupling the public package to a renderer or generator. This is one direct ray and a uniform authored grid; no diffraction, reflections, dynamic mixed resolution, arbitrary transformed voxel assets, multi-ray averaging or hardware performance claim. The host still owns residency, material mapping, updates, smoothing, accessibility, flag/gesture and physical-device listening.

## Validation

Unit tests cover equal-thickness walls at three resolutions, separate barriers/material coefficients, partial intervals and diagonal face ties, signed/negative boundaries and X wrap, source-relative pan, explicit disabled fallback, unavailable/malformed/budget controls and zero-distance input. An optional offline consumer fixture imports an exact local world candidate and released WebAudio package, creates actual native three-slab cave collision occupancy and uses an original non-musical noise PCM cue through real Chromium OfflineAudioContext. It verifies near/far/seam attenuation, real stereo pan swap, fractional stone obstruction/low-pass, full obstruction, explicitly gated missing collision silence and audible deliberate disabled fallback. No real gesture or microphone/device listening is claimed.
