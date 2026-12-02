# Room MVP (P1)

The independent room layer uses the existing `Dataroom`, `DataroomFolder`, `DataroomDocument`, and `Link` models. It does not consult plan limits or enterprise implementations. Existing core authentication, OTP verification, dataroom sessions, view recording, and presigned file delivery remain responsible for visitor identity and document access.

- Dashboard: `/rooms`; room editor: `/rooms/[roomId]`.
- Public room link: `/view/rooms/[linkId]`.
- API: `/api/rooms` with authenticated team-scoped management operations; `/api/rooms/shared/[linkId]` exposes contents only after the core room session passes.
- Room lifecycle is create and rename only. Per the user's ruling, room archival is deferred to P3. No state is inferred from link archival.
- Folders and document assignments share `orderIndex` within their parent. Reordering supplies the complete sibling set and runs atomically. Folder names cannot contain slashes; renaming updates descendant materialized paths.
- Folder deletion requires an empty folder (otherwise HTTP 409). Move/remove assignments and delete child folders first. Removing an assignment never deletes its underlying document.
- Link creation sets `DATAROOM_LINK`, `dataroomId`, and `teamId`, with a future expiry and optional email verification. Expiry can subsequently be changed or set in the past. Verification mode is selected when creating a link.
- Visitor verification calls the existing `/api/views-dataroom` flow. This layer creates no separate identity tokens or auth cookies. Its protected tree response reuses the core session verifier and checks current link expiry, link archival, frozen state, and email block rules. Unsupported legacy protection modes stay on their original access page.
- Members require active team access. Dataroom-scoped members are limited to explicitly assigned rooms and cannot enumerate or attach arbitrary team documents.

Thin App Router pages provide navigation and unbranded metadata. Each is marked `// data-room fork:`. Existing core files, P0 seams, `ee/`, schema, migrations, dependencies, and lockfiles remain unchanged.

## Validation in the prepared cloud environment

Start the local services and Next.js using the environment's existing setup instructions. Node must have `NODE_USE_ENV_PROXY=1` for outbound fetches. Then run from the checkout:

```bash
P1_RESULTS_DIR=/tmp/rooms-p1-results node --env-file=.env.local lib/rooms/tests/p1-smoke.cjs
```

The cloud runtime supplies Playwright and `/usr/bin/chromium`. The runner creates isolated local fixtures and cleans them afterward. It exercises the browser UI, tenant/room boundaries, ordering, deletion, core OTP access, PDF byte equality, and expiry. Because email delivery is intentionally out of scope until P2, login uses a local NextAuth adapter-token fixture and the visitor test reads the core-generated OTP from the local test database. Neither technique changes production authentication code or exposes OTPs in the UI.

Run `node node_modules/typescript/bin/tsc --noEmit` and compare diagnostic lines against the pre-change baseline; zero new diagnostics is the acceptance condition. The initial recorded baseline was 172; after `d155beda`, this checkout measured 170 before P1 and the same 170 afterward.
