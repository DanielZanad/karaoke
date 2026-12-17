CREATE TYPE "PartyStatus" AS ENUM ('OPEN', 'CLOSED');
CREATE TYPE "ParticipantRole" AS ENUM ('HOST', 'GUEST');
CREATE TYPE "ParticipantStatus" AS ENUM ('ACTIVE', 'DISCONNECTED', 'LEFT');

CREATE TABLE "User" (
  "id" UUID NOT NULL,
  "email" VARCHAR(320) NOT NULL,
  "displayName" VARCHAR(150) NOT NULL,
  "passwordHash" VARCHAR(255) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Party" (
  "id" UUID NOT NULL,
  "roomCode" VARCHAR(8) NOT NULL,
  "name" VARCHAR(150) NOT NULL,
  "status" "PartyStatus" NOT NULL DEFAULT 'OPEN',
  "hostUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "closedAt" TIMESTAMP(3),
  CONSTRAINT "Party_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Participant" (
  "id" UUID NOT NULL,
  "partyId" UUID NOT NULL,
  "userId" UUID,
  "role" "ParticipantRole" NOT NULL,
  "status" "ParticipantStatus" NOT NULL DEFAULT 'ACTIVE',
  "displayName" VARCHAR(150) NOT NULL,
  "reconnectTokenHash" VARCHAR(64),
  "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leftAt" TIMESTAMP(3),
  CONSTRAINT "Participant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "Party_roomCode_key" ON "Party"("roomCode");
CREATE INDEX "Party_hostUserId_status_idx" ON "Party"("hostUserId", "status");
CREATE INDEX "Party_status_createdAt_idx" ON "Party"("status", "createdAt");
CREATE UNIQUE INDEX "Participant_reconnectTokenHash_key" ON "Participant"("reconnectTokenHash");
CREATE UNIQUE INDEX "Participant_partyId_userId_key" ON "Participant"("partyId", "userId");
CREATE INDEX "Participant_partyId_status_idx" ON "Participant"("partyId", "status");

ALTER TABLE "Party" ADD CONSTRAINT "Party_hostUserId_fkey" FOREIGN KEY ("hostUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Participant" ADD CONSTRAINT "Participant_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "Party"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Participant" ADD CONSTRAINT "Participant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
