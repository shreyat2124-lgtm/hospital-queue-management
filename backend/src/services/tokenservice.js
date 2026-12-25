// TOKEN SERVICE — the business logic for issuing a queue token.
//
// The hard part here is concurrency. Token numbers are "count today's tokens,
// add one", so two patients booking in the same moment can both read the same
// count and both claim the same number.
//
// Counting inside a transaction does NOT fix that on its own: PostgreSQL's
// default READ COMMITTED isolation lets both transactions read the same count
// before either writes. The real guard is the unique index on
// (doctorId, queueDate, tokenNumber), added in the
// 20261226000000_token_queue_constraints migration. The database refuses the
// second insert with P2002, and we retry with a fresh count.

const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

// How many times to re-read the count and try again after a collision.
const MAX_ATTEMPTS = 10;

// Wait a little before retrying, and randomise it. Without the random part
// every loser of a collision retries at the same moment and they collide
// again — a retry storm. Jitter spreads them out.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backoffMs = (attempt) => Math.round((2 ** (attempt - 1)) * 4 * (0.5 + Math.random()));

// Midnight today. Tokens are numbered per doctor per day, so the date alone
// is the key — the time of booking lives in bookedAt.
function startOfToday() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return today;
}

async function generateToken(patientId, doctorId, departmentId, symptoms, priority, client = prisma) {
  const queueDate = startOfToday();

  const doctor = await client.doctor.findUnique({ where: { id: doctorId } });
  if (!doctor) {
    const err = new Error(`No doctor with id ${doctorId}`);
    err.code = 'DOCTOR_NOT_FOUND';
    throw err;
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await client.$transaction(async (tx) => {
        // Next number for this doctor today.
        const issuedToday = await tx.token.count({ where: { doctorId, queueDate } });
        const tokenNumber = issuedToday + 1;

        // People still waiting ahead of this one, used for the estimate.
        const waitingAhead = await tx.token.count({
          where: { doctorId, queueDate, status: 'WAITING' },
        });
        const estimatedWaitMinutes = waitingAhead * doctor.avgConsultationMinutes;

        const token = await tx.token.create({
          data: {
            tokenNumber,
            patientId,
            doctorId,
            departmentId,
            symptoms,
            priority: priority || 'NORMAL',
            estimatedWaitMinutes,
            queueDate,
          },
        });

        return {
          id: token.id,
          tokenNumber: token.tokenNumber,
          estimatedWaitMinutes,
          position: waitingAhead + 1,
          status: token.status,
          attempts: attempt,
        };
      });
    } catch (error) {
      // P2002 = unique constraint hit. Someone took this number between our
      // count and our insert. Read the count again and try the next number.
      const lostTheRace = error.code === 'P2002';
      if (lostTheRace && attempt < MAX_ATTEMPTS) {
        await sleep(backoffMs(attempt));
        continue;
      }
      throw error;
    }
  }

  // Only reachable if every attempt collided, which means sustained heavy
  // concurrent booking on one doctor. Surface it rather than issuing a
  // duplicate number.
  const err = new Error('Could not allocate a token number, please retry');
  err.code = 'TOKEN_ALLOCATION_FAILED';
  throw err;
}

module.exports = { generateToken, startOfToday, MAX_ATTEMPTS };
