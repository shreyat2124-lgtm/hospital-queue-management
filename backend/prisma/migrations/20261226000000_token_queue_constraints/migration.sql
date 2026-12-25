-- One token number per doctor per day.
-- Without this, two bookings that read the same count both insert the same
-- tokenNumber. With it, the second insert fails with P2002 and the service
-- retries against a fresh count.
CREATE UNIQUE INDEX "Token_doctorId_queueDate_tokenNumber_key"
  ON "Token"("doctorId", "queueDate", "tokenNumber");

-- Supports the queue-status and call-next queries, which filter on
-- doctorId + queueDate + status before ordering by priority and bookedAt.
CREATE INDEX "Token_doctorId_queueDate_status_idx"
  ON "Token"("doctorId", "queueDate", "status");
