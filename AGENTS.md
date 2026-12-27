## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues (`ngocdung211/meeting-live-translation`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

### Project navigation

- For runtime flows and module ownership, see [architecture](docs/architecture.md).
- For shared styles and per-view switches, see [ADR 0005](docs/adr/0005-shared-reading-preferences.md).
- For caption capture on Meeting Platforms (Google Meet, Teams Web, Zoom Web Client), start at [MeetingCaptionAdapter](src/content-meet/meeting-caption-adapter.ts) and the [caption platform registry](src/shared/caption-platforms.ts); for YouTube, start at [YouTube](src/content-youtube/index.ts). All reuse the [floating overlay](src/content-meet/floating-overlay.ts).
- For Side Panel settings UI, search, live preview, and domain lists, see [settings-view](src/sidepanel/settings-view.ts).
- For standalone mobile targets, see [Mobile PWA](src/mobile/index.ts) (`build:mobile`) and [iOS Safari Userscript](src/userscript/index.ts) (`build:userscript`).
- For judgement-call review standards, see [CODING_STANDARDS.md](CODING_STANDARDS.md).
- For release verification, use the [release checklist](docs/release-checklist.md).
