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

Thin App Router pages provide navigation and unbranded metadata. Each is marked `// data-room fork:`. P1 left existing core files, P0 seams, `ee/`, schema, migrations, dependencies, and lockfiles unchanged. The P2 core extensions are listed below.

## Validation in the prepared cloud environment

Start the local services and Next.js using the environment's existing setup instructions. Node must have `NODE_USE_ENV_PROXY=1` for outbound fetches. Then run from the checkout:

```bash
P1_RESULTS_DIR=/tmp/rooms-p1-results node --env-file=.env.local lib/rooms/tests/p1-smoke.cjs
```

The cloud runtime supplies Playwright and `/usr/bin/chromium`. The runner creates isolated local fixtures and cleans them afterward. It exercises the browser UI, tenant/room boundaries, ordering, deletion, core OTP access, PDF byte equality, and expiry. Because email delivery is intentionally out of scope until P2, login uses a local NextAuth adapter-token fixture and the visitor test reads the core-generated OTP from the local test database. Neither technique changes production authentication code or exposes OTPs in the UI.

Run `node node_modules/typescript/bin/tsc --noEmit` and compare diagnostic lines against the pre-change baseline; zero new diagnostics is the acceptance condition. The initial recorded baseline was 172; after `d155beda`, this checkout measured 170 before P1 and the same 170 afterward.

## P2 access control

The room editor includes invitation delivery, allowlists, viewer-group membership, permission defaults, and per-item view/download controls. P1 routes and models are extended without a schema change.

Management operations are under `/api/rooms/[roomId]/access`:

- `GET /`: groups, invitations, link allowlists, defaults, and whether the server has a mail binding.
- `POST /groups`: `{ name }`.
- `POST /groups/[groupId]/members`: `{ viewerId }`; requires a genuine SENT invitation for that viewer in this room.
- `DELETE /groups/[groupId]/members/[viewerId]`.
- `PUT /groups/[groupId]/permissions`: `{ permissions: [{ itemId, itemType, canView, canDownload }] }`. This replaces that group's explicit rows. Document item IDs are **DataroomDocument assignment IDs**, matching the core view handler; folder IDs are DataroomFolder IDs.
- `PATCH /defaults`: `defaultGroupPermissionStrategy` and `defaultGroupRootItemAccess`.
- `PATCH /links/[linkId]`: `{ enableAllowList, allowList }`, with free-form newline/comma-separated emails and `@domains`. The enable flag is virtual: core Link semantics use a nonempty list. Disabling clears entries; enabled-empty lists are rejected.
- `POST /invitations`: `{ linkId, email, groupId?, customMessage? }`.
- `DELETE /invitations/[invitationId]`: revoke that viewer's invitations for the link, remove all of their room-group memberships, and add their email to the link denylist.

Each invite/re-invite creates a new row, initially FAILED. Only a successful core Resend send with a nonempty provider message ID changes it to SENT. The message ID is returned to the caller and captured in acceptance evidence; it is not stored in an unrelated schema field. A delivery failure returns HTTP 502, retains FAILED, and appears in the editor. Successful re-invitation removes the exact revoked email from that link's denylist; failed re-invitation does not restore access. No ACCEPTED or REVOKED enum value is invented.

### Enforcement

The live policy is in `access.ts`; pure inheritance rules are in `permission-resolution.ts`. Room groups, link permission groups, allow/deny lists, or successful invitations activate the access-controlled flow for general room links. It always requires a verified identity. A room with none of those controls retains the P1 flow.

Group grants combine additively for a viewer. Missing rows inherit parent/root settings under INHERIT_FROM_PARENT; HIDDEN_BY_DEFAULT and ASK_EVERY_TIME require explicit grants. A hidden effective folder masks its descendants even when a child has a grant. Link PermissionGroup rows are an additional ceiling. Download requires both view and download permission; `canDownloadOriginal=false` selects primary bytes rather than the original file.

Tree reads, view recording, page-URL refresh, and both legacy single-document download routes recheck live access. Core session verification checks current revocation and membership, so a prior OTP/session does not preserve revoked rights. Legacy room entry URLs redirect to the independent filtered viewer. Legacy bulk archives are unavailable for access-controlled links in P2.

Preview delivery requires `canView`; the separate download action requires `canDownload` too. This does not claim DRM over bytes a viewer is permitted to see.

Marked core seams are limited to `middleware.ts`, `lib/auth/dataroom-auth.ts`, `lib/emails/send-email-otp-verification.ts`, `app/api/views-dataroom/route.ts`, `app/api/views/pages/route.ts`, and the two single-document routes in `pages/api/links/download/`. Protected P0 seams and `ee/` remain unchanged.

### Mail and acceptance

Configure `RESEND_API_KEY` securely and `ROOMS_EMAIL_FROM` as the approved sending address. The key must permit checking the domain, sending mail, and reading delivery records for real acceptance. Invitations and access-controlled room OTPs use the core mail helper, a Data Room template, and a provider-verified sending domain. No fallback to an unverified sender is used. The running server needs the new binding after configuration changes; it reports binding presence without revealing its value.

Offline validation runs with an app server that has no Resend binding; it checks visible FAILED deliveries and seeds local ACL fixtures without fabricating SENT rows or provider IDs:

```bash
node --test lib/rooms/tests/permissions.test.cjs
P2_TEST_MISSING_MAIL=1 node --env-file=.env.local lib/rooms/tests/p2-smoke.cjs
```

The real acceptance entry point runs the same complete room/ACL scenario with the explicitly authorized inboxes. It verifies the sender before any send, creates two real invitations, requires SENT plus genuine provider IDs and delivered/opened/clicked records, and tests the resulting memberships and revocation. Supply `P2_RECIPIENT_A`, `P2_RECIPIENT_B`, and `P2_EXPECTED_FROM` only for authorized test addresses:

```bash
NODE_USE_ENV_PROXY=1 P2_RESEND_ACCEPTANCE=1 node --env-file=.env.local lib/rooms/tests/p2-resend-acceptance.cjs
```

Both modes clean their isolated database/storage fixtures. Verification codes are read only from the local fixture's core token rows for automation. Real mail is not claimed by the offline run. P3 work, including archival, watermarking, NDA, and notifications, is excluded.
