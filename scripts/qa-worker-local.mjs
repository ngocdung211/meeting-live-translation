// Run only against Miniflare. All outbound requests are intercepted in memory.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

const require = createRequire(path.resolve(process.argv[2] ?? '.', 'package.json'));
const { Miniflare, Response } = require('miniflare');
const { outputFiles } = await build({
  entryPoints: ['src/worker/index.ts'],
  format: 'esm',
  bundle: true,
  write: false
});
let upstream = 0;
const faults = process.argv.includes('--faults');
let inject;
const simulator = new Miniflare({
  modules: true,
  script: outputFiles[0].text,
  compatibilityDate: '2026-01-01',
  durableObjects: { SHARED_QUOTA: { className: 'SharedQuota', useSQLite: true } },
  bindings: {
    GEMINI_API_KEYS: 'local-fixture,local-backup',
    IP_MINUTE_LIMIT: '10',
    INSTALL_MINUTE_LIMIT: '10',
    MINUTE_QUOTA_LIMIT: '27',
    DAILY_QUOTA_LIMIT: '27'
  },
  outboundService: () => {
    upstream++;
    if (inject) return inject();
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"translation":"OK"}' }] } }] })
    );
  }
});
const send = async (id, text) => {
  const response = await simulator.dispatchFetch('https://worker.example.test/v1/ai/translate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '192.0.2.' + id,
      'X-Duno-Install-Id': 'user-' + id
    },
    body: JSON.stringify({
      operation: 'page_translate',
      targetLanguage: 'vi',
      model: 'gemini-3.1-flash-lite',
      text
    })
  });
  const body = await response.json();
  if (faults) {
    return {
      status: response.status,
      category: response.headers.get('X-Duno-Failure'),
      safe: body.ok === false && body.code === 'UPSTREAM_ERROR' &&
        !JSON.stringify(body).includes('fixture') && response.headers.get('Cache-Control') === 'no-store'
    };
  }
  if (response.status === 200) assert.equal(body.translatedText, 'OK');
  return response.status;
};

async function checkFailures() {
  const output = (text, finishReason = 'STOP') => new Response(JSON.stringify({
    candidates: [{ finishReason, content: { parts: [{ text }] } }]
  }));
  const cases = [
    ['http', () => new Response('fixture upstream failure', { status: 503 }), 2],
    ['empty', () => output(''), 1],
    ['invalid', () => output('{"translation":"fixture'), 1],
    ['truncated', () => output('fixture partial', 'MAX_TOKENS'), 1],
    ['invalid', () => new Response('fixture invalid envelope'), 1],
    ['invalid', () => output('{"vocab":[]}'), 1]
  ];
  const results = [];
  for (const [expected, handler, attempts] of cases) {
    inject = handler;
    const before = upstream;
    const result = await send(results.length + 1, 'Test fixture.');
    const calls = upstream - before;
    // Print only fixed scenario names, status and counts, even on an unexpected response.
    console.log(expected, result.status, calls, result.category === expected && result.safe);
    results.push(result.status === 502 && calls === attempts && result.category === expected && result.safe);
  }
  assert.ok(results.every(Boolean), 'A failure was misclassified, exposed content or retried unexpectedly');
}

async function checkLimits() {
  const samples = [];
  const phrases = [
    'Break a leg!',
    'Great, another delay.',
    'That was so cool!',
    'It is getting late.'
  ];
  for (let i = 0; i < 24; i++) {
    const text = phrases[i % 4] + ' The train will arrive tomorrow.'.repeat(i);
    const start = performance.now();
    assert.equal(await send(i + 1, text), 200);
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const percentile = (p) => samples[Math.ceil(p * samples.length) - 1].toFixed(2);
  console.log(`24/24 HTTP 200, p50 ${percentile(0.5)} ms, p95 ${percentile(0.95)} ms`);
  const statuses = await Promise.all(Array.from({ length: 12 }, (_, i) => send(i + 30, 'Test.')));
  assert.equal(statuses.filter((status) => status === 200).length, 3);
  assert.equal(statuses.filter((status) => status === 429).length, 9);
  assert.equal(upstream, 27);
  console.log(
    '12 concurrent requests, 3 HTTP 200, 9 HTTP 429, 27 total intercepted upstream calls.'
  );
}

try {
  await simulator.ready;
  if (faults) await checkFailures();
  else await checkLimits();
} finally {
  await simulator.dispose();
}
