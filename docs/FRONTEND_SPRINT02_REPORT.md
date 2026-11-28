# Sprint 02 virtual office experience

Sprint 02 was developed from Sprint 01 commit `b9577e88e1d38ababa7c4d4a5b6a7c0bd2931f96` on `feature/sprint02-office-experience`. It is ready for local review. Authenticated two-device testing and code review are pending.

## Office and controls

- Empty office configurations render a local six-area preset with reception, focus desks, team desks, a meeting room, a lounge, and a shared workspace. CSS draws the floor and original inline SVG draws furniture and characters.
- The preset separates walkable areas from furniture and wall collision rectangles. Existing configured rectangles retain their Sprint 01 collision semantics. Labelled obstacles expose an interaction area in the adjacent aisle.
- Characters have four directions, a stride animation, an idle pose, profile-based colors, name tags, and a ring for the local player. Feet and furniture bases determine draw order. Remote characters continue interpolating between samples.
- The camera zooms from 100% to 200% with mouse or touch drag when zoomed. **Center on me** recenters within the map bounds. Pointer placement uses the transformed world bounds to recover normalized coordinates.
- The header shows the workspace, connection, online count, and current area. The toolbar has navigation and a member-panel toggle. Zone entry highlights the area and reveals a details card. Press **E** or use **Area details** to expand it. The highlight and card clear on exit.
- Loading, missing office, access denial, connection interruption, empty membership, and retry states remain local UI. The area details have no meeting, voice, or persistence behavior.

## Files

| File | Purpose |
| --- | --- |
| `app/globals.css` | Floor, sprites, camera, responsive layout and reduced motion |
| `components/virtual-office/VirtualOffice.tsx` | Connects scene, navigation, zones, roster and existing access states |
| `components/virtual-office/OfficeFloor.tsx` | Memoized floor and depth-sorted furniture |
| `components/virtual-office/OfficeAvatar.tsx` | Memoized, directional character |
| `components/virtual-office/OfficeCamera.tsx` | Bounded zoom, pan, centering and transformed pointer input |
| `hooks/useAvatarMovement.ts` | Exposes the local position and notifies zone boundaries without per-frame React state |
| `lib/office/experience.ts` | Presentation preset, zones and camera bounds |
| `tests/office-experience.test.mts` | Preset doorway, wall and counter, persisted geometry, zone and camera tests |
| `docs/FRONTEND_SPRINT02_REPORT.md` | Implementation and QA record |

No project dependencies were added. Browser validation used a temporary Playwright installation outside the repository.

## QA and performance

- TypeScript, ESLint on modified TypeScript source, five movement/collision tests, three experience tests, the existing Realtime contract test, and `npm run build` passed.
- Local Chromium with mocked Supabase exercised both keyboard layouts, diagonals, rapid changes, blur, click-to-move, wall and furniture collision, zoom, drag, centering, inverse click coordinates, zone details, member-panel toggle and a 600 px viewport without horizontal overflow.
- Multiple browser sessions exercised Presence, remote avatar interpolation, stale-packet rejection, reconnect after a simulated socket close, and one remote avatar for two sessions under the same profile. The sender emitted seven movement samples in 900 ms and one final stop.
- During approximately 1.1 seconds of movement in foreground headless Chromium, the animation-frame callback averaged about 60 Hz with a 16.7 ms p95 interval. This measures callback cadence on the test machine. It does not measure paint throughput or establish a performance budget for larger rosters.
- The baseline full-repository lint errors in the legacy `/test-map` route are outside Sprint 02.

## Backend dependencies and remaining validation

The Sprint 01 office migration and private Realtime contracts remain the deployment dependencies. Sprint 02 uses the existing office reads, per-tab Presence and Broadcast. The channel implementation, schema, RLS, Auth settings, migrations, and shared event contract were not edited. Camera input and area details do not publish any packets.

Before merging, pair two authorized users on the development Supabase environment and verify movement in both directions, actual reconnect and roster cleanup, multi-tab deduplication, workspace switching and isolation. Check a physical tablet for touch panning and reduced-motion behavior. Configured offices only display the furniture and labelled interaction areas present in their layouts. The six-area preset applies to empty layouts.
