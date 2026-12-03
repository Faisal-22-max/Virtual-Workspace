# Sprint 01 Frontend Integration and QA Report

## Scope

- Branch: `feature/sprint01-virtual-office-frontend`
- No Supabase schema, RLS, migration, or backend contract changes were made.
- No deployment was performed during frontend QA.

## Review summary

The frontend implementation was reviewed against `lib/office-realtime.ts` and `docs/office-realtime-integration.md`.

Verified compatibility areas:

- Private channel topic format: `office:<workspace UUID>`
- Private channel, Presence, and Broadcast configuration
- `player_moved`, `player_stopped`, and `office_layout_updated` event names
- Office Presence validation fields
- Office movement payload validation and sequence ordering
- Workspace and office matching in Realtime context
- Authenticated profile and active-workspace loading

## Bugs fixed

1. Realtime status was changed to `connected` before Presence tracking completed. It now remains `connecting` until `channel.track(...)` returns `ok`.
2. A stale channel could complete office and roster reads after a workspace switch. Realtime callbacks now verify the channel and session context remain active.
3. Presence context did not refresh the active roster on rejoin. Rejoin now refreshes the active roster and reapplies Presence reconciliation.
4. The tab session ID is now initialized once per live component/tab instance with `crypto.randomUUID()`.
5. Office switching now clears the previous office and loading/error state before opening the new office context.
6. Office selection now initializes the local avatar from the selected office's configured spawn point.
7. Realtime tracking now also checks the workspace ID while re-reading the office.
8. New frontend hook and component lint violations were removed.

## Tests passed

| Test | Result |
| --- | --- |
| `npm run build` | Passed |
| Targeted ESLint for Sprint 01 frontend files | Passed |
| `npx eslint components/virtual-office/VirtualOffice.tsx hooks/useOfficeRealtime.ts lib/office/*.ts app/page.tsx app/layout.tsx` | Passed |
| `npx --yes tsx supabase/tests/office_contract_test.mts` | Passed |
| `git diff --check` | Passed |
| Local UI smoke at `http://localhost:3000` | Passed sign-in page render |

The office contract test verified:

- Private topic construction
- Broadcast payload shape and sequence rules
- Presence fields and workspace/office/session context
- Invalid coordinates, directions, versions, IDs, and timestamps

## Tests failed

| Test | Reason |
| --- | --- |
| `node --test supabase/tests/office_contract_test.mts` | Direct Node invocation cannot resolve the source `.js` import while running the `.mts` test. The TypeScript runner variant passed. |
| Full `npm run lint` | Existing `/test-map` prototype violations remain. They are not in the Sprint 01 implementation. |

The full lint output is limited to `app/test-map/page.tsx`:

- `Math.random()` calls during render
- Ref values read during render

No new Sprint 01 frontend lint violations remain.

## Remaining warnings

- The public `/test-map` prototype still has React purity and ref warnings/errors.
- Chromium verified two browser sessions against mocked Supabase HTTP and Realtime. Authenticated development Supabase still requires test credentials.
- Smooth remote movement is CSS-transitioned at 150 ms while Broadcast movement is sampled at 125 ms.
- A layout editor is not implemented; this is outside the Sprint 01 MVP requirement.

## Manual integration QA checklist

### Setup

- [ ] Create test users A and B in the development Supabase project.
- [ ] Use separate devices or isolated browser profiles.
- [ ] Give A and B active membership in the same workspace.
- [ ] Give C active membership only in another workspace.
- [ ] Confirm Development/Test mode; do not use Production.

### Device A / User A

- [ ] Sign in successfully.
- [ ] Confirm the active workspace and office load.
- [ ] Confirm the profile display name is shown.
- [ ] Move with WASD and arrow keys.
- [ ] Move with a map click.
- [ ] Confirm avatar stops cleanly and remains inside map boundaries.
- [ ] Confirm the avatar cannot enter configured collision areas.
- [ ] Resize the browser and confirm normalized movement remains stable.
- [ ] Sign out and confirm the Presence channel is removed.

### Device B / User B

- [ ] Sign in to the same workspace as A.
- [ ] Confirm A and B both appear in the roster.
- [ ] Confirm both display names are correct.
- [ ] Confirm A movement reaches B within 500 ms under light load.
- [ ] Confirm B movement reaches A.
- [ ] Confirm movement and stop packets stop remote walking animation.
- [ ] Confirm a repeated or reordered sequence is not rendered twice.

### Presence and sessions

- [ ] Open a second tab for A in the same browser profile.
- [ ] Confirm one A avatar is shown, not two.
- [ ] Confirm both A Presence sessions are eligible.
- [ ] Close one A tab and confirm the remaining session remains controlling.
- [ ] Close the remaining A tab and confirm the avatar disappears.
- [ ] Reconnect after a network interruption and confirm the session rejoins.
- [ ] Switch workspaces and confirm the old roster and avatars are cleared.
- [ ] Sign out and confirm the old channel and local roster are cleared.

### Cross-workspace and access

- [ ] C cannot read or join A/B's private office topic.
- [ ] C cannot see A/B office avatars or movement events.
- [ ] Malformed or cross-workspace payloads are discarded.
- [ ] Remove B's membership, then confirm B cannot fetch or join on a fresh session.
- [ ] Revoke B while a channel is open and recheck behavior as documented for JWT expiry.
- [ ] A layout refresh hint is received and newer layout versions refetch the office row.
- [ ] A non-admin cannot save layout changes.

## Unverified scenarios

- Real two-device presence and broadcast.
- Real network interruption and Supabase reconnection timing.
- Multiple-tab avatar deduplication.
- Remote movement latency.
- Removed-member eviction during an already-open channel.
- Cross-workspace packet delivery from two real sessions.
- Mobile browser layout with authenticated data.
- Authenticated workspace loading and logout with valid test credentials.

These scenarios require development Supabase access and isolated test accounts.

## Files modified

- `app/page.tsx`
- `app/layout.tsx`
- `app/globals.css`
- `components/virtual-office/VirtualOffice.tsx`
- `hooks/useAvatarMovement.ts`
- `hooks/useOfficeRealtime.ts`
- `lib/office/collision.ts`
- `lib/office/coordinates.ts`
- `lib/office/movement.ts`
- `tests/office-movement.test.mjs`
- `docs/FRONTEND_SPRINT01_QA_REPORT.md`

## Movement regression checks

- TypeScript, ESLint on Sprint 01 source, the production build, and the Presence/Broadcast contract test passed.
- Five collision tests passed, including wall sliding, thin-wall collision, bounds, and movement at different frame rates.
- Two Chromium sessions with mocked Supabase verified local movement and remote avatar updates, final stop, and stale-sequence rejection. Real Supabase reconnection and workspace isolation still need development testing.

## Merge readiness

**Not yet ready for merge.**

Merge is blocked until authenticated development testing is completed for at least:

1. Two users in the same workspace
2. Movement synchronization both ways
3. Presence and reconnection cleanup
4. Multiple-tab session deduplication
5. Cross-workspace and removed-member isolation

The implementation passes the available static/build and browser sign-in smoke checks, and the Sprint 01 frontend files are ESLint-clean.
