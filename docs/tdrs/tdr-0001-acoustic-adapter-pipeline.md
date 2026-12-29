# TDR 0001: Acoustic Adapter Pipeline

Status: Accepted. Related ADR: 0003.

1. Validate frame controls and fresh listener/emitter poses in a local acoustic
   frame (coordinates within one million metres).
2. Return basic distance/pan immediately for disabled or zero-budget sampling.
3. Acquire bounded dependency capacity and link caller cancellation/deadline.
4. Project a committed host snapshot. Validate opaque identity and its original
   epoch capture time after projection. Repeat the age check after awaiting
   optional paths, before using them. Keep the original capture timestamp.
   Accept ages in [0, maximumSnapshotAgeMs]. Read the current epoch at each
   check unless the caller supplied a fixed nowEpochMs for the sample.
   The timeout budget still starts at admission.
5. Use a bounded obstacle prefix, or optional physics/path samples whose total
   hit count honors the shared budget. Select the strongest valid host path
   deterministically; do not implement navigation or graph search here.
6. Combine hit material loss, explicit portal openness and listener-zone wet hint.
   Preserve separate distance gain and full reusable smoothing state.
7. Release capacity only when underlying work settles. A provider ignoring abort
   cannot accumulate unbounded new queries. No automatic retries are performed.

## Existing Package Composition

- `@plasius/scene-object`: reuse `validateSceneObjectManifest`; its object bounds
  and transforms require explicit host conversion because viewport/local units
  are not physical metres. `SceneObjectManifest["objects"][number]` is the public
  object type; no private renderer types are imported.
- `@plasius/scene-runtime`: reuse composition/validation for layouts and map its
  zone identities through the host's physical projection. Layout rectangles do
  not establish world geometry or acoustic connectivity.
- `@plasius/gpu-physics@0.1.19`: reuse committed `PhysicsWorldSnapshot` revisions
  and inject the published collision subpath's `sweepSphereAabb`. Read body bounds
  for that revision. Simulation time is not wall-clock capture time.

The design and README include the host composition contract. Test mock ports,
finite failure paths and real published signatures; retain source coverage, lint,
type/build/pack checks and main CI/CD. Existing remote flag rollback owns enablement.
