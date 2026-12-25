// Harness for A6 + A8: the triage client's guards, and the PDF report.
//
// The triage checks run against a fake Acuity that can be made slow, broken,
// rate limited or nonsensical. The one rule being proved throughout:
// booking must survive all of it.
//
// node tests/triage.harness.js

const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.ACUITY_TIMEOUT_MS = '300';
process.env.ACUITY_MAX_ATTEMPTS = '3';

const {
  assessSymptoms,
  resetBreaker,
  breakerState,
  FAILURE_THRESHOLD,
} = require('../src/services/triageClient');
const { buildDailyReport, summarise } = require('../src/services/reportService');

let pass = 0;
let fail = 0;
function check(label, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `   got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`);
}

// A stand-in for Acuity that behaves however the test needs.
function fakeAcuity(behaviour) {
  let calls = 0;
  const impl = async () => {
    calls += 1;
    return behaviour(calls);
  };
  impl.calls = () => calls;
  return impl;
}

const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const GOOD = {
  priority: 'EMERGENCY',
  reasoning: 'Chest pain radiating to the left arm with sweating.',
  counterfactual: 'Would be lower without the radiating pain.',
};

async function triageChecks() {
  console.log('\n--- happy path ---');
  resetBreaker();
  let f = fakeAcuity(() => jsonRes(GOOD));
  let r = await assessSymptoms('crushing chest pain', { fetchImpl: f });
  check('priority comes from the AI', r.priority, 'EMERGENCY');
  check('reasoning is kept', r.aiReasoning, GOOD.reasoning);
  check('counterfactual is kept', r.aiCounterfactual, GOOD.counterfactual);
  check('no manual triage needed', r.needsManualTriage, false);
  check('only one call was made', f.calls(), 1);

  console.log('\n--- the AI is down ---');
  resetBreaker();
  f = fakeAcuity(() => {
    throw new Error('ECONNREFUSED');
  });
  r = await assessSymptoms('headache', { fetchImpl: f });
  check('booking still gets a priority', r.priority, 'NORMAL');
  check('token is flagged for a human', r.needsManualTriage, true);
  check('reason is recorded', /unreachable/.test(r.fallbackReason), true);
  check('it retried before giving up', f.calls(), 3);

  console.log('\n--- the AI is slow ---');
  resetBreaker();
  // A service that takes far longer than the timeout, and that honours the
  // abort signal the way a real fetch does.
  let slowCalls = 0;
  f = Object.assign(
    (url, init) =>
      new Promise((resolve, reject) => {
        slowCalls += 1;
        const t = setTimeout(() => resolve(jsonRes(GOOD)), 5000);
        init.signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        });
      }),
    { calls: () => slowCalls }
  );
  r = await assessSymptoms('headache', { fetchImpl: f });
  check('a slow AI does not hang the booking', r.needsManualTriage, true);
  check('timeout is the recorded reason', /timed out/.test(r.fallbackReason), true);

  console.log('\n--- rate limited, then fine ---');
  resetBreaker();
  f = fakeAcuity((n) => (n < 3 ? jsonRes({ error: 'rate limited' }, 429) : jsonRes(GOOD)));
  r = await assessSymptoms('chest pain', { fetchImpl: f });
  check('429 is retried, not given up on', r.priority, 'EMERGENCY');
  check('it took 3 attempts', f.calls(), 3);

  console.log('\n--- a bad request is not retried ---');
  resetBreaker();
  f = fakeAcuity(() => jsonRes({ error: 'bad input' }, 400));
  r = await assessSymptoms('x', { fetchImpl: f });
  check('400 falls back immediately', r.needsManualTriage, true);
  check('no pointless retries', f.calls(), 1);

  console.log('\n--- the AI returns nonsense ---');
  resetBreaker();
  f = fakeAcuity(() => jsonRes({ priority: 'SUPER_URGENT', reasoning: 'made up' }));
  r = await assessSymptoms('chest pain', { fetchImpl: f });
  check('an unknown tier is rejected', r.needsManualTriage, true);
  check('we do not store the bogus tier', r.aiPriority, null);
  check('priority stays safe', r.priority, 'NORMAL');

  console.log('\n--- circuit breaker ---');
  resetBreaker();
  f = fakeAcuity(() => {
    throw new Error('ECONNREFUSED');
  });
  for (let i = 0; i < FAILURE_THRESHOLD; i += 1) {
    await assessSymptoms('headache', { fetchImpl: f });
  }
  check('breaker opens after repeated failures', breakerState().open, true);
  const callsBefore = f.calls();
  r = await assessSymptoms('headache', { fetchImpl: f });
  check('while open, we stop calling the service', f.calls(), callsBefore);
  check('and still return a usable result', r.priority, 'NORMAL');
  check('reason says the circuit is open', /circuit open/.test(r.fallbackReason), true);

  console.log('\n--- empty symptoms ---');
  resetBreaker();
  f = fakeAcuity(() => jsonRes(GOOD));
  r = await assessSymptoms('   ', { fetchImpl: f });
  check('blank symptoms never reach the AI', f.calls(), 0);
  check('and are flagged for a human', r.needsManualTriage, true);
}

async function reportChecks() {
  console.log('\n--- PDF report (A8) ---');
  const day = new Date('2026-12-25T00:00:00.000Z');
  const tokens = [
    { status: 'COMPLETED', priority: 'NORMAL', bookedAt: new Date(day.getTime() + 36e5), calledAt: new Date(day.getTime() + 38e5), completedAt: new Date(day.getTime() + 39e5), needsManualTriage: false, Department: { name: 'Cardiology' } },
    { status: 'COMPLETED', priority: 'EMERGENCY', bookedAt: new Date(day.getTime() + 40e5), calledAt: new Date(day.getTime() + 41e5), completedAt: new Date(day.getTime() + 42e5), needsManualTriage: false, Department: { name: 'Cardiology' } },
    { status: 'WAITING', priority: 'NORMAL', bookedAt: new Date(day.getTime() + 43e5), calledAt: null, completedAt: null, needsManualTriage: true, Department: { name: 'Neurology' } },
  ];

  const s = summarise(tokens);
  check('counts every token', s.totalTokens, 3);
  check('counts completed', s.completed, 2);
  check('counts waiting', s.waiting, 1);
  check('counts emergencies', s.emergencies, 1);
  check('counts manual-triage flags', s.flaggedForManualTriage, 1);
  check('busiest department is first', s.byDepartment[0].name, 'Cardiology');
  check('average wait is computed', s.avgWaitMinutes > 0, true);

  const out = path.join(os.tmpdir(), `cura-report-${Date.now()}.pdf`);
  await buildDailyReport(tokens, '2026-12-25', fs.createWriteStream(out));

  const buf = fs.readFileSync(out);
  check('a real PDF file is produced', buf.subarray(0, 5).toString(), '%PDF-');
  check('it is not an empty shell', buf.length > 1200, true);
  check('it ends properly', buf.subarray(-6).toString().includes('EOF'), true);
  const asText = buf.toString('latin1');
  check('page count is 1', (asText.match(/\/Type\s*\/Page[^s]/g) || []).length, 1);
  console.log(`      wrote ${buf.length} bytes to ${out}`);

  const emptyOut = path.join(os.tmpdir(), `cura-report-empty-${Date.now()}.pdf`);
  await buildDailyReport([], '2026-12-26', fs.createWriteStream(emptyOut));
  check('a day with no tokens still renders', fs.readFileSync(emptyOut).subarray(0, 5).toString(), '%PDF-');

  fs.unlinkSync(out);
  fs.unlinkSync(emptyOut);
}

async function main() {
  await triageChecks();
  await reportChecks();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main();
