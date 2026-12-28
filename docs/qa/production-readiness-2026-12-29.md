# Duno production readiness — 2026-12-29

## Status

**No-go.** This branch contains one verified Windows packaging fix. The release candidate has not passed the requested product, privacy, service, or browser gates. Do not publish or deploy based on this report.

## Environment and branch

- Windows, Node.js 24.19.0, npm dependencies already present.
- Base: `feat/serverless-ai-translation` at `fb083344794545dbe41142683d13006b272a76b0`.
- Work branch: `production-readiness-2026-12-29`.
- Isolated test profile attempts used fresh temporary user-data directories. No personal profile, account, key, private transcript, or meeting was used.
- CUA browser host reported unavailable. Playwright Chromium and installed Chrome did not start the extension service worker in this environment. No first-use screenshots or persona outcomes are available.

## Verified change

`npm run build` failed on Windows after compilation because the script invoked a missing system `zip` executable. `scripts/build.mjs` now writes the archive with Node's built-in `zlib` and a small ZIP writer.

Verification completed:

- `npm.cmd run build` — **Pass** when run outside the filesystem sandbox. Output included `dist/` and `release/meeting-live-translation-v2.2.0.zip`.
- ZIP opened with .NET `System.IO.Compression.ZipFile` — **Pass**, 28 entries and `manifest.json` present. Archive size was 10,451,894 bytes.
- `npm.cmd run typecheck` — **Pass**.
- `npm.cmd run check:guardrails` — **Pass**.
- `git diff --check` — **Pass**.
- Settings and reading-mode regressions after changing defaults — **Pass**, 46 tests across four files (`settings-panel`, `i18n-defaults`, `workspace-store`, and `background-site-dictionary`).
- `npm.cmd run typecheck` after the changes — **Pass**.
- Default regressions in `tests/workspace-store.test.ts` — **Pass**, 7 tests. New installs show all Chinese words, use Pinyin on sites without a saved preference, and keep Hán Việt off by default. An explicit saved site mode still takes precedence.
- Focused `npm.cmd exec vitest -- run tests/workspace-store.test.ts --reporter=dot` — **Pass**.
- `npm.cmd run typecheck` after the default changes — **Pass**.

## Failed and blocked checks

- `npm.cmd test -- --reporter=dot` — **Fail**, 443 passed and 2 failed. Both failures in dictionary-build tests invoke `python3`; Windows reported Python was not found. The environment exposed NVIDIA-bundled Python executables but no `python3` or `py` launcher. No Python shim or unrelated interpreter substitution was made.
- Playwright extension UI baseline — **Blocked**. `cua.getState()` reported browser access host unavailable. A fresh Playwright Chromium profile launched, but the browser supplied by Playwright did not load extensions. Installed Chrome also exited immediately with code `-2147483645` when started with the extension and a fresh profile. The cause is not determined.
- `npm.cmd run test:e2e` after the production AI disclosure and hosted mock changes — **Fail**, 20 passed and 2 failed (22 total). Production hides the user-facing model/key disclosure, including on AI deep-links. Responsive controls and consent/deep-link tests now pass. One remaining failure is selection translation-card visibility. The second was a stale locale E2E expectation that the production AI disclosure is visible and is being updated to assert it stays hidden. This is automated fixture evidence and does not replace first-time-persona testing.
- Targeted E2E rechecks after updating the production disclosure expectation — responsive controls **Pass**, consent/deep-link **Pass**, English fresh-install locale **Pass**. The selection-trigger test still fails when its translation card remains hidden because the fixture does not provide a successful translation result. Full suite has not yet been rerun after the expectation update.
- After changing the AI card fixture to use an explicit hosted endpoint and synthetic Worker JSON response, `npm.cmd exec playwright -- test --grep "TranslationCard renders 3-section AI output" --reporter=list` — **Pass**, 1 test. This targeted pass does not establish that the other three full-suite failures are resolved.
- Three blind nontechnical persona tasks and language-specific visual review — **Not tested**.
- AI service 502 diagnosis, randomized key/retry behavior, quota and timeout checks, 20–30 sentence latency sample, semantic evaluation — **Not tested**. No production calls or project quota access were made.
- Cloudflare limits, concurrency, reset boundary, abuse protection, sanitized logging — **Not tested**.
- Meet, Teams, Zoom and YouTube synthetic fixture coverage — **Partially tested** in E2E. PiP transfer, long summary, and 30–60 minute soak — **Not tested**.
- Privacy consent/revocation, Local Only, site restrictions, offline behavior, migration, dictionary assets, dependency exposure and ZIP secret scan — **Not tested**.

## Product issues found by static inspection

The HTML source retains AI settings markup for development, but the production bundle now hides the entire AI settings disclosure and production AI deep-links do not reopen it. E2E verifies that production key/model controls remain hidden. Fresh defaults select Gemini Lite, leave Chinese words visible, turn Hán Việt off in every locale, and use Pinyin for sites without a saved mode. An explicit saved per-site Off remains off. Reset removes the site override and returns to the Pinyin default. Existing stored model preferences remain intact during migration. Groq mic-key UI is separate and remains available when the microphone feature is opened.

## Evidence limitations

No screenshot evidence is available. Test fixture runs must be labeled simulated. Production service availability, quotas, and content handling cannot be inferred from local unit tests or manifest contents. This report makes no production-ready claim.

## Release decision

**No-go.** Complete the blocked first-use browser baseline, implement and regress the requested settings/default changes, resolve or provision the Python test dependency, inspect privacy and service behavior, run full E2E and platform checks, then update this report with evidence and commit IDs.
