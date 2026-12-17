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
- For caption capture, start at [Meet](src/content-meet/index.ts) or [YouTube](src/content-youtube/index.ts). Both use the [floating overlay](src/content-meet/floating-overlay.ts).
- For release verification, use the [release checklist](docs/release-checklist.md).
