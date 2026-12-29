# Duno production readiness · A400 Windows · 29 December 2026 (Taipei)

## Decision

**NO-GO for public release.** The local production build and automated checks pass. Live Gemini/Cloudflare behavior, Google project quota and eligible production use are not verified. The original blind baseline was missed. No live Worker, Chrome Web Store, main branch, or signed-in meeting was touched.

## Source control and safety

- Work branch: `production-readiness-2026-12-29`; starting feature tip: `fb083344794545dbe41142683d13006b272a76b0` (`feat/serverless-ai-translation`).
- The existing remote readiness branch had advanced to `0c7dbb808d35dd7d169ffc128656885e113a7b4e` during this work. It was fetched and integrated with a normal merge (base `4d1094ec5b03d209ab212835f7c26d1ef7dfd90e`) to protect concurrent work. Merge commit: `7db2131b51faa8bcc2a1e20c218a6d01df8b93c4`.
- Remote: `https://github.com/ngocdung211/meeting-live-translation.git`. A normal push was rejected earlier because the branch had advanced; the fetched tip is included. A normal push then succeeded from `0c7dbb8` through `c8775d1` (Git reported `production-readiness-2026-12-29 -> production-readiness-2026-12-29`). A later independent `git ls-remote` could not resolve `github.com`; the push was accepted, but a fresh remote read-back was unavailable. No force push was used.
- Playwright tests use temporary Chromium user-data profiles. No personal browser profile, private text, credentials, API key, or real meeting was used.

## A400 Windows verification

Environment: Windows, Node `v24.19.0`, npm dependencies already present. Chromium was run from `C:\Users\user\AppData\Local\ms-playwright`. Exact results after the latest code fixes:

| Command / check | Result | Evidence and limit |
| --- | --- | --- |
| `npm.cmd run typecheck` | Pass | TypeScript completed. |
| `npm.cmd run check:guardrails` | Pass | Guardrails completed. |
| `npm.cmd test -- --reporter=dot --maxWorkers=1 --minWorkers=1` | Pass, 489/489 | Windows Store `python3.exe` alias returned EACCES. Re-run passed using a temporary local alias to the already installed Miniconda Python 3.13.12; no project dependency or source change. |
| `npm.cmd run build` | Pass | Production `dist/` and release ZIP generated. |
| `npm.cmd run test:e2e -- --reporter=line --workers=1` | Pass, 38/38 | Fresh Chromium profiles, synthetic/local fixtures; no live providers. Includes Meet, YouTube, Teams and Zoom fixture flows, narrow layout, Local Only, privacy/revocation, migration/locale, 5 s and 12 s timeout UI. This is not validation on signed-in platform sites. |
| `node scripts/qa-personas.mjs` | Pass for scripted after-change walkthroughs | Three additional fresh Chromium profiles, 340 × 720, HTTP routes blocked. EN lookup: 1 action/347 ms; VI sample captions: 1/71 ms; Traditional Chinese translation: 3/96 ms to show the language-pack prompt. All opened Settings. These are automation timings, not human usability or blind-baseline evidence. Screenshots: [EN start](personas/after-en-US-start.png), [VI task](personas/after-vi-VN-task.png), [zh-TW task](personas/after-zh-TW-task.png). |
| `npm.cmd run build:mobile:check`; `npm.cmd run build:userscript:check` | Pass | Both profile checks completed. |
| `node scripts/verify-release.mjs` | Pass | Release artifact checks passed. ZIP SHA-256: `BB47F26224A369EB36284A9DD0DB3253114D290481473B5518C2A0E2FCF8D892`. |
| `npm.cmd audit --omit=dev --audit-level=moderate` | Blocked | npm registry lookup failed with `ENOTFOUND registry.npmjs.org`; no fresh advisory result. Earlier Linux report has separate audit evidence for its tested dependency tree. |
| `node scripts/qa-worker-local.mjs .` | Blocked | Miniflare was absent. A temp-prefix install was attempted; registry DNS also failed. No Worker was deployed or contacted. |
| `node scripts/qa-caption-soak.mjs` | Pass, 30 minutes | Synthetic Meet DOM, mocked Google translation and fixture consent. 600 cues; 0 misses, duplicates or order errors in 31 snapshots; 300 retained and restored in order after PiP closed. Request-to-visible lag p50 35.31 ms, p95 51.90 ms, max 825.44 ms (includes Playwright overhead). CDP process CPU rose from 2.59 to 69.09 s over 1,800 s. RSS is unavailable on Windows because the sampler reads Linux `/proc`; inherited Linux run separately measured RSS. No live caption or provider latency. |

Two new E2E defects found on the merged branch were fixed and retested: an English build exposed Vietnamese HTML fallback text, and the Traditional Chinese vocabulary tab initially rendered no empty state while storage loaded. The hosted-AI fixture was also changed to use workspace-local isolated copies and `NODE_PATH`, because this Windows runner denies temp junction creation. Final full E2E result is 38/38.

## Existing Linux evidence from the concurrent branch

The fetched branch includes [Linux review evidence](linux-2026-12-29.md) and sanitized [persona screenshots](personas/). That report explicitly says its persona walkthroughs happened after source inspection and the original blind baseline was missed. It records scripted EN/VI/Traditional Chinese tasks, narrow 340 px layouts, language-pack failures, local Worker fixture results, ZIP inspection, and a 30-minute synthetic PiP soak on its earlier Linux build. These are useful prior-branch results, not A400 Windows verification or real human usability testing. The Linux report also records the actual native language-pack errors and says Chrome component installation remains unresolved.

## P0 and P1 status

| Area | Status | What remains |
| --- | --- | --- |
| Gemini 502, key rotation/retry, quota fallback and project limits | Code and fixture evidence; live status blocked | A400 Vitest proves deterministic pool selection and retry with another synthetic key after `API_KEY_INVALID`; no real key was used. A synthetic exhausted-quota regression keeps 215 captions translating through Google after one Gemini 429. Inherited Linux Miniflare evidence injected an upstream 503 mapped to 502 and verified 24/24 synthetic requests, 12 concurrent requests (3 accepted, 9 rate-limited), and Pacific midnight reset. No sanitized production 502 response or authorized AI Studio quota view was available. Never infer project-level quota from local caps. Worker keys from one project share its allowance. Legacy Gemma model names normalize to Lite; Gemma is not a fallback or user choice. |
| Latency and semantic quality | Simulated metrics available; not tested live | Inherited Linux Miniflare run: 24 varied synthetic requests, all HTTP 200; p50 16.74 ms and p95 23.51 ms including local response parsing. Slang, idiom, sarcasm and implied meaning used fixed fixture output, so this does not evaluate Gemini quality. No real Gemini request or live latency sample. |
| Privacy and consent | Automated coverage passes; live service not tested | E2Es cover no request before consent, Local Only, site restrictions, revocation and service errors with intercepted fixtures. Do not send sensitive text. Google unpaid Gemini review, retention and audience eligibility remain owner/legal questions. |
| First-use UX | Partial | Requested blind baseline cannot be reconstructed. Inherited scripted screenshots show task paths but not human discovery. Pinyin default, no HSK words hidden, Hán Việt off, simpler quick start and no production key/model controls are implemented. |
| Chinese assets and language packs | Partial / blocked | Existing dictionary ships in the extension per inherited report. Native Chrome translation-pack installation failed in inherited Chrome probes; no workaround or success claim. |
| Captions and PiP | Automated fixture and 30-minute synthetic soak pass | A400 Windows soak and inherited Linux soak are simulated DOMs with mocked translation. No signed-in platform compatibility, live AI Summary, real audio, or long live-meeting test. |
| Dependency advisories | Blocked for current audit | Latest registry access failed; do not claim a fresh clean audit. |

## Privacy and release limits

Production packaging removes Gemini/Groq key-entry controls and user-facing model choices. Production uses Gemini Lite as the hosted default when configured and consented; Local Only remains available. Old settings are retained for migration compatibility. The Worker configuration and project-level limits are documented in [worker-deployment.md](../worker-deployment.md). Google's [current Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms), effective March 23, 2026, limit use to developers building for professional/business purposes, not consumer use; require adults; prohibit API clients directed to or likely accessed by under-18s; and require Paid Services for EEA/UK/Switzerland users. The public consumer/student audience is therefore a release blocker until eligibility and service contract are resolved. No live project quota or data-retention claim is made.

## Review and release

Jack can review this report, the [concurrent Linux evidence](linux-2026-12-29.md), sanitized screenshots, the branch diff, and commits `7db2131` and `c8775d1`. After final soak results, commit and push the evidence update with a normal push. Keep the release **NO-GO** until live service eligibility and quota are authorized and checked, the native language-pack gap is resolved or accepted, and the missing blind human baseline limitations are addressed. No merge, Store publication, or Worker deployment is authorized by this report.
