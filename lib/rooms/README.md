# Room MVP (P1)

The independent room layer uses the existing `Dataroom`, `DataroomFolder`, `DataroomDocument`, and `Link` models. It does not consult plan limits or enterprise implementations. Existing core authentication, OTP verification, dataroom sessions, view recording, and presigned file delivery remain responsible for visitor identity and document access.

- Dashboard: `/rooms`; room editor: `/rooms/[roomId]`.
- Public room link: `/view/rooms/[linkId]`.
- API: `/api/rooms` with authenticated team-scoped management operations; `/api/rooms/shared/[linkId]` exposes contents only after the core room session passes.
- Room lifecycle includes create, rename, and (P3) owner archive/restore. Archival is persisted as Dataroom.archivedAt, independently of all link and freeze fields.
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

Both modes clean their isolated database/storage fixtures. Verification codes are read only from the local fixture's core token rows for automation. Real mail is not claimed by the offline run. The P2 suites continue to test their original scope. P3 protections are documented below.


## P3 protections

Room management adds `/api/rooms/[roomId]/protections` (GET), `/protections/agreements` (POST: name, content, contentType TEXT/LINK), and `/protections/[linkId]` (PATCH: enableWatermark, watermarkConfig, enableAgreement, agreementId, enableNotification). Settings apply to the general room links created by this module. Existing unsupported legacy audiences are refused on the fork's stamped-file surface.

Watermark config follows the core JSON shape: text, isTiled, position, opacity, color, fontSize, rotation. It cannot be invisible (opacity >= .05). PDF/image delivery is stamped server-side through `/api/rooms/file/[linkId]/[versionId]?action=view|download`. It uses the existing core PDF stamping utility plus installed pdf-lib for a readable identity line on every page. Both patterns and identity lines are part of the served PDF page content, not DOM overlays. The verified email and current server serving timestamp are included regardless of configured text. Source storage URLs and unmodified page images are withheld. Raw-page refresh is refused for watermarked links. Images become PDFs; other formats are refused while watermarking is enabled. Failures return an explicit refusal without original bytes. This is not DRM against an authorized PDF editor or a screen capture.

The access order is current room/link availability, P2 allow/deny/group eligibility, core OTP verification, then a team-scoped LEGACY agreement acceptance, then filtered contents/file delivery. Verified identity may create a core View/session before acceptance; no tree or file URL is exposed by that step. `/api/rooms/shared/[linkId]` returns an agreement-only payload until accepted. POST `/api/rooms/shared/[linkId]/agreement` takes `{agreementId, signerName, accepted:true}`; signer email comes from the verified session, not the request. Completed responses carry signedAt/completedAt and a verified View relation. A completed acceptance is reused only for the same verified email, link, and agreement. New terms use a new Agreement ID. Old response history is retained if a new agreement is accepted during an existing session. All file routes recheck acceptance, and P2 revocation still denies access.

Notifications reuse the P2 sender and core recipient/preference resolver: eligible active team admins/managers with ALL receive room events; MINE_ONLY requires link/document ownership; ordinary members are restricted to ownership. Blocked memberships are excluded. New room links record the creating team member in Link.ownerId. The link flag and per-type NEVER both suppress mail. Delivery runs in waitUntil, catches/logs failures, and never awaits a provider in the visitor request. Redis enforces one attempt per link/viewer/type/document/recipient per 60 seconds, including failed attempts. Each genuine success logs `ROOM_NOTIFICATION` with its provider ID for delivery evidence. Existing core tracking mail is disabled in this room route so it cannot send duplicate/upstream-branded notifications.

Team ADMINs can PATCH `/api/rooms/[roomId]/archive` with `{archived:true|false}`. The default list excludes archived rooms; `?teamId=...&archived=true` and the UI checkbox show archived rooms. Archive checks apply to all room-link audiences, including legacy entry/custom-domain redirects and file/session paths. All visitor entry is refused with an unavailable response before new Views. Unarchive clears only archivedAt, retaining links, groups, invitations and permissions. Existing URLs/bytes already delivered cannot be recalled. Freeze and P4 features are excluded.

The sole schema change is `Dataroom.archivedAt DateTime?`, in `prisma/migrations/20261203140000_add_dataroom_archived_at/migration.sql`. Snapshot the database with pg_dump before deploy. Prisma has no down command for an already successful migration. For a controlled rollback, generate reverse SQL using `prisma migrate diff --from-schema-datamodel prisma/schema --to-schema-datamodel <baseline schema folder> --script`, review the single DROP COLUMN, and execute it with `prisma db execute` or restore the pre-migration snapshot. Reconcile migration history before further deployment; do not mark an already successful migration rolled back as if it had failed. The disposable migration test proves baseline deploy, forward apply, reverse SQL, and forward replay without changing the application database.

Validation (local Cloud fixtures, with explicit mail authorization and the saved verified sender):

```bash
P3_MIGRATION_RESULTS=/tmp/p3-migration node --env-file=.env.local lib/rooms/tests/p3-migration.cjs
NODE_USE_ENV_PROXY=1 P3_REAL_MAIL=1 P3_RECIPIENT_A=<authorized owner/viewer> P3_RECIPIENT_B=<authorized second viewer> node --env-file=.env.local lib/rooms/tests/p3-smoke.cjs
```

The P3 runner needs the app log path in P3_SERVER_LOG (default `/workspace/papermark-cloud/logs/p3-next.log`) to collect notification IDs, and Poppler's pdftotext/pdftoppm for independent exported-PDF inspection. It uses isolated database/storage fixtures, core verification tokens read from the local fixture DB for automation, and actual Resend invitation/notification sends. It cleans fixtures and preserves provider records and PDF screenshots in P3_RESULTS_DIR. Run the unchanged P0, P1 and offline P2 suites against a mail-disabled app process; the unchanged real P2 suite runs against the normal configured process. This changes no saved environment binding.
