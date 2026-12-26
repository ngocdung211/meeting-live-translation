# Coding Standards (Judgement Calls)

Read during `/code-review`. Mechanical checks (types, unused locals/params, manifest-to-registry sync, build, E2E) live in `tsconfig.json`, `tests/caption-platforms-contract.test.ts`, and `npm run check:full` rather than here.

- **Single source of truth for shared helpers.** Keep Meeting Platform URL rules in `src/shared/caption-platforms.ts`, shared native-caption hiding and OpenCC converters centralized rather than copied across content scripts or NLP modules.
- **Reading sort precedence matches context.** Use `sortDictionaryReadings(readings, preferred, { preferCurated: false })` when a header must honor the hovered/contextual Pinyin even if it comes from CC-CEDICT; keep the default (`preferCurated: true`) for detail reading lists where curated Vietnamese sources rank ahead of CC-CEDICT fallbacks.
- **No interleaved layout reads and DOM writes in `content-web/*`.** Separate `getComputedStyle` / measurement passes (memoized per traversal with `WeakMap<Element, boolean>`) from DOM mutations to avoid forced reflows, and never cache `false` on a thrown `getComputedStyle` read.
- **Keep view controllers focused.** Extract distinct UI responsibilities (settings, history, dictionary, vocabulary) into dedicated `*-view.ts` modules before a single controller swells past ~500 lines.
- **Keep `docs/architecture.md` aligned with ownership moves.** Whenever code moves across modules or a new Meeting Platform is added, update every stale module link in `docs/architecture.md` and `AGENTS.md` in the same change.
- **Document PiP runs on `about:blank`.** Always pass the opener URL/hostname (e.g. `getSourceUrl`) into PiP surfaces instead of reading `win.location`, and use duck-typing rather than `instanceof Element` across windows.
- **Tight feedback loops.** Run targeted `npx vitest run <file>` or `npx playwright test -g "<pattern>"` during red → green iteration; reserve `npm run check:full` (which uses `build:mobile:check` so tracked `docs/` files stay untouched) as the verification gate before committing.
