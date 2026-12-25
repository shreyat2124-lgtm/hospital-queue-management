// Harness for A5: proves the scraper is actually polite.
//
// It starts a small local server that serves a robots.txt, a few pages, a
// 429 and a 500, then records every request it receives. The checks look at
// that record: did we read robots.txt first, did we stay out of the
// disallowed path, did we space requests out, did we retry, did the cache
// stop a second round of requests.
//
// node tests/scraper.harness.js

const http = require('http');
const fs = require('fs/promises');
const path = require('path');
const os = require('os');

const { PoliteScraper, parseRobots, isAllowed, htmlToText } = require('../src/scraper/politeScraper');

let pass = 0;
let fail = 0;
function check(label, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `   got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`);
}

// ---- a tiny site to scrape -------------------------------------------------
const log = [];
let flakyHits = 0;
let rateLimitHits = 0;

const server = http.createServer((req, res) => {
  log.push({ url: req.url, at: Date.now(), agent: req.headers['user-agent'] });

  if (req.url === '/robots.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('User-agent: *\nDisallow: /private\nCrawl-delay: 0\n');
  }
  if (req.url.startsWith('/private')) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<html><body>secret</body></html>');
  }
  if (req.url === '/flaky') {
    flakyHits += 1;
    if (flakyHits < 3) {
      res.writeHead(500);
      return res.end('server error');
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<html><body>recovered</body></html>');
  }
  if (req.url === '/slow-down') {
    rateLimitHits += 1;
    if (rateLimitHits < 2) {
      res.writeHead(429, { 'Retry-After': '1' });
      return res.end('too many');
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<html><body>ok now</body></html>');
  }
  if (req.url === '/gone') {
    res.writeHead(404);
    return res.end('nope');
  }

  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(`<html><head><style>p{color:red}</style></head><body><h1>Cardiac red flags</h1><p>Chest pain &amp; sweating.</p><script>var x=1</script></body></html>`);
});

// ---- unit checks on the robots parser --------------------------------------
function robotsUnitChecks() {
  console.log('\n--- robots.txt parsing ---');
  const g = parseRobots('User-agent: *\nDisallow: /admin\nAllow: /admin/public\n', 'CuraGuidelineBot/1.0');
  check('disallowed path is blocked', isAllowed(g, '/admin/secret'), false);
  check('more specific Allow wins', isAllowed(g, '/admin/public/page'), true);
  check('unlisted path is allowed', isAllowed(g, '/guidelines'), true);

  const empty = parseRobots('User-agent: *\nDisallow:\n', 'CuraGuidelineBot/1.0');
  check('empty Disallow allows everything', isAllowed(empty, '/anything'), true);

  console.log('\n--- html to text ---');
  const text = htmlToText('<h1>Hi</h1><p>A &amp; B</p><script>bad()</script><style>x{}</style>');
  check('tags stripped and entities decoded', text, 'Hi A & B');
  check('script contents removed', text.includes('bad()'), false);
}

// ---- live checks against the local site ------------------------------------
async function main() {
  robotsUnitChecks();

  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cura-scraper-'));

  const DELAY = 300;
  const scraper = new PoliteScraper({ cacheDir, delayMs: DELAY, maxRetries: 3, timeoutMs: 5000 });

  console.log('\n--- identifies itself ---');
  await scraper.fetchPage(`${base}/guidelines/cardiac`);
  const uaSeen = log.find((r) => r.url === '/robots.txt').agent;
  check('sends a descriptive User-Agent', /CuraGuidelineBot/.test(uaSeen), true);
  check('User-Agent carries a contact', /contact:/.test(uaSeen), true);

  console.log('\n--- reads robots.txt before the page ---');
  check('robots.txt was the first request', log[0].url, '/robots.txt');
  check('robots.txt fetched once only', log.filter((r) => r.url === '/robots.txt').length, 1);

  console.log('\n--- obeys Disallow ---');
  const blocked = await scraper.fetchPage(`${base}/private/notes`);
  check('disallowed URL is refused', blocked.blocked, true);
  check('no request was made for it', log.some((r) => r.url === '/private/notes'), false);

  console.log('\n--- spaces requests out ---');
  log.length = 0;
  const t0 = Date.now();
  await scraper.fetchAll([`${base}/a`, `${base}/b`, `${base}/c`]);
  const elapsed = Date.now() - t0;
  check('3 pages fetched', log.length, 3);
  check(`took at least 2 delays (${elapsed}ms >= ${DELAY * 2}ms)`, elapsed >= DELAY * 2, true);
  const gaps = log.slice(1).map((r, i) => r.at - log[i].at);
  check('every gap respects the delay', gaps.every((g) => g >= DELAY - 50), true);
  console.log(`      gaps between requests: ${gaps.map((g) => `${g}ms`).join(', ')}`);

  console.log('\n--- one at a time, never parallel ---');
  log.length = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const counting = new PoliteScraper({
    cacheDir: await fs.mkdtemp(path.join(os.tmpdir(), 'cura-par-')),
    delayMs: 50,
    fetchImpl: async (...args) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        return await fetch(...args);
      } finally {
        inFlight -= 1;
      }
    },
  });
  await counting.fetchAll([`${base}/p1`, `${base}/p2`, `${base}/p3`, `${base}/p4`]);
  check('never more than one request in flight', maxInFlight, 1);

  console.log('\n--- retries transient failures ---');
  const recovered = await scraper.fetchPage(`${base}/flaky`);
  check('500s are retried until success', recovered.status, 200);
  check('it took 3 attempts', flakyHits, 3);

  const slowed = await scraper.fetchPage(`${base}/slow-down`);
  check('429 is retried and honoured', slowed.status, 200);

  console.log('\n--- does not retry a 404 ---');
  log.length = 0;
  const gone = await scraper.fetchPage(`${base}/gone`);
  check('404 is returned as-is', gone.status, 404);
  check('404 was requested only once', log.filter((r) => r.url === '/gone').length, 1);

  console.log('\n--- cache means a second run hits nothing ---');
  const fresh = new PoliteScraper({ cacheDir, delayMs: DELAY });
  log.length = 0;
  const again = await fresh.fetchAll([`${base}/a`, `${base}/b`, `${base}/c`]);
  check('all three served from cache', again.every((r) => r.fromCache), true);
  check('zero network requests on the second run', log.length, 0);
  check('cached body is intact', again[0].body.includes('Cardiac red flags'), true);

  await fs.rm(cacheDir, { recursive: true, force: true });
  server.close();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main();
