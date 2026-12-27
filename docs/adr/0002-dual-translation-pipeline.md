# Dual Translation Pipeline: Keep Live Captions Fast, Make Page Translation Local-First

We keep Google Meet and YouTube live captions on the existing low-latency Google Translate + Gemini/Gemma hybrid pipeline, while making webpage and Side Panel translation (F07) strictly local-first via Chrome's built-in `Translator` API with explicit opt-in fallback to Gemini (reusing the user's configured API key) and zero implicit remote transmission. Chrome `Translator` runs in a capability-tested extension document context: the Side Panel when open (or to provide a visible user gesture for `'downloadable'` language packs), and an `offscreen` document when the model is already `'available'` and the Side Panel is closed.

## Considered Options

- **Replacing live-caption translation with Chrome's `Translator` API**: Rejected because streaming caption latency and the existing Gemini context-refinement workflow are already tuned and working.
- **Sending webpage selections to Google Translate by default**: Rejected because it violates local-first privacy for arbitrary webpage text.

## Consequences

- Requires adding the `offscreen` permission to `manifest.json` and displaying clear UI labeling of the active provider on every webpage translation result.
- Existing live-caption behavior remains isolated and regression-free.
