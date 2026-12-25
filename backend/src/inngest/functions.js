// BACKGROUND JOBS (A9) — work that must not sit on the request path.
//
// Before this, booking a token called the AI triage service inline, so the
// patient waited for a Gemini round trip (seconds) before seeing their token.
// Now booking returns immediately and the triage happens in a job. When the
// job finishes it updates the token and pushes a Socket.io event, so the
// dashboards fill in the AI result a moment later.
//
// Inngest gives each step its own retries, so a failed triage call is retried
// without re-running the steps that already succeeded.

const { PrismaClient } = require('@prisma/client');
const { inngest } = require('./client');
const { assessSymptoms } = require('../services/triageClient');

const prisma = new PrismaClient();

// ---------------------------------------------------------------------------
// Job 1: triage a freshly booked token.
// Triggered by `token/booked`, which POST /api/tokens/book sends.
// ---------------------------------------------------------------------------
const triageToken = inngest.createFunction(
  { id: 'triage-token', retries: 3 },
  { event: 'token/booked' },
  async ({ event, step }) => {
    const { tokenId, symptoms } = event.data;

    // Step 1: ask the AI. Its own guards (timeout, retry, breaker) run inside.
    const assessment = await step.run('assess-symptoms', () => assessSymptoms(symptoms));

    // Step 2: write the result onto the token.
    const updated = await step.run('save-assessment', () =>
      prisma.token.update({
        where: { id: tokenId },
        data: {
          priority: assessment.priority,
          aiPriority: assessment.aiPriority,
          aiReasoning: assessment.aiReasoning,
          aiCounterfactual: assessment.aiCounterfactual,
          needsManualTriage: assessment.needsManualTriage,
        },
      })
    );

    // Step 3: tell the dashboards. Non-critical, so a failure here does not
    // undo the triage.
    await step.run('notify-clients', async () => {
      const io = global.__curaIo;
      if (io) {
        io.emit('queue-update', {
          doctorId: updated.doctorId,
          event: 'triage-complete',
          tokenNumber: updated.tokenNumber,
          priority: updated.priority,
          needsManualTriage: updated.needsManualTriage,
        });
      }
      return { notified: Boolean(io) };
    });

    return {
      tokenId,
      priority: assessment.priority,
      needsManualTriage: assessment.needsManualTriage,
    };
  }
);

// ---------------------------------------------------------------------------
// Job 2: the nightly report. Runs on a schedule, no request involved.
// 23:00 IST = 17:30 UTC.
// ---------------------------------------------------------------------------
const nightlyReport = inngest.createFunction(
  { id: 'nightly-queue-report', retries: 2 },
  { cron: '30 17 * * *' },
  async ({ step }) => {
    const summary = await step.run('summarise-today', async () => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const tokens = await prisma.token.findMany({ where: { queueDate: today } });
      const completed = tokens.filter((t) => t.status === 'COMPLETED');

      return {
        date: today.toISOString().slice(0, 10),
        totalTokens: tokens.length,
        completed: completed.length,
        stillWaiting: tokens.filter((t) => t.status === 'WAITING').length,
        emergencies: tokens.filter((t) => t.priority === 'EMERGENCY').length,
        flaggedForManualTriage: tokens.filter((t) => t.needsManualTriage).length,
      };
    });

    await step.run('log-summary', async () => {
      console.log('[nightly-report]', JSON.stringify(summary));
      return summary;
    });

    return summary;
  }
);

module.exports = { triageToken, nightlyReport, functions: [triageToken, nightlyReport] };
