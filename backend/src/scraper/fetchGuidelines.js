#!/usr/bin/env node
// CLI for A5: fetch public clinical guideline pages politely and save the
// text, so the Acuity triage service has grounded source material.
//
//   npm run scrape:guidelines -- https://example.org/cardiac https://example.org/stroke
//
// Second run makes zero network requests: everything comes from the cache.

const fs = require('fs/promises');
const path = require('path');
const { PoliteScraper, htmlToText } = require('./politeScraper');

async function main() {
  const urls = process.argv.slice(2);
  if (!urls.length) {
    console.error('Usage: npm run scrape:guidelines -- <url> [url...]');
    process.exit(1);
  }

  const outDir = path.join(__dirname, 'output');
  await fs.mkdir(outDir, { recursive: true });

  const scraper = new PoliteScraper();
  console.log(`Fetching ${urls.length} page(s), one at a time, ${scraper.options.delayMs}ms apart.`);

  const results = await scraper.fetchAll(urls);

  for (const r of results) {
    if (r.blocked) {
      console.log(`SKIP    ${r.url}  (robots.txt disallows it)`);
      continue;
    }
    if (!r.body) {
      console.log(`FAIL    ${r.url}  (status ${r.status ?? 'network error'})`);
      continue;
    }
    const name = new URL(r.url).pathname.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'index';
    const file = path.join(outDir, `${name}.txt`);
    await fs.writeFile(file, `Source: ${r.url}\nFetched: ${r.fetchedAt || 'from cache'}\n\n${htmlToText(r.body)}\n`);
    console.log(`${r.fromCache ? 'CACHED ' : 'FETCHED'} ${r.url} -> ${path.relative(process.cwd(), file)}`);
  }

  console.log('\nStats:', JSON.stringify(scraper.stats));
}

main().catch((e) => { console.error(e); process.exit(1); });
