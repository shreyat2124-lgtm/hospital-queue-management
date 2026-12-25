// TRIAGE CLIENT (A6) — Cura calling the Acuity AI triage service over HTTP.
//
// The rule this file exists to enforce: booking a token must never depend on
// the AI being up. Acuity is a separate FastAPI service that calls Gemini, so
// it can be slow, rate limited (429) or simply down. If any of that happens we
// fall back to NORMAL priority and flag the token for a human to triage.
//
// Three guards, in order:
//   timeout         — give up on a slow call instead of holding the request
//   retry + backoff — transient failures (5xx, network, 429) get another try
//   circuit breaker — after repeated failures, stop calling for a while so we
//                     don't hammer a service that is already struggling

const ACUITY_URL = process.env.ACUITY_URL || 'http://localhost:8000';
const TIMEOUT_MS = Number(process.env.ACUITY_TIMEOUT_MS || 5000);
const MAX_ATTEMPTS = Number(process.env.ACUITY_MAX_ATTEMPTS || 3);

// Circuit breaker settings.
const FAILURE_THRESHOLD = 5; // consecutive failures before we open the circuit
const OPEN_MS = 30000; // how long to stay open before trying again

const VALID_TIERS = ['NORMAL', 'URGENT', 'EMERGENCY'];

const breaker = { failures: 0, openedAt: null };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backoffMs = (attempt) => Math.round(2 ** (attempt - 1) * 250 * (0.5 + Math.random()));

function circuitIsOpen() {
  if (breaker.openedAt === null) return false;
  if (Date.now() - breaker.openedAt >= OPEN_MS) {
    // Half-open: let one call through to see if the service recovered.
    breaker.openedAt = null;
    breaker.failures = 0;
    return false;
  }
  return true;
}

function recordSuccess() {
  breaker.failures = 0;
  breaker.openedAt = null;
}

function recordFailure() {
  breaker.failures += 1;
  if (breaker.failures >= FAILURE_THRESHOLD && breaker.openedAt === null) {
    breaker.openedAt = Date.now();
  }
}

// What we hand back when the AI could not be trusted or reached.
// NORMAL, never something more urgent: guessing EMERGENCY would be as unsafe
// as guessing nothing, and a human has to look at it either way.
function manualFallback(reason) {
  return {
    priority: 'NORMAL',
    aiPriority: null,
    aiReasoning: null,
    aiCounterfactual: null,
    needsManualTriage: true,
    fallbackReason: reason,
  };
}

function isRetryable(status) {
  // 429 = rate limited, 5xx = the service's problem. A 400 is our bad request
  // and will fail the same way every time, so there is no point retrying it.
  return status === 429 || (status >= 500 && status <= 599);
}

/**
 * Ask Acuity for a triage tier.
 * Always resolves — never throws — so the caller can book the token either way.
 */
async function assessSymptoms(symptoms, { fetchImpl = fetch } = {}) {
  if (!symptoms || !symptoms.trim()) {
    return manualFallback('no symptoms provided');
  }

  if (circuitIsOpen()) {
    return manualFallback('triage service circuit open');
  }

  let lastReason = 'unknown error';

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const res = await fetchImpl(`${ACUITY_URL}/assess`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symptoms }),
        signal: controller.signal,
      });

      if (!res.ok) {
        lastReason = `triage service returned ${res.status}`;
        if (isRetryable(res.status) && attempt < MAX_ATTEMPTS) {
          await sleep(backoffMs(attempt));
          continue;
        }
        recordFailure();
        return manualFallback(lastReason);
      }

      const data = await res.json();

      // Never trust the tier blindly. An LLM can return anything; if it is not
      // one of our three tiers the result is unusable.
      if (!VALID_TIERS.includes(data.priority)) {
        recordFailure();
        return manualFallback(`triage service returned an unknown tier: ${data.priority}`);
      }

      recordSuccess();
      return {
        priority: data.priority,
        aiPriority: data.priority,
        aiReasoning: data.reasoning ?? null,
        aiCounterfactual: data.counterfactual ?? null,
        needsManualTriage: false,
        fallbackReason: null,
      };
    } catch (error) {
      lastReason =
        error.name === 'AbortError'
          ? `triage service timed out after ${TIMEOUT_MS}ms`
          : `triage service unreachable: ${error.message}`;
      if (attempt < MAX_ATTEMPTS) {
        await sleep(backoffMs(attempt));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  recordFailure();
  return manualFallback(lastReason);
}

// Exposed for the health endpoint and for tests.
function breakerState() {
  return { failures: breaker.failures, open: breaker.openedAt !== null };
}

function resetBreaker() {
  breaker.failures = 0;
  breaker.openedAt = null;
}

module.exports = {
  assessSymptoms,
  breakerState,
  resetBreaker,
  manualFallback,
  VALID_TIERS,
  ACUITY_URL,
  TIMEOUT_MS,
  MAX_ATTEMPTS,
  FAILURE_THRESHOLD,
};
