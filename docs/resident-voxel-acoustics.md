# Resident voxel direct acoustic paths

The host supplies a uniform metre grid, canonical cell lookup and approved material profiles from the actual resident collision source. `readCell(x,y,z)` returns known air, known material with complete acoustic coefficients, or undefined for missing/unavailable evidence. It does not grant any authority over geometry. Cell size is 0.125–4 m; an optional X wrap period must equal an integer number of cells. The caller is responsible for correct world-to-grid transforms, consistent collision/material versions and appropriate local frame.

```ts
import { sampleResidentVoxelAcoustics } from "@plasius/game-audio-spatial";

const result = sampleResidentVoxelAcoustics({
  listener,
  emitter,
  listenerRight,
  enabled: hostEvaluatedOcclusionEnabled,
  grid: {
    origin,
    cellSizeMeters,
    wrapXMeters,
    readCell: readKnownResidentCollisionCell,
  },
  maximumCells: 1024,
  maximumRuns: 256,
});
```

The direct ray walks only positively intersected cell intervals; it crosses tied faces at once, with floating-point tie tolerance of 1e-12 in normalized parameter space. Equivalent adjacent normalized material coefficients are aggregated into a single run, preserving physical thickness rather than multiplying per-voxel interface transmission. Separated runs or different coefficients remain distinct. Existing propagation handles attenuation and pan, including a shortest X wrapped emitter image when configured.

- **sampled:** complete known bounded direct path; estimate can update an opted-in existing voice.
- **disabled:** deliberate host policy bypass, distance/pan fallback and no grid lookup.
- **unavailable / budget-exhausted:** incomplete enabled evidence, zero gain/hard-clip and conservative filter. This is not a measured obstruction classification. Do not start, or stop an active cue for which the host requires fail-closed silence. Existing WebAudio gain smoothing may otherwise continue a short transition; no claim of immediate silence solely from setting a parameter. Reevaluate on geometry admission using the host's existing lifecycle and gesture rules.

No world access, flags, providers, environment data or audio assets are created. One direct ray is not a full acoustic solver; reflections, diffraction, actual mixed-resolution transition handling, multi-ray sampling, device audio behavior and source integration are separate qualifications.

## Optional native geometry / actual WebAudio consumer fixture

Build the package normally. Run with independently pinned existing local tarballs (world candidate, released WebAudio and matching released audio core), existing world dependencies, local Chromium headless shell and existing local Playwright package:

```sh
node tests/fixtures/qualify-resident-voxel-web-audio.mjs \
  <world-tgz> <web-tgz> <core-tgz> <world-node_modules> \
  <chromium-executable> <local-playwright-directory> \
  <world-sha256> <web-sha256> <core-sha256> [report.json]
```

The fixture extracts regular local archive files, checks their pins, uses a bounded native dry cave graph and actual cell-centred occupancy/collider data, and decodes an original procedural **non-musical noise** buffer in the released WebAudio runtime connected to real OfflineAudioContext nodes. It uses no audio device, microphone, network, provider, fetched assets or production game state. The test-only host stops playback for incomplete enabled geometry, not via any new runtime authority. Near/far/seam, pan reversal, open shaft, fractional stone grazing, full obstruction, missing geometry and explicitly disabled fallback outputs are measured. It is independent from normal package CI because it requires a locally supplied candidate world archive and browser. Physical gesture activation, device listening and live route consumption remain separate.

### Recorded native signal evidence

The offline fixture was run twice with byte-identical [signal evidence](./resident-voxel-acoustics-evidence.json). The independently pinned local world candidate generated a real three-slab native cave with 3,838 stitched collider faces, and the released WebAudio 0.3.1/audio core 0.3.1 rendered a decoded deterministic original noise cue in Chromium OfflineAudioContext. No licensed or generated music is used.

At actual source-relative 1 m, 5 m wrapped seam and 10 m clear corridor poses, measured mixed stereo RMS was 0.08347, 0.06575 and 0.05175. Reversing listener-right swapped channels while preserving total RMS. The same upper-shaft source measured clear 0.06986 RMS, a grazing 0.330 m stone run at 2,200 Hz low-pass yielded 0.00261 RMS and high-frequency difference ratio 0.263 (clear 1.367), and full 4.970 m obstruction measured zero steady-state RMS. Missing enabled slab geometry was explicitly stopped by the fixture host and produced zero, while deliberate disabled fallback remained audible at 0.05175 RMS. These are offline settled-output measurements, not an actual device listening, instantaneous parameter-change, live access or full native game integration claim.
