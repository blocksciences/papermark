-- CreateTable
CREATE TABLE "RoomIntegrationPartition" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "webhookUrl" TEXT,
    "webhookSecretCiphertext" TEXT,
    "webhookKeyVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoomIntegrationPartition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoomIntegrationCredential" (
    "id" TEXT NOT NULL,
    "partitionId" TEXT NOT NULL,
    "secretHash" BYTEA NOT NULL,
    "label" TEXT NOT NULL,
    "prefixHint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "RoomIntegrationCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoomIntegrationBinding" (
    "id" TEXT NOT NULL,
    "partitionId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "primaryLinkId" TEXT NOT NULL,
    "defaultGroupId" TEXT,
    "externalReference" TEXT NOT NULL,
    "issuanceId" TEXT NOT NULL,
    "canonicalRequestHash" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoomIntegrationBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoomIntegrationInvite" (
    "id" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "groupId" TEXT,
    "scopeHash" BYTEA NOT NULL,
    "invitationId" TEXT,
    "providerIdempotencyKey" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "adoptedExisting" BOOLEAN NOT NULL DEFAULT false,
    "frozenSendInput" JSONB NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "idempotencyValidUntil" TIMESTAMP(3),
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoomIntegrationInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoomIntegrationEvent" (
    "id" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload" TEXT NOT NULL,
    "payloadHash" BYTEA NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "firstEligibleAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,

    CONSTRAINT "RoomIntegrationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoomIntegrationDeliveryAttempt" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "outcome" TEXT NOT NULL DEFAULT 'STARTED',
    "httpStatus" INTEGER,
    "errorCode" TEXT,
    "webhookKeyVersion" INTEGER NOT NULL,
    "endpointOrigin" TEXT NOT NULL,
    "durationMs" INTEGER,

    CONSTRAINT "RoomIntegrationDeliveryAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationPartition_teamId_key" ON "RoomIntegrationPartition"("teamId");

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationPartition_id_teamId_key" ON "RoomIntegrationPartition"("id", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationCredential_secretHash_key" ON "RoomIntegrationCredential"("secretHash");

-- CreateIndex
CREATE INDEX "RoomIntegrationCredential_partitionId_revokedAt_idx" ON "RoomIntegrationCredential"("partitionId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationBinding_roomId_key" ON "RoomIntegrationBinding"("roomId");

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationBinding_primaryLinkId_key" ON "RoomIntegrationBinding"("primaryLinkId");

-- CreateIndex
CREATE INDEX "RoomIntegrationBinding_partitionId_externalReference_idx" ON "RoomIntegrationBinding"("partitionId", "externalReference");

-- CreateIndex
CREATE INDEX "RoomIntegrationBinding_partitionId_createdAt_id_idx" ON "RoomIntegrationBinding"("partitionId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationBinding_partitionId_issuanceId_key" ON "RoomIntegrationBinding"("partitionId", "issuanceId");

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationInvite_invitationId_key" ON "RoomIntegrationInvite"("invitationId");

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationInvite_providerIdempotencyKey_key" ON "RoomIntegrationInvite"("providerIdempotencyKey");

-- CreateIndex
CREATE INDEX "RoomIntegrationInvite_state_nextAttemptAt_leaseUntil_idx" ON "RoomIntegrationInvite"("state", "nextAttemptAt", "leaseUntil");

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationInvite_bindingId_normalizedEmail_key" ON "RoomIntegrationInvite"("bindingId", "normalizedEmail");

-- CreateIndex
CREATE INDEX "RoomIntegrationEvent_state_nextAttemptAt_leaseUntil_idx" ON "RoomIntegrationEvent"("state", "nextAttemptAt", "leaseUntil");

-- CreateIndex
CREATE INDEX "RoomIntegrationEvent_bindingId_createdAt_id_idx" ON "RoomIntegrationEvent"("bindingId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationEvent_bindingId_eventType_sourceKey_key" ON "RoomIntegrationEvent"("bindingId", "eventType", "sourceKey");

-- CreateIndex
CREATE INDEX "RoomIntegrationDeliveryAttempt_eventId_startedAt_idx" ON "RoomIntegrationDeliveryAttempt"("eventId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RoomIntegrationDeliveryAttempt_eventId_attemptNumber_key" ON "RoomIntegrationDeliveryAttempt"("eventId", "attemptNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Dataroom_id_teamId_key" ON "Dataroom"("id", "teamId");

-- AddForeignKey
ALTER TABLE "RoomIntegrationPartition" ADD CONSTRAINT "RoomIntegrationPartition_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RoomIntegrationCredential" ADD CONSTRAINT "RoomIntegrationCredential_partitionId_fkey" FOREIGN KEY ("partitionId") REFERENCES "RoomIntegrationPartition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RoomIntegrationBinding" ADD CONSTRAINT "RoomIntegrationBinding_partitionId_teamId_fkey" FOREIGN KEY ("partitionId", "teamId") REFERENCES "RoomIntegrationPartition"("id", "teamId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RoomIntegrationBinding" ADD CONSTRAINT "RoomIntegrationBinding_roomId_teamId_fkey" FOREIGN KEY ("roomId", "teamId") REFERENCES "Dataroom"("id", "teamId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RoomIntegrationBinding" ADD CONSTRAINT "RoomIntegrationBinding_primaryLinkId_fkey" FOREIGN KEY ("primaryLinkId") REFERENCES "Link"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RoomIntegrationBinding" ADD CONSTRAINT "RoomIntegrationBinding_defaultGroupId_fkey" FOREIGN KEY ("defaultGroupId") REFERENCES "ViewerGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomIntegrationInvite" ADD CONSTRAINT "RoomIntegrationInvite_bindingId_fkey" FOREIGN KEY ("bindingId") REFERENCES "RoomIntegrationBinding"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomIntegrationInvite" ADD CONSTRAINT "RoomIntegrationInvite_credentialId_fkey" FOREIGN KEY ("credentialId") REFERENCES "RoomIntegrationCredential"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomIntegrationInvite" ADD CONSTRAINT "RoomIntegrationInvite_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ViewerGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomIntegrationInvite" ADD CONSTRAINT "RoomIntegrationInvite_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "ViewerInvitation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomIntegrationEvent" ADD CONSTRAINT "RoomIntegrationEvent_bindingId_fkey" FOREIGN KEY ("bindingId") REFERENCES "RoomIntegrationBinding"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomIntegrationDeliveryAttempt" ADD CONSTRAINT "RoomIntegrationDeliveryAttempt_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "RoomIntegrationEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Approved P5 domain checks; no existing scalar columns change.
ALTER TABLE "RoomIntegrationPartition" ADD CHECK (id IN ('volantyx','neura','mintworks')), ADD CHECK ("webhookKeyVersion" > 0), ADD CHECK (("webhookUrl" IS NULL) = ("webhookSecretCiphertext" IS NULL));
ALTER TABLE "RoomIntegrationCredential" ADD CHECK (octet_length("secretHash")=32);
ALTER TABLE "RoomIntegrationBinding" ADD CHECK (octet_length("canonicalRequestHash")=32);
ALTER TABLE "RoomIntegrationInvite" ADD CHECK ("normalizedEmail"=lower(btrim("normalizedEmail"))), ADD CHECK (octet_length("scopeHash")=32), ADD CHECK (state IN ('PENDING','SENDING','SENT','FAILED','AMBIGUOUS')), ADD CHECK ("attemptCount">=0), ADD CHECK (("leaseToken" IS NULL)=("leaseUntil" IS NULL)), ADD CHECK (state <> 'SENT' OR "providerMessageId" IS NOT NULL OR "adoptedExisting");
ALTER TABLE "RoomIntegrationEvent" ADD CHECK ("eventType" IN ('room.first_visit','agreement.completed','document.downloaded','question.asked')), ADD CHECK (state IN ('PENDING','PROCESSING','DELIVERED','FAILED')), ADD CHECK ("attemptCount">=0), ADD CHECK (octet_length("payloadHash")=32), ADD CHECK (("leaseToken" IS NULL)=("leaseUntil" IS NULL));
ALTER TABLE "RoomIntegrationDeliveryAttempt" ADD CHECK ("attemptNumber">0), ADD CHECK (outcome IN ('STARTED','DELIVERED','RETRYABLE','EXHAUSTED','INTERRUPTED')), ADD CHECK ("httpStatus" BETWEEN 100 AND 599), ADD CHECK ("durationMs">=0);

-- Immutable ownership and frozen event facts, on new integration tables only.
CREATE FUNCTION room_integration_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='RoomIntegrationPartition' THEN
  IF (NEW.id IS DISTINCT FROM OLD.id OR NEW."teamId" IS DISTINCT FROM OLD."teamId") THEN RAISE EXCEPTION 'Integration partition identity is immutable' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='RoomIntegrationCredential' THEN
  IF (NEW.id IS DISTINCT FROM OLD.id OR NEW."partitionId" IS DISTINCT FROM OLD."partitionId" OR NEW."secretHash" IS DISTINCT FROM OLD."secretHash") THEN RAISE EXCEPTION 'Integration credential identity is immutable' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='RoomIntegrationBinding' THEN
  IF (NEW.id IS DISTINCT FROM OLD.id OR NEW."partitionId" IS DISTINCT FROM OLD."partitionId" OR NEW."teamId" IS DISTINCT FROM OLD."teamId" OR NEW."roomId" IS DISTINCT FROM OLD."roomId" OR NEW."issuanceId" IS DISTINCT FROM OLD."issuanceId" OR NEW."externalReference" IS DISTINCT FROM OLD."externalReference" OR NEW."canonicalRequestHash" IS DISTINCT FROM OLD."canonicalRequestHash" OR NEW."primaryLinkId" IS DISTINCT FROM OLD."primaryLinkId") THEN RAISE EXCEPTION 'Integration binding identity is immutable' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='RoomIntegrationEvent' THEN
  IF (NEW.id IS DISTINCT FROM OLD.id OR NEW."bindingId" IS DISTINCT FROM OLD."bindingId" OR NEW."eventType" IS DISTINCT FROM OLD."eventType" OR NEW."sourceKey" IS DISTINCT FROM OLD."sourceKey" OR NEW."occurredAt" IS DISTINCT FROM OLD."occurredAt" OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW."payloadHash" IS DISTINCT FROM OLD."payloadHash") THEN RAISE EXCEPTION 'Integration event facts are immutable' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='RoomIntegrationInvite' THEN
  IF (NEW.id IS DISTINCT FROM OLD.id OR NEW."bindingId" IS DISTINCT FROM OLD."bindingId" OR NEW."normalizedEmail" IS DISTINCT FROM OLD."normalizedEmail" OR NEW."credentialId" IS DISTINCT FROM OLD."credentialId" OR NEW."scopeHash" IS DISTINCT FROM OLD."scopeHash" OR NEW."providerIdempotencyKey" IS DISTINCT FROM OLD."providerIdempotencyKey" OR NEW."frozenSendInput" IS DISTINCT FROM OLD."frozenSendInput") THEN RAISE EXCEPTION 'Integration invitation operation is immutable' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER room_integration_identity BEFORE UPDATE ON "RoomIntegrationPartition" FOR EACH ROW EXECUTE FUNCTION room_integration_guard();
CREATE TRIGGER room_integration_identity BEFORE UPDATE ON "RoomIntegrationCredential" FOR EACH ROW EXECUTE FUNCTION room_integration_guard();
CREATE TRIGGER room_integration_identity BEFORE UPDATE ON "RoomIntegrationBinding" FOR EACH ROW EXECUTE FUNCTION room_integration_guard();
CREATE TRIGGER room_integration_identity BEFORE UPDATE ON "RoomIntegrationEvent" FOR EACH ROW EXECUTE FUNCTION room_integration_guard();
CREATE TRIGGER room_integration_identity BEFORE UPDATE ON "RoomIntegrationInvite" FOR EACH ROW EXECUTE FUNCTION room_integration_guard();
