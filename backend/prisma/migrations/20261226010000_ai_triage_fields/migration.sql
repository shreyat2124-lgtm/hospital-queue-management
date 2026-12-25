-- AI triage results, written by the background job after the token is booked.
ALTER TABLE "Token" ADD COLUMN "aiPriority" "Priority";
ALTER TABLE "Token" ADD COLUMN "aiReasoning" TEXT;
ALTER TABLE "Token" ADD COLUMN "aiCounterfactual" TEXT;

-- Set when the AI was unreachable or returned an unusable tier. These tokens
-- need a human to look at them, so the dashboard can filter on it.
ALTER TABLE "Token" ADD COLUMN "needsManualTriage" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "Token_needsManualTriage_idx" ON "Token"("needsManualTriage");
