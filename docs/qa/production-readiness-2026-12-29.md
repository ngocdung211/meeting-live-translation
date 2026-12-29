# Duno production readiness · A400 Windows · 29 December 2026 (Taipei)

## Decision

**NO-GO for public release.** The local production build and automated checks pass. Live Gemini/Cloudflare behavior, Google project quota and eligible production use are not verified. The original blind baseline was missed. No live Worker, Chrome Web Store, main branch, or signed-in meeting was touched.

## Source control and safety

- Work branch: `production-readiness-2026-12-29`; starting feature tip: `fb083344794545dbe41142683d13006b272a76b0` (`feat/serverless-ai-translation`).
- The existing remote readiness branch had advanced to `0c7dbb808d35dd7d169ffc128656885e113a7b4e` during this work. It was fetched and integrated with a normal merge (base `4d1094ec5b03d209ab212835f7c26d1ef7dfd90e`) to protect concurrent work. Merge commit: `7db2131b51faa8bcc2a1e20c218a6d01df8b93c4`.
- GitHub read-back via `git ls-remote --heads origin feat/serverless-ai-translation production-readiness-2026-12-29` confirmed the feature tip above and [review branch](https://github.com/ngocdung211/meeting-live-translation/tree/production-readiness-2026-12-29) at `f643d25` before this follow-up. Normal pushes preserved concurrent work.
- Playwright tests use temporary Chromium user-data profiles. No personal browser profile, private text, credentials, API key, or real meeting was used.

## A400 Windows verification

A400 Windows, Node 24.19.0, Playwright 1.66.0, Chromium 160.0.8195.19. Set `$env:PLAYWRIGHT_BROWSERS_PATH='C:\Users\user\AppData\Local\ms-playwright'` for sandbox runs. The first Windows run used stale installed tools. After `npm.cmd ci --no-fund --no-audit`, `npm.cmd ls --depth=0` confirmed esbuild 0.28.2, Vite 8.4.6 and Vitest 5.1.2. The tests now invoke Python 3.13.12 via python on Windows to avoid the Store alias.

| Command / check | Result | Evidence and limit |
| --- | --- | --- |
| `npm.cmd run typecheck` | Pass | TypeScript completed. |
| `npm.cmd run check:guardrails` | Pass | Guardrails completed. |
| `npm.cmd run check:full` unit phase | Pass | 489/489 in 56 files with the locked dependencies. Browser phase reported separately below. |
| `npm.cmd run build` | Pass | Production `dist/` and release ZIP generated. |
| `npm.cmd run test:e2e -- --reporter=line --workers=1` | Pass, 38/38 | Fresh Chromium profiles, synthetic/local fixtures; no live providers. Includes Meet, YouTube, Teams and Zoom fixture flows, narrow layout, Local Only, privacy/revocation, migration/locale, 5 s and 12 s timeout UI. This is not validation on signed-in platform sites. |
| `node scripts/qa-personas.mjs` | Pass for scripted after-change walkthroughs | Three additional fresh Chromium profiles, 340 × 720, HTTP routes blocked. EN lookup: 1 action/347 ms; VI sample captions: 1/71 ms; Traditional Chinese translation: 3/96 ms to show the language-pack prompt. All opened Settings. These are automation timings, not human usability or blind-baseline evidence. Screenshots: [EN start](personas/after-en-US-start.png), [VI task](personas/after-vi-VN-task.png), [zh-TW task](personas/after-zh-TW-task.png). |
| `npm.cmd run build:mobile:check`; `npm.cmd run build:userscript:check` | Pass | Both profile checks completed. |
| `node scripts/verify-release.mjs` | Pass | ZIP 10,461,419 bytes. Python zipfile checked CRCs and exact file and byte parity with all 26 dist files. No matches for common Gemini, Groq, GitHub and private key patterns, direct Gemini API URL, Gemma ID or HTML key/model controls. Pattern coverage is limited. SHA-256 `fb4def6651dd68405622a0d8a01814e39f077801d359cc83b1a67aadb2372737`. |
| `npm.cmd audit --audit-level=moderate` and `npm.cmd audit --omit=dev` | Pass | Both registry queries returned zero vulnerabilities. |
| `node scripts/qa-worker-local.mjs .qa-miniflare` | Pass, simulated | Installed via `npm.cmd install --prefix .qa-miniflare --ignore-scripts --no-save --no-audit --no-fund miniflare@4.20260730.0`. Local SQLite Durable Object, 24/24 HTTP 200, p50 4.61 ms, p95 29.86 ms. Twelve concurrent clients then received three 200s and nine 429s. All 27 upstream calls intercepted. Fixed output cannot demonstrate meaning or quality. |
| `node scripts/qa-caption-soak.mjs` | Pass, 30 minutes | Synthetic Meet DOM, mocked Google translation and fixture consent. 600 cues; 0 misses, duplicates or order errors in 31 snapshots; 300 retained and restored in order after PiP closed. Request-to-visible lag p50 35.31 ms, p95 51.90 ms, max 825.44 ms (includes Playwright overhead). CDP process CPU rose from 2.59 to 69.09 s over 1,800 s. RSS is unavailable on Windows because the sampler reads Linux `/proc`; inherited Linux run separately measured RSS. No live caption or provider latency. |

Two new E2E defects found on the merged branch were fixed and retested: an English build exposed Vietnamese HTML fallback text, and the Traditional Chinese vocabulary tab initially rendered no empty state while storage loaded. The hosted-AI fixture was also changed to use workspace-local isolated copies and `NODE_PATH`, because this Windows runner denies temp junction creation. Final full E2E result is 38/38.

### A400 follow-up

Tested code `6bbec55`. The final `npm.cmd run check:full` passed in one run on the audited installation, including 489 unit tests and 38 Chromium cases in 1.8 minutes for the browser phase. Earlier repeats also timed out in the upgrade and YouTube fixtures. Windows recorded sleep/resume events during the test window. The final command used a process-scoped Windows execution-state request to prevent idle sleep, released at exit. No timeout or retry settings changed.

The original A400 persona captures and 30-minute soak precede the toolchain refresh and glossary correction. During the refresh the sandbox runs had separate 45-second timeouts in offline lookup and the three-section card, plus a loopback navigation failure (`ERR_NETWORK_IO_SUSPENDED`). Offline lookup passed three isolated repeats. A shared settings fixture could also start in Vietnamese. The accessibility check now switches to English via the visible language button if needed and checks the glossary in both languages. Fresh-install language assertions remain separate. The source of the intermittent timeouts remains unconfirmed.

**P0 localization.** In production, opening advanced settings exposed English glossary copy in Vietnamese and Traditional Chinese because the labels were packaged only for development. Traditional Chinese also used Vietnamese sentence counts. The glossary translations now ship independently of model controls. The 340 px Traditional Chinese regression checks the label, placeholder and all four count options.

**P1 local sentence translation failed.** Run `node scripts/qa-panel-pack.mjs docs/qa/personas/a400-pack.png` using a new screenshot name on repeat. From the installed toolbar in a disposable Chromium profile, open Translate, enter a synthetic weather sentence and download the Traditional Chinese to English pack. Expected an English result. Instead the [panel retained the text and offered Retry download](personas/a400-pack.png) after 773 ms. No online consent was granted.

With browser component downloads enabled, `node scripts/qa-language-pack.mjs` reported downloadable then NotSupportedError after 404 ms in the Chromium extension document. Chrome 159.0.8154.113 without Duno on a loopback page returned English weather wording in 10,424 ms for zh-Hant and 9,674 ms for zh. The browser and entry point both differ. This does not establish success in the installed Chrome extension. No external page requests were observed in this three-profile check. Browser component traffic was outside interception.

### Offline reading after a pack failure

Latest tested source `930d678`. On A400, `npm.cmd run check:full` passed typecheck, guardrails, 489 unit tests, production build, mobile and userscript checks and all 38 Chromium cases (1.9 minutes for Playwright). The ZIP row above reflects this build.

**P1 recovery passed. Full sentence translation still failed.** From the installed toolbar, Translate → enter 今天的天氣很好。 → Translate now offers Pinyin and word buttons while the pack is unavailable. [Before](personas/a400-pack.png), the only actions after failure were retry and settings. [After](personas/a400-reading.png), selecting 天氣 once displayed “weather” from the bundled dictionary. The original sentence stayed intact. The preview covers up to 120 characters of Chinese input, marks truncation and uses offline-only lookups. It never counts as a successful sentence translation.

`node scripts/qa-panel-pack.mjs docs/qa/personas/a400-reading.png` used a fresh profile and an unused screenshot path. The real download failed after 776 ms. The script confirmed the offline definition and deliberately exited 1 because no sentence translation appeared. The separate 320 px Playwright regression checks keyboard selection, no overflow, clearing on edit, Local Only, zero external requests and hiding the preview after a simulated successful retry.

`node scripts/qa-language-pack.mjs` now includes a same-version control. All four clean profiles advertised downloadable and recorded zero external page requests. Browser component downloads are outside this count.

| Browser and entry point | Source to English | Result | Time |
| --- | --- | --- | --- |
| Chromium 160.0.8195.19 Duno extension document | zh-Hant | NotSupportedError | 392 ms |
| Same Chromium on loopback without Duno | zh-Hant | NotSupportedError | 675 ms |
| Chrome 159.0.8154.113 on loopback without Duno | zh-Hant | English weather wording | 10,087 ms |
| Same Chrome on loopback without Duno | zh | English weather wording | 9,710 ms |

Chromium reproduced the failure without extension code. The underlying browser failure and branded Chrome extension behavior remain unresolved.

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
| Dependency advisories | Pass | The six earlier findings concerned build and test tooling. Audited lockfile installed and checked on A400. |

## Privacy and release limits

Production packaging removes Gemini/Groq key-entry controls and user-facing model choices. Production uses Gemini Lite as the hosted default when configured and consented; Local Only remains available. Old settings are retained for migration compatibility. The Worker configuration and project-level limits are documented in [worker-deployment.md](../worker-deployment.md). Google's [current Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms), effective March 23, 2026, limit use to developers building for professional/business purposes, not consumer use; require adults; prohibit API clients directed to or likely accessed by under-18s; and require Paid Services for EEA/UK/Switzerland users. The public consumer/student audience is therefore a release blocker until eligibility and service contract are resolved. No live project quota or data-retention claim is made.

## Review and release

Review [the branch](https://github.com/ngocdung211/meeting-live-translation/tree/production-readiness-2026-12-29), [Linux evidence](linux-2026-12-29.md) and the Windows updates for panel behavior (`c8775d1`), rotation and screenshots (`2d0516b`), eligibility (`61b67fe`), quota fallback (`41ecd63`) and soak (`f643d25`). Keep publication and deployment on hold pending the open checks above.
