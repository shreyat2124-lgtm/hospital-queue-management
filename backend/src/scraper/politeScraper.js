// POLITE SCRAPER (A5)
//
// Cura's triage service decides urgency from clinical guideline text. Those
// guidelines live on public health pages, so this fetches them — politely.
//
// "Polite" is the whole point of the assignment. A rude scraper hammers a
// server, ignores its rules and re-downloads the same page every run. This one:
//
//   1. reads /robots.txt and obeys Disallow for our user-agent
//   2. waits a fixed delay between requests to the same host
//   3. fetches one page at a time, never in parallel
//   4. identifies itself in User-Agent, with a contact address
//   5. caches to disk, so a second run makes zero network requests
//   6. retries transient failures with exponential backoff
//   7. honours Retry-After when a server returns 429 or 503

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const DEFAULTS = {
  userAgent:
    'CuraGuidelineBot/1.0 (educational project; contact: shreya@example.com)',
  delayMs: 1500, // between requests to the same host
  maxRetries: 3,
  timeoutMs: 10000,
  cacheDir: path.join(__dirname, '.cache'),
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backoffMs = (attempt) => Math.round(2 ** (attempt - 1) * 500 * (0.5 + Math.random()));
const cacheKey = (url) => crypto.createHash('sha256').update(url).digest('hex').slice(0, 32);

// Minimal robots.txt parser: enough for Disallow rules under our agent or `*`.
// Longest matching Disallow path wins, and an empty Disallow means "allow all".
function parseRobots(text, userAgent) {
  const lines = text.split('\n').map((l) => l.replace(/#.*$/, '').trim());
  const groups = [];
  let current = null;

  for (const line of lines) {
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (field === 'user-agent') {
      if (!current || current.rules.length) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if (current && field === 'disallow') {
      current.rules.push({ type: 'disallow', path: value });
    } else if (current && field === 'allow') {
      current.rules.push({ type: 'allow', path: value });
    } else if (current && field === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n)) current.crawlDelay = n * 1000;
    }
  }

  const agentToken = userAgent.split('/')[0].toLowerCase();
  const specific = groups.find((g) => g.agents.some((a) => agentToken.includes(a) && a !== '*'));
  const wildcard = groups.find((g) => g.agents.includes('*'));
  return specific || wildcard || { rules: [], crawlDelay: null };
}

function isAllowed(group, pathname) {
  let verdict = true;
  let longest = -1;
  for (const rule of group.rules) {
    if (!rule.path) continue; // empty Disallow = allow everything
    if (pathname.startsWith(rule.path) && rule.path.length > longest) {
      longest = rule.path.length;
      verdict = rule.type === 'allow';
    }
  }
  return verdict;
}

class PoliteScraper {
  constructor(options = {}) {
    this.options = { ...DEFAULTS, ...options };
    this.fetchImpl = options.fetchImpl || fetch;
    this.robotsByHost = new Map();
    this.lastRequestAt = new Map();
    this.stats = { fetched: 0, fromCache: 0, blockedByRobots: 0, failed: 0, retries: 0 };
  }

  async #waitForTurn(host, extraDelay) {
    const last = this.lastRequestAt.get(host);
    const delay = Math.max(this.options.delayMs, extraDelay || 0);
    if (last) {
      const since = Date.now() - last;
      if (since < delay) await sleep(delay - since);
    }
    this.lastRequestAt.set(host, Date.now());
  }

  async #request(url, { skipDelay = false } = {}) {
    const { host } = new URL(url);
    if (!skipDelay) await this.#waitForTurn(host, this.robotsByHost.get(host)?.crawlDelay);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
    try {
      return await this.fetchImpl(url, {
        headers: { 'User-Agent': this.options.userAgent, Accept: 'text/html,text/plain,*/*' },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  // Fetch and cache robots.txt once per host. A host with no robots.txt
  // (404) is treated as "no rules", which is what the standard says.
  async #robotsFor(url) {
    const { origin, host } = new URL(url);
    if (this.robotsByHost.has(host)) return this.robotsByHost.get(host);

    let group = { rules: [], crawlDelay: null };
    try {
      const res = await this.#request(`${origin}/robots.txt`, { skipDelay: true });
      if (res.ok) group = parseRobots(await res.text(), this.options.userAgent);
    } catch {
      // Unreachable robots.txt: stay cautious but do not block the run.
    }
    this.robotsByHost.set(host, group);
    return group;
  }

  async #readCache(url) {
    try {
      const file = path.join(this.options.cacheDir, `${cacheKey(url)}.json`);
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      return null;
    }
  }

  async #writeCache(url, entry) {
    await fs.mkdir(this.options.cacheDir, { recursive: true });
    const file = path.join(this.options.cacheDir, `${cacheKey(url)}.json`);
    await fs.writeFile(file, JSON.stringify(entry, null, 2));
  }

  /**
   * Fetch one URL politely.
   * Returns { url, status, body, fromCache, blocked } — never throws for an
   * ordinary failure, so one bad page does not end the whole run.
   */
  async fetchPage(url) {
    const cached = await this.#readCache(url);
    if (cached) {
      this.stats.fromCache += 1;
      return { ...cached, fromCache: true };
    }

    const robots = await this.#robotsFor(url);
    if (!isAllowed(robots, new URL(url).pathname)) {
      this.stats.blockedByRobots += 1;
      return { url, status: null, body: null, fromCache: false, blocked: true };
    }

    for (let attempt = 1; attempt <= this.options.maxRetries; attempt += 1) {
      try {
        const res = await this.#request(url);

        if (res.status === 429 || res.status === 503) {
          // The server told us to slow down. Respect Retry-After if present.
          const retryAfter = Number(res.headers.get('retry-after'));
          const wait = Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : backoffMs(attempt);
          if (attempt < this.options.maxRetries) {
            this.stats.retries += 1;
            await sleep(wait);
            continue;
          }
        }

        if (!res.ok) {
          if (res.status >= 500 && attempt < this.options.maxRetries) {
            this.stats.retries += 1;
            await sleep(backoffMs(attempt));
            continue;
          }
          this.stats.failed += 1;
          return { url, status: res.status, body: null, fromCache: false, blocked: false };
        }

        const body = await res.text();
        const entry = { url, status: res.status, body, blocked: false, fetchedAt: new Date().toISOString() };
        await this.#writeCache(url, entry);
        this.stats.fetched += 1;
        return { ...entry, fromCache: false };
      } catch (error) {
        if (attempt < this.options.maxRetries) {
          this.stats.retries += 1;
          await sleep(backoffMs(attempt));
          continue;
        }
        this.stats.failed += 1;
        return { url, status: null, body: null, fromCache: false, blocked: false, error: error.message };
      }
    }

    this.stats.failed += 1;
    return { url, status: null, body: null, fromCache: false, blocked: false };
  }

  /** Fetch many URLs one at a time, in order. Never parallel. */
  async fetchAll(urls) {
    const results = [];
    for (const url of urls) {
      results.push(await this.fetchPage(url));
    }
    return results;
  }
}

// Strip tags and collapse whitespace, so what we store is readable text
// rather than a page of markup.
function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { PoliteScraper, parseRobots, isAllowed, htmlToText, DEFAULTS };
