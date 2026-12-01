# ADR 0003: Projected Snapshots and Explicit Portal Paths

- Status: Accepted
- Date: 2026-12-01
- Feature: Plasius-LTD/plasius-ltd-site#887
- Tasks: #1, #2, #41, #42
- Flag: `game.audio.sfx-occlusion.enabled`

## Decision

Separate material normalization, direct-path math, propagation composition and
adapter lifecycle into focused modules, retaining the root public exports.
Reference the released core hint contract as types. Hosts project validated scene
and committed physics state into local world metres; no renderer/GPU runtime is
imported and no domain authority moves into audio.

Use explicit host/pathfinding-owned portal routes. Interpolate door transmission
from openness and its closed material; reserve hard clips for no-transmission or
disconnected regions. Spread/reverb are bounded hints, not full room simulation.
Reuse injected physics sweep queries for hit intervals rather than implementing
another collision engine. Keep distance gain separate for safe flag rollback.

Bound samples, paths, snapshot age, duration and concurrency. Timed-out work that
ignores cancellation retains its slot until actual settlement. Failures expose
stable reason codes and distance/pan fallback, never raw adapter errors.

## Validation and Rollback

Unit tests pin normalization, doors/zones, paths, budgets, stale data, cancellation,
timeouts, ignored-abort capacity and smoothing. All changed runtime modules must
appear in LCOV with >=80% coverage. Disabling the existing occlusion flag skips
ports and preserves basic spatial presentation. Publish only via main CI/CD.
