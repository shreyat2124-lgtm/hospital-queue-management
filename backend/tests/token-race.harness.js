// Harness for A2: proves the duplicate-token-number race is fixed.
//
// It runs the real generateToken() against an in-memory stand-in for Prisma
// that enforces the same unique index the migration adds, and that yields to
// the event loop between read and write so concurrent bookings actually
// interleave. Then it runs the OLD algorithm against the same store with the
// constraint lifted, to show the bug was real.
//
// No database needed: node tests/token-race.harness.js

const Module = require('module');
const path = require('path');

const BACKEND = path.join(__dirname, '..');
const CONCURRENT_BOOKINGS = 20;

// ---- in-memory Prisma -----------------------------------------------------
function makeStore({ enforceUnique }) {
  const tokens = [];
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const sameDay = (a, b) => new Date(a).getTime() === new Date(b).getTime();

  const api = {
    doctor: {
      findUnique: async () => ({ id: 1, avgConsultationMinutes: 15 }),
    },
    token: {
      count: async ({ where }) => {
        // The yield is the point: it lets another booking read the same count.
        await tick();
        return tokens.filter(
          (t) =>
            t.doctorId === where.doctorId &&
            sameDay(t.queueDate, where.queueDate) &&
            (where.status ? t.status === where.status : true)
        ).length;
      },
      create: async ({ data }) => {
        await tick();
        if (enforceUnique) {
          const clash = tokens.some(
            (t) =>
              t.doctorId === data.doctorId &&
              sameDay(t.queueDate, data.queueDate) &&
              t.tokenNumber === data.tokenNumber
          );
          if (clash) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
        const row = { id: tokens.length + 1, status: 'WAITING', ...data };
        tokens.push(row);
        return row;
      },
    },
    // No real isolation here; the unique index is what does the work.
    $transaction: async (fn) => fn(api),
  };

  return { api, tokens };
}

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@prisma/client') return { PrismaClient: class {} };
  return origLoad.call(this, request, ...rest);
};

const { generateToken } = require(path.join(BACKEND, 'src/services/tokenservice'));

// The algorithm as it was before this assignment: count, add one, insert.
async function oldGenerateToken(client, doctorId) {
  const queueDate = new Date();
  queueDate.setHours(0, 0, 0, 0);
  const issued = await client.token.count({ where: { doctorId, queueDate } });
  return client.token.create({
    data: {
      tokenNumber: issued + 1,
      patientId: 1,
      doctorId,
      departmentId: 1,
      symptoms: 'fever',
      priority: 'NORMAL',
      estimatedWaitMinutes: 0,
      queueDate,
    },
  });
}

// ---- checks ---------------------------------------------------------------
let pass = 0;
let fail = 0;
function check(label, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `   got ${got}, expected ${want}`}`);
}

const duplicatesIn = (numbers) => numbers.length - new Set(numbers).size;

async function main() {
  console.log(`\n--- BEFORE: old algorithm, no unique index (${CONCURRENT_BOOKINGS} at once) ---`);
  const before = makeStore({ enforceUnique: false });
  await Promise.all(
    Array.from({ length: CONCURRENT_BOOKINGS }, () => oldGenerateToken(before.api, 1))
  );
  const oldNumbers = before.tokens.map((t) => t.tokenNumber);
  const oldDupes = duplicatesIn(oldNumbers);
  console.log(`      token numbers issued: ${oldNumbers.sort((a, b) => a - b).join(', ')}`);
  check('old algorithm DOES produce duplicates', oldDupes > 0, true);

  console.log(`\n--- AFTER: transaction + unique index + retry (${CONCURRENT_BOOKINGS} at once) ---`);
  const after = makeStore({ enforceUnique: true });
  const results = await Promise.all(
    Array.from({ length: CONCURRENT_BOOKINGS }, () => generateToken(1, 1, 1, 'fever', 'NORMAL', after.api))
  );
  const newNumbers = results.map((r) => r.tokenNumber).sort((a, b) => a - b);
  console.log(`      token numbers issued: ${newNumbers.join(', ')}`);

  check('every booking got a token', results.length, CONCURRENT_BOOKINGS);
  check('no duplicate token numbers', duplicatesIn(newNumbers), 0);
  check('numbers are 1..N with no gaps', newNumbers.join(','), Array.from({ length: CONCURRENT_BOOKINGS }, (_, i) => i + 1).join(','));
  check('rows actually written', after.tokens.length, CONCURRENT_BOOKINGS);

  const retried = results.filter((r) => r.attempts > 1).length;
  console.log(`      ${retried} of ${CONCURRENT_BOOKINGS} bookings hit a collision and retried`);
  check('at least one collision was caught and retried', retried > 0, true);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main();
