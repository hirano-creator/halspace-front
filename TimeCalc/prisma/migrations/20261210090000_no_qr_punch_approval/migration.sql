-- QRが読めないときの打刻（承認待ち）
ALTER TABLE "ClockEvent" ADD COLUMN "approval" TEXT;

CREATE INDEX "ClockEvent_approval_idx" ON "ClockEvent"("approval");
