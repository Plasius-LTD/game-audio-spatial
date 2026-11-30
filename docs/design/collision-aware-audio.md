# Collision-aware audio sampling

This design extends the existing audio runtime boundary. See ADR 0003 and Task #2.
It changes acoustic presentation only; game collision truth is owned by the host.

## Data flow

The host provides a revisioned snapshot of its collision world and tuple positions
in the same right-handed Y-up coordinates used by the renderer. A `metersPerUnit`
value converts source radii and intersection lengths without rescaling world truth.
The reference AABB adapter intersects only the source-listener segment, excludes
requested object IDs, and returns actual entry/exit thicknesses. Hits are sorted
and capped. A truncated query is rejected so omitted barriers cannot silently
produce a clear path.

The scheduler stores at most 256 emitters by default, scans them fairly from a
rotating cursor, and submits only a bounded number of ray queries. The default
high profile uses nine rays per emitter, a 50 ms update interval, at most 72 rays
and eight emitters per update. Balanced uses five rays, 1000/12 ms, 40 rays/eight
emitters. Low uses one ray, 200 ms, 16 rays/16 emitters. These are tuning defaults,
not measured hardware guarantees. Host limits may further cap each update.

An in-flight batch does not queue additional batches. Query promises run with a
shared finite batch deadline and abort signal. A host backend must honour abort;
a non-cooperative promise is detached after timeout and cannot apply results.
The sampler never reads pixels or maps a GPU buffer on the audio render thread.

Results are applied only when emitter/listener poses, the world revision and the
active generation still match. World and pose changes are sampled at the next tier cadence, so a moving world
does not accidentally turn a 5 Hz tier into per-frame queries. The last
valid result survives a transient backend failure. Disabling clears obstruction;
removal/dispose clears emitter state and aborts pending work. No diagnostic
snapshot includes positions, raw speech, asset URLs or provider information.

## Playback handoff

`onEstimate(id, estimate)` or `getEstimate(id)` gives gain and cutoff. These are
material-only values; a panner may supply distance attenuation separately. Apply
changes with Web Audio parameter smoothing. Do not restart a voice to update
occlusion. Speech, music, ambient, effect and general buses remain playback
responsibilities. Non-diegetic music/UI need not register spatial emitters.

## Governor handoff

`createAcousticPerformanceAdapter(factory, scheduler)` delegates level creation
to the host's actual `createQualityLadderAdapter` from `@plasius/gpu-performance`.
The lowest level preserves one coarse query. No new frame-rate adaptation loop is
introduced. Host applications should count acoustic query costs in their existing
CPU/GPU frame samples, use measured performance on target devices, and preserve
speech/warning priority at the playback voice-allocation layer.

## Concrete renderer BVH backend

`createSharedRendererBvhCollisionWorld` reads the renderer's existing world-space
CPU BVH. Positive `triangleCount` leaves contain contiguous triangle ranges;
interior nodes use `leftChild`/`rightChild`. The existing renderer intersector is
injected and receives those exact triangle objects. High/balanced use triangle
geometry; low can delegate to a same-units, same-revision AABB world. No topology
is copied or rebuilt. Per-ray node and triangle caps bound traversal.

Explicit `triangleCount` distinguishes a truly empty world from GPU-only geometry
with empty CPU arrays. Explicit `layout` rejects instanced TLAS data, whose leaf
indices have different meanings. Missing geometry, cycles, malformed ranges or
exhausted traversal budgets produce truncated results. GPU execution/readback and
instanced transforms are not implemented by this CPU adapter.

The host maps mesh IDs to acoustic collider/material/effective-thickness bindings.
One collider is charged once, deduplicating shared triangle edges and entry/exit
faces. Separate walls must have separate authored bindings. The model does not
infer watertight volume thickness from arbitrary render topology or optical
properties. The renderer's existing source-intersection epsilon applies.

The concrete CPU queries settle within the same task. Asynchronous query providers
with latency longer than a moving pose's update interval can have every result
rejected by strict pose freshness. Such providers require a separately validated
bounded pose-tolerance/prediction strategy; disabling the guard is not safe.
