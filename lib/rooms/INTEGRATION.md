# Data Room integration contract — v1

**Status: implemented on the fork side.** The owner approved the P5 storage proposal; the reviewed six-table migration is included. Acceptance uses an explicitly labeled DDAT stand-in harness. This is not an end-to-end connection to the separate DDAT platform. Production Team mappings, service credentials and a real webhook destination require explicit operator provisioning; the acceptance fixtures are cleaned after testing.

## Scope and trust boundary

The base path is `/api/rooms/integration/v1`. Requests and responses use JSON and `Cache-Control: private, no-store`. All IDs are opaque strings; all timestamps are UTC RFC 3339. Unknown JSON properties are rejected. Maximum JSON request size is 128 KiB. The neutral product label is Data Room.

Supported partitions are `volantyx`, `neura` and `mintworks`, each bound to a different Team. The DDAT backend holds its bearer secret; it must not expose it to a browser. An operator provisions each mapping and service credential locally; an integration request cannot create or change a partition. A room's binding, Team, external reference and issuance ID are immutable. There is no move or adopt operation. Rooms created in the UI, even in the same Team, are absent from integration lists and return the same 404 as a nonexistent room. Team members retain their existing UI access to their own Team's rooms.

Every operation derives partition and Team solely from the verified bearer credential. Request bodies, URL parameters and pagination cursors cannot override them. Every referenced room, primary link, group, document assignment, invitation and source event must match that binding and Team. Inconsistent records fail closed. A service credential does not establish a UI session, visitor session or core API identity.

## Authentication and operations

Send `Authorization: Bearer <service-credential>` on every endpoint. Credentials have an integration-only prefix, random public credential ID and at least 256 bits of random secret. Only a purpose-separated SHA-256 digest of the high-entropy secret is stored; comparisons are constant-time. The public ID does not carry authority. Invalid, expired, revoked or disabled-partition credentials all return identical 401 responses. Service credentials are not accepted by the existing user/session or general API authentication paths.

Operators issue, rotate and revoke credentials using a local administrative command, not an endpoint available to the service credential. Rotation creates a new credential; explicit revocation of the old credential ends its access, including existing keep-alive requests on their next authentication check. Temporary overlap is allowed only until the operator revokes the old key. Plaintext credentials are returned once to that operator, never logged, committed, returned in room responses or sent in webhooks. Provisioning requires an existing Team; it creates no fake User or UI session. Invitation attribution identifies the actual integration credential rather than pretending a team member sent it.

## Issue a room

`POST /rooms`

```json
{
  "externalReference": "ddat-workspace-42",
  "issuanceId": "issuance-2026-12-03-001",
  "name": "Investor review",
  "createAdditionalRoom": false,
  "linkExpiresAt": "2027-01-02T15:00:00Z"
}
```

externalReference and issuanceId are case-sensitive, trimmed strings of 1–200 characters. name is 1–160 characters; omitted name means Data Room. linkExpiresAt is optional and must be future-dated on first issuance; omitted means 30 days after first issuance. createAdditionalRoom defaults to false. The original canonical input is hashed for conflict detection; generated timestamps are not part of that input.

Creation returns 201; an identical repeat returns 200 with the same binding, room and primary-link identifiers and `replayed:true`:

```json
{
  "bindingId": "binding_opaque",
  "partition": "volantyx",
  "externalReference": "ddat-workspace-42",
  "issuanceId": "issuance-2026-12-03-001",
  "room": {
    "id": "room_opaque",
    "name": "Investor review",
    "status": "active",
    "archivedAt": null
  },
  "link": {
    "id": "link_opaque",
    "url": "https://ROOM_HOST/view/rooms/link_opaque",
    "expiresAt": "2027-01-02T15:00:00Z",
    "emailVerificationRequired": true
  },
  "replayed": false
}
```

Uniqueness is `(derived partition, issuanceId)`, enforced durably in the database. Room, primary link, default restrictive group and binding are created atomically. Concurrent repeats cannot create duplicates. Reusing the issuance ID with different canonical input returns 409 `issuance_conflict`. Replaying an archived/expired issuance still returns the original room and its current availability, never creates a replacement or re-invites anyone. Issuance itself sends no investor invitations.

A different issuance ID with an existing externalReference returns 409 `additional_room_requires_opt_in` unless createAdditionalRoom is explicitly true. Opt-in permits exactly that additional issuance, subject to the same idempotency rules. Serializable checking prevents concurrent first issuances from bypassing the opt-in rule.

New rooms start empty, with email verification required and a default viewer group that grants no document access. The Team prepares documents and viewer-group permissions in the existing UI. New links start with access-notification email disabled; the existing protection UI can enable it independently of integration webhooks. Issuance does not create any investor access to hidden documents.

## List and inspect issued rooms

`GET /rooms?cursor=<opaque>&limit=50` returns `{rooms:[<issuance shape>],nextCursor:null|"opaque"}`. limit is 1–100. Lists contain only the caller's bindings, ordered by binding creation and ID. Cursors are partition-bound and authenticated; tampered or foreign cursors return 400 `invalid_cursor` without disclosing their contents. There is no query parameter for choosing a partition or Team.

`GET /rooms/:roomId` returns the same room/link/binding shape. Only the binding's primary link is exposed by this surface. A different partition's room, an unbound UI room, and a nonexistent room all return identical 404 responses, without a name, Team ID, link or distinguishing error details. Archive status comes directly from the existing room archivedAt field. An archived bound room remains inspectable, but cannot receive integration invitations.

## Invite investors

`POST /rooms/:roomId/invitations`

```json
{
  "recipients": [
    { "email": "investor-a@example.test", "groupId": "group_opaque" },
    { "email": "investor-b@example.test" }
  ]
}
```

There are 1–100 recipient entries. Email is trimmed and lowercased. Duplicate normalized addresses in a batch are processed once. An invalid envelope returns 400; an invalid individual email/group produces that recipient's error while other recipients continue. groupId, when supplied, must be an existing viewer group belonging to this exact bound room and Team. Omission uses the restrictive default group. The API selects existing P2 group permissions; it does not accept arbitrary document grants or create/organize documents and folders. A valid-looking foreign group ID and nonexistent group ID produce identical per-recipient `not_found` errors.

The response is 200 with per-recipient outcomes, never a transaction-wide success claim:

```json
{
  "results": [
    {
      "email": "investor-a@example.test",
      "status": "sent",
      "invitationId": "invite_opaque",
      "messageId": "provider_opaque"
    },
    {
      "email": "investor-b@example.test",
      "status": "failed",
      "code": "delivery_failed",
      "retryable": true
    }
  ]
}
```

Possible statuses are sent, already_invited, failed and reconciliation_required. sent requires a genuine provider message ID and the existing P2 SENT transition; delivery remains the provider's record. The existing verified Data Room sender and P2 mail/ACL machinery are reused. Successful recipients are committed independently; a bad recipient does not roll back another's send. No `invitation.delivered` webhook exists.

The durable invitation ledger is unique on `(binding, normalized email)`. A successful repeat returns already_invited without another send. Existing genuine P2 SENT invitations on the primary link are also recognized without re-sending. A retry cannot silently change an already invited recipient's group; conflicting scope returns that recipient's `invitation_conflict`. Revoked/deleted prior successful invitations are not automatically re-sent; re-invitation remains an explicit UI decision. UI sends are outside this API's idempotent operation.

A failed attempt reuses its original invitation ID and provider idempotency key. A worker lease prevents concurrent sends. An ambiguous provider result is never treated as failure permission to send under a new key. Retry only while the provider's documented idempotency guarantee is valid; once that window cannot be established, return reconciliation_required and require operator inspection. This protects the no-duplicate rule across a provider-success/database-write failure. Invitation retries are initiated by the caller; an ambiguous send is visible in the ledger, not hidden as SENT. The implementation conservatively stops automatic provider-key reuse 23 hours after its first send attempt; it does not renew that window on retry.

## Invitation roster and activity read-back

`GET /rooms/:roomId/invitations` returns the bound room's invitation roster with normalized email, invitation IDs, recorded send state, current presence/revocation of the invitation, first verified entry, and completed agreement responses. Integration-ledger history is retained when a P2 invitation is revoked. UI-created invitations on this bound room may appear as P2 records, without invented historical provider IDs. No roster from an unbound room is exposed.

`GET /rooms/:roomId/activity?from=<RFC3339>&to=<RFC3339>&groupId=<id>&groupMode=recorded|current&history=false|true`

This calls the same `roomAnalytics` function as the P4 owner surface, rather than reimplementing aggregation. Query semantics, source row selection, sourceRowCount, visitors, documents, sessions, current agreement state and coverage labels are the P4 shapes. Invalid/foreign group IDs have identical not_found responses. Date bounds use viewedAt with inclusive from/exclusive to; lastSeen also considers downloadedAt on selected rows. Archived Views are excluded. Archived rooms have empty current activity; explicit history=true returns retained history.

Per-investor roster state is joined by verified normalized email and existing P2 invitation/View/agreement records, not a second activity counter. A verified first entry requires a verified DATAROOM_VIEW; a document View alone does not imply a room entry. Agreement completion requires the completed response on the matching link/agreement and verified View. Recorded groupId and current explicit membership remain separate. Counts use exactly P4's recorded-download semantics and coverage start; no historical protected downloads or repeated legacy mark-in-place downloads are estimated. Question text, answers and FAQ source content are never returned; only optional question counts, explicitly scoped to the bound room, may be included.

## Signed activity webhooks

Only these event types are emitted:

| Type                | Stable logical deduplication key                    | Allowed data fields                                                                                                   |
| ------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| room.first_visit    | binding ID + normalized invitee email               | viewerId, email, viewId, linkId, viewedAt                                                                             |
| agreement.completed | binding ID + completed response ID                  | viewerId, email, agreementId, agreementResponseId, viewId, linkId, completedAt                                        |
| document.downloaded | binding ID + source View ID + recorded downloadedAt | viewerId, email, viewId, sessionViewId, linkId, documentId, downloadedAt, downloadType                                |
| question.asked      | binding ID + question ID                            | viewerId, email, questionId, conversationId, initialViewId, linkId, nullable dataroomDocumentId/pageNumber, createdAt |

Payload schema (all listed fields are required, unknown fields are forbidden; null marks an absent recorded identifier/context):

```ts
type Id = string; // nonempty opaque identifier
type Instant = string; // UTC RFC 3339
type Identity = { viewerId: Id | null; email: string; linkId: Id };
type Facts = {
  "room.first_visit": Identity & { viewId: Id; viewedAt: Instant };
  "agreement.completed": Identity & {
    agreementId: Id;
    agreementResponseId: Id;
    viewId: Id;
    completedAt: Instant;
  };
  "document.downloaded": Identity & {
    viewId: Id;
    sessionViewId: Id | null;
    documentId: Id;
    downloadedAt: Instant;
    downloadType: "SINGLE" | "BULK" | "FOLDER" | null;
  };
  "question.asked": Identity & {
    questionId: Id;
    conversationId: Id;
    initialViewId: Id;
    dataroomDocumentId: Id | null;
    pageNumber: number | null;
    createdAt: Instant;
  };
};
type Event<K extends keyof Facts> = {
  id: Id;
  idempotencyKey: Id;
  type: K;
  occurredAt: Instant;
  partition: "volantyx" | "neura" | "mintworks";
  bindingId: Id;
  roomId: Id;
  externalReference: string;
  issuanceId: string;
  data: Facts[K];
};
```

idempotencyKey equals id. A non-null pageNumber is a positive integer. A null downloadType preserves the legacy mark-in-place View's actual value; it does not invent SINGLE. Current P2 group-controlled rooms support the audited single-document paths, while bulk download remains refused. Legacy URL routes record an authorized download hand-off, not proof the browser retrieved every byte; protected-file events follow successful server-side stamping and audit persistence.

Events describe newly recorded facts for a bound room after issuance, never historical estimates. room.first_visit is once per invitee per issued room, across that room's matching links; it is not once per session. A legacy route that overwrites downloadedAt records a new successful-download event in the same transaction as that mutation; P4's aggregate still reflects the source-row semantics rather than a reconstructed click total. The delivery ledger is not an alternate analytics counter. All events revalidate room/link/Team/binding identity and include no document bytes/names, question/answer text, credentials, signatures-as-data or other partition's records.

Example envelope (illustrative identifiers, not acceptance evidence):

```json
{
  "id": "evt_opaque",
  "idempotencyKey": "evt_opaque",
  "type": "room.first_visit",
  "occurredAt": "2026-12-03T15:00:00.000Z",
  "partition": "volantyx",
  "bindingId": "binding_opaque",
  "roomId": "room_opaque",
  "externalReference": "ddat-workspace-42",
  "issuanceId": "issuance-2026-12-03-001",
  "data": {
    "viewerId": "viewer_opaque",
    "email": "investor-a@example.test",
    "viewId": "view_opaque",
    "linkId": "link_opaque",
    "viewedAt": "2026-12-03T15:00:00.000Z"
  }
}
```

The outbox event ID is stable for its unique logical key. All retries use that ID, idempotencyKey, event facts and byte-identical stored JSON body. At-least-once delivery is expected; receivers must deduplicate durably by id after signature verification. Event ordering across types is not guaranteed.

Headers:

```text
Data-Room-Event-Id: evt_opaque
Data-Room-Timestamp: <Unix seconds for this delivery attempt>
Data-Room-Key-Id: <webhook secret version>
Data-Room-Signature: v1=<lowercase HMAC-SHA256 hex>
Content-Type: application/json
```

The signing input is the UTF-8 timestamp header, a literal `.` byte, then the exact raw request body bytes. The key is the partition's webhook secret, distinct from the bearer credential. The timestamp and signature change for a retry; the stored event body and ID do not. The receiver rejects malformed/duplicate signing headers, timestamps outside a five-minute tolerance, unknown key versions, and unequal-length/invalid-hex signatures. It computes HMAC-SHA256, compares digests in constant time, validates the event schema/expected partition, then inserts the event ID in durable deduplication storage before acknowledging. Read the raw body before any parse/re-serialization. Secret rotation is operator-managed; a receiver can explicitly accept old/new versions during a coordinated overlap, then remove the old key.

Production endpoints must be operator-configured HTTPS URLs without userinfo or fragments. Requests never follow redirects. A local HTTP loopback receiver is allowed only by an explicit test-process option and is labeled a DDAT stand-in. DNS resolution and private/reserved destination checks protect production delivery from internal-network access; network allowlisting must also permit the configured destination. No real DDAT endpoint is contacted without that separate configuration.

The source mutation and durable outbox insert commit atomically. A durable worker with database leases claims due events; waitUntil may wake it but is not the queue. It sends with a ten-second timeout and a bounded response body. Any non-2xx, timeout, network failure or interrupted attempt is recorded and retried. Automatic attempts occur at elapsed times 0, 1, 5, 30 minutes, 2, 8 and 24 hours from first eligibility (seven attempts total); after exhaustion the event is failed and remains inspectable. A missing/disabled endpoint retains pending events without pretending delivery. Re-enabling resumes them. The worker must be scheduled or supervised in the deployment; its explicit local command is used by the harness. A process restart reclaims an expired lease, preserving the same event identity. No delivery guarantee is claimed while the worker is not running.

Each attempt records start/end, outcome, bounded HTTP status or sanitized error code, and attempt number. Endpoint secrets, raw response bodies and source content are never logged. Operators can inspect and explicitly replay failed events using local administrative commands, preserving the event ID. Replays append attempt records. A configuration/key change is coordinated before replay; the stored event facts remain unchanged.

## Local operator commands and deployment

Run from the checkout with the existing secure environment loaded:

```sh
node --env-file=.env.local lib/rooms/integration/cli.cjs provision volantyx EXISTING_TEAM_ID https://RECEIVER_HOST/events
node --env-file=.env.local lib/rooms/integration/cli.cjs credential volantyx 'DDAT backend'
node --env-file=.env.local lib/rooms/integration/cli.cjs revoke CREDENTIAL_ID
node --env-file=.env.local lib/rooms/integration/cli.cjs rotate-webhook volantyx https://RECEIVER_HOST/events
node --env-file=.env.local lib/rooms/integration/cli.cjs disable volantyx
node --env-file=.env.local lib/rooms/integration/cli.cjs enable volantyx
node --env-file=.env.local lib/rooms/integration/cli.cjs inspect volantyx
node --env-file=.env.local lib/rooms/integration/cli.cjs inspect-invitations volantyx
node --env-file=.env.local lib/rooms/integration/cli.cjs replay FAILED_EVENT_ID
node --env-file=.env.local lib/rooms/integration/cli.cjs worker --watch
```

Provision/credential/rotate-webhook display the newly issued secret once to the local operator; deliver it securely and do not redirect that output into ordinary logs. Keep the former credential active only for an explicitly coordinated overlap, then revoke it. The receiver must coordinate webhook key-version rotation. A failed-event replay preserves the event ID/body and appends new attempt numbers; it opens a new seven-attempt cycle. Delivered or currently leased events cannot be replayed through this command.

Production deployment must run the approved migration before the new application code. Snapshot and disposable forward/reverse migration validation precede application. For rollback, stop integration callers and the worker, preserve the new binding/idempotency history, restore the previous code/client, and apply the reviewed reverse migration/history procedure. Existing rooms and source activity remain; re-enabling without the preserved issuance history would undermine idempotency.

The worker uses validated address pinning with the original TLS name/Host, ten-second timeout, no redirects, and a 64 KiB response limit. Deployment egress must permit those HTTPS connections. There is no dependency on an external managed queue. `worker` drains currently due events once; `worker --watch` polls until stopped and needs supervision across restarts. The explicit `--allow-local-test-endpoint` option is reserved for the loopback acceptance harness, not production. No saved environment value is changed by these commands; partition/credential configuration is purpose-specific database state.

## Errors and non-goals

Error shape: `{"error":{"code":"not_found","message":"Resource not found."}}`. That exact 404 body/status is shared by a foreign partition record, an unbound UI room and a nonexistent record. Authentication runs before resource lookup. 401 uses `unauthorized` / `Invalid service credential.`; 400 uses `invalid_request`; 409 uses the specific conflict codes above; archived-room invitation mutation uses `room_unavailable` with 409 after an authorized binding lookup. 429 uses `rate_limited` and Retry-After. Unexpected failures use 503 `temporarily_unavailable` without database, credentials, endpoint, Team or foreign-ID details. Per-recipient failures use the same code vocabulary inside results.

No document upload, folder/document organization, permission editor, room move/adoption, cross-partition access, UI login, visitor impersonation, email-delivery webhook, page analytics, document content, private Q&A text, or DDAT-side code is included. Product naming/public launch is a separate owner decision. The report records E1–E8 validation and deployment limits. The worker must be supervised before enabling a production endpoint.
