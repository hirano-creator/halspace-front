-- AlterTable
ALTER TABLE "ClockEvent" ADD COLUMN     "delayedSentAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "NfcTagRead" (
    "id" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    "counter" INTEGER NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL,
    "delayed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NfcTagRead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PunchCard" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "PunchCard_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NfcTagRead_tagId_counter_key" ON "NfcTagRead"("tagId", "counter");

-- CreateIndex
CREATE INDEX "PunchCard_userId_idx" ON "PunchCard"("userId");

-- CreateIndex
CREATE INDEX "PunchCard_code_idx" ON "PunchCard"("code");

-- AddForeignKey
ALTER TABLE "NfcTagRead" ADD CONSTRAINT "NfcTagRead_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "NfcTag"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PunchCard" ADD CONSTRAINT "PunchCard_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

