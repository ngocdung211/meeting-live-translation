# Stay on Vanilla TypeScript and esbuild Instead of Migrating to WXT and React

We keep the existing vanilla TypeScript, `esbuild`, plain CSS Shadow DOM, and `Vitest` architecture rather than rewriting the extension onto `WXT + React + Tailwind` (as proposed in the standalone `SPEC.md`). We add a focused Playwright extension smoke suite for browser E2E checks, and keep `src/mobile/` untouched apart from preserving shared-module build compatibility.

## Considered Options

- **Full migration to WXT + React + Tailwind**: Rejected because rewriting working Meet, YouTube, NotebookLM, Side Panel, and mobile PWA entrypoints imposes high upfront churn before delivering any user-facing learning feature.

## Consequences

- In-page UI (shared `dictionary-popup.ts`, selection trigger) and the four Side Panel tabs stay lightweight with zero framework bundle overhead.
- All new UI components follow the existing imperative DOM and Shadow DOM conventions.
