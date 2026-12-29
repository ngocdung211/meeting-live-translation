# Mac streaming + master QA integration · 29 December 2026 Taipei

**Review candidate, not a production release.** The Git merge combines master Linux QA parent `0c7dbb8` with the Mac working-copy snapshot `6a7c6ed` based on `fb08334`. The snapshot preserves all 13 modified/new Mac source and test files; neither original checkout was changed. The separate Mac Worker deployment was not modified or verified.

## Integration decisions

- Keep the master build-time Worker origin, opt-in Google and Duno page consent, separate live-caption consent, Local Only override, revocation and failed-write recovery, bundled dictionary, locale changes, and production removal of developer key/model controls. These settings and build files match the tested master version byte-for-byte. The configured origin is supplied at build time, not hardcoded into stored preferences.
- Combine Mac page streaming with the master hosted client and server. The client requests NDJSON streams for page translation but still handles JSON responses from existing Workers; explanations, captions, and summaries retain their non-stream contracts. The Worker sends generated text only, excludes thought components and upstream error details, keeps Lite as the sole normalized model, and preserves bounded key rotation and rate-limit handling. Stream chunks may split UTF-8 or section markers. The first usable translation clears the 5-second first-text deadline; the 12-second total deadline and cancellation remain enforced. A stalled, revoked, malformed or interrupted stream does not become a final successful translation just because partial text was visible. The current model request uses minimal thinking for Lite.
- The actual deployed Mac Worker used its own `QUOTAS` / `DunoQuota` v1 binding and entrypoint. The integration retains master's locally verified `SHARED_QUOTA` / `SharedQuota` v1 and fail-closed boundary. The Mac entrypoint remains available in the snapshot history. **Do not deploy this config unchanged over the existing service.** First check the live Worker version, Durable Object class/migration history and existing counters; plan a compatible migration that preserves counter enforcement or use an explicitly approved separate staged instance. No quota reset or deployment was attempted.
- The local candidate retains manifest version 2.2.0; that is also the previously published version. A Store upload needs the intended localized rename, an incremented version verified against the actual dashboard, exact build hash, and renewed tests. No publication has occurred.

## Local evidence

| Gate | Result |
| --- | --- |
| `npm run check:full` | PASS: TypeScript, guardrails, 498/498 unit tests across 57 files, production build, mobile and userscript checks, and the original 38/38 Chromium E2E. |
| `playwright test e2e/hosted-stream.e2e.ts` | PASS: 1 additional Chromium E2E with mocked Worker; shows first translated text before vocabulary and implied meaning arrive. 39 distinct E2E tests passed across the two runs. |
| Hosted streaming unit tests | PASS: split UTF-8, first text before study sections, 5/12-second stalls, revocation mid-stream, malformed NDJSON, thought/error redaction, and no Gemma retry. |
| `qa-worker-local.mjs` | PASS: mocked upstream, 24/24 HTTP 200, p50 16.67 ms, p95 27.05 ms; 12 simultaneous requests with 3 slots yielded 3 HTTP 200 and 9 HTTP 429. These are local Worker timings, **not** Gemini latency. |
| `npm audit --audit-level=moderate` | 0 reported vulnerabilities. |
| Configured ZIP | `DUNO_WORKER_ORIGIN=https://duno-ai-worker.caikhoa19.workers.dev npm run build`, release verifier, CRC, matching dist bytes, exact Worker host permission and credential-pattern scan passed. Configured offline-first Chromium smoke also passed. 26 files, 10,461,348 bytes; SHA-256 `886bc2f0a8b4dd8e32b54c574d5cae6bd8e46a518878607771196998c6659fc6`. |

These tests use isolated Chromium/provider fixtures or local Miniflare. Real Gemini latency and quality, the currently deployed Worker revision, actual provider quota/retention, durable migration compatibility, live platform sessions, initial browser language pack installation and actual blind user experience remain unverified. See the prior [Linux QA](linux-2026-12-29.md) and [Worker release checks](../worker-deployment.md).
