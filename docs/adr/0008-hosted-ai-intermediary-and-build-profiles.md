# ADR 0008: Hosted AI Intermediary & Isolated Production/Development Build Profiles

## Status

Accepted

## Context

Previously, [ADR 0004](0004-page-translation-provider-choice.md) and [ADR 0006](0006-streaming-structured-page-translation-and-caption-card.md) assumed users would supply their own Gemini API key in Chrome Extension Settings for direct browser-to-Google requests (`https://generativelanguage.googleapis.com/*`). Requiring a personal API key created a high onboarding barrier, while bundling a maintainer key in a public extension would expose credentials.

## Decision

1. **Duno Hosted AI Intermediary (Production):** Production Chrome Extension builds route AI translation, live-caption enhancement, and summary requests through a minimal Cloudflare Workers Free intermediary (`*.workers.dev`), which holds server-side Gemini credentials as secrets, enforces a shared budget and rate limits, and retains zero submitted text or responses.
2. **Isolated Build Profiles:**
   - `npm run build` (default, `production`): outputs to `dist/` and `release/meeting-live-translation-v<version>.zip` with `__DEV_BUILD__ = false`, removing `https://generativelanguage.googleapis.com/*` from `host_permissions` and stripping direct personal-key runtime paths and manual-key UI.
   - `npm run build:dev` (`development`): outputs to `dist-dev/` and `release/meeting-live-translation-v<version>-dev.zip` with `__DEV_BUILD__ = true`, retaining `https://generativelanguage.googleapis.com/*` and manual key entry for local developer testing.
3. **Preserved Contracts:** Page Translation Mode provider ordering (ADR-0004), `Local Only` / per-site overrides, streaming structured Page Translation (ADR-0006), Mobile PWA, and Safari Userscript remain unchanged.
