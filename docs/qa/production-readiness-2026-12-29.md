# Duno production readiness - 2026-12-29 (Taipei)

> **Historical baseline.** See the [Linux verification and current decision](linux-2026-12-29.md) for the pushed branch, fixes, screenshots and remaining blockers.

## Decision

**NO-GO.** The production package builds and most Chromium fixture E2Es pass, but the release gates are not satisfied. Do not publish, merge, or deploy this branch. The branch is local only: GitHub authentication was unavailable, so no remote commit or review link can be verified.

## Environment and source control

- A400, Windows, Node.js 24.19.0, npm dependencies already installed.
- Started from `feat/serverless-ai-translation` at `fb083344794545dbe41142683d13006b272a76b0`.
- Work branch: `production-readiness-2026-12-29`.
- Remote: `https://github.com/ngocdung211/meeting-live-translation.git`.
- `git ls-remote --heads origin production-readiness-2026-12-29` failed with `SEC_E_NO_CREDENTIALS`; no push was made.
- Test Chrome contexts use fresh temporary Playwright user-data directories. No personal profile, account, key, private transcript, or meeting was used.
- The requested blind three-persona baseline was **not performed** before repository inspection. No persona task times, screenshots, or language-specific visual review are available.

## Changes on the branch

- `scripts/build.mjs`: create the release ZIP with Node's built-in zlib instead of requiring an external `zip` command on Windows.
- Fresh settings default to Gemini Lite, show Chinese words by default, use Pinyin for webpage reading mode when there is no saved site choice, and turn Hán Việt off. Explicit saved site mode is retained; resetting a site mode returns to the default.
- Production hides the Gemini model/key disclosure and ignores AI-settings deep links. The development build retains those controls. This is a UI visibility change; old key/model settings remain in storage for migration compatibility.
- Production packaging removes the Gemini/Groq key and model controls and their storage warning, while preserving optional meeting context. Production mic capture shows an unavailable message instead of asking for a key.
- The wrapped-passage selection E2E now selects across Pinyin-generated child nodes and explicitly starts its DOM restoration check with Reading Mode Off.

## Verification matrix

| Check | Result | Evidence / limit |
| --- | --- | --- |
| `npm.cmd run typecheck` | Pass | Completed on the current worktree. |
| `npm.cmd run check:guardrails` | Pass | Guardrails passed. |
| `npm.cmd audit --omit=dev --audit-level=moderate` | Blocked on latest run | Earlier run reported 0 production vulnerabilities. Latest retry could not reach `registry.npmjs.org` (`ENOTFOUND`); no fresh advisory data was available. |
| `npm.cmd run build` | Pass | Required running outside the restricted filesystem sandbox because esbuild could not traverse dependencies inside it. |
| Production ZIP structure and UI controls | Pass | 28 entries; `manifest.json` present. Latest `tests/build-profiles.test.ts` passed 2/2. Production HTML has no Gemini/Groq key inputs, Gemini model selectors, Gemma option, or key-storage warning; optional meeting context remains. |
| `npm.cmd run test:e2e` | Pass | Latest full run: 22/22 passed in Playwright Chromium with fresh temporary profile. Provider behavior uses synthetic fixtures; no live service was contacted. |
| `npm.cmd test -- --reporter=dot --maxWorkers=1 --minWorkers=1` | Fail | 438 passed, 8 failed, 4 unhandled errors (446 tests). Sequential run avoids shared `dist/` build-profile collisions. |
| Production AI disclosure UI | Pass, limited | Build-profile test verifies the key/model controls are absent from production HTML; E2Es verify settings navigation and deep links. No manual visual screenshot was captured. |
| 3 blind first-time personas, narrow screenshots, EN/VI/Traditional Chinese visual audit | Not tested | No claim of first-use task success or screenshot evidence. |
| Live Gemini/Cloudflare 502, project quota, key rotation/retry, latency sample, semantic evaluation | Not tested | No authorized AI Studio quota access or bounded production checks. Worker behavior was not exercised against production. |
| Local Worker limits, concurrency, reset boundary, abuse, log redaction | Not tested | No isolated Worker fault-injection results captured in this run. |
| Meet/Teams/Zoom/YouTube | Partial, simulated | Meet and YouTube fixture E2Es passed; Teams and Zoom fixture E2Es passed. These use synthetic public-like fixtures, not signed-in platforms or real captions. PiP, long summary, and 30-60 minute soak were not tested. |
| Privacy revoke-mid-request, offline, site restriction, migration, asset license/size review | Not tested | Existing Local Only tests passed, but this is not full privacy or migration evidence. |

## Unit-test failures

The sequential full suite failures need follow-up before release:

- 2 dictionary-builder tests cannot find `python3` on this Windows installation.
- 2 reading-mode failures: one expects `off` without an explicit saved preference (new default is Pinyin); one exceeds its `getComputedStyle` call bound (8228 vs 4844).
- 3 live-translation recovery tests expect Gemma to be included in fallback/cooling behavior. Reconcile these with the requested Gemini Lite-only user experience and safe fallback contract; do not silently restore a Gemma choice.
- 1 web page translation test expects a translated output but receives `undefined`.
- 4 unhandled “Extension runtime unavailable” rejections were reported from reading-mode test timers.

The previous selection-card E2E failure came from test geometry: the passage wrapped into Pinyin-generated nodes, while the test selected only the first child and midpoint line. The test now covers the full paragraph and passes. The latest sequential full unit run still reports the same 8 failures and 4 unhandled errors; 438 tests pass. Full unit regression is not complete.

## Privacy and service notes

No production translation request, key, quota probe, live Worker mutation, or authenticated meeting was used. The E2E provider tests are synthetic fixtures. Production build-profile assertions verify that key entry and Gemini/Gemma model choice controls are absent from the shipped HTML. No claim is made about Google's unpaid Gemini terms, project quota, Cloudflare limits, data retention, or live service availability.

## Next review steps

1. Resolve the unit failures above; ensure fallback behavior matches Gemini Lite-only UX.
2. Install or provision a supported Python launcher and rerun dictionary builder tests.
3. Run the three blind personas from a clean install, capture sanitized screenshots, repeat after fixes, and record steps/time/confusion in EN, VI, and Traditional Chinese.
4. Complete isolated Worker fault-injection and privacy tests; perform only authorized, bounded production observations.
5. Run captions/PiP/summary and long-soak checks with synthetic/public fixtures, then inspect CPU/RAM and package contents.
6. Re-run typecheck, guardrails, full unit tests, full Playwright E2Es, production build and ZIP checks; inspect worktree and commit SHAs.
7. Push the verified branch once GitHub credentials are available. Do not merge, publish, or deploy without human approval.
