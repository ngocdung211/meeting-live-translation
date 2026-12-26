# Let learners choose the provider order for Page Translation

For the next release, revise the local-first restriction in [ADR-0002](0002-dual-translation-pipeline.md) for Page Translation while retaining its separate low-latency Live Captions pipeline. Learners can prioritize translation quality, speed, or offline privacy by choosing a provider order, with explicit disclosure and consent before remote processing.

| Mode | Provider order |
| --- | --- |
| AI First | Gemini → Google Translate → Local Translator |
| Local First | Local Translator → Gemini → Google Translate |
| Google First | Google Translate → Gemini |
| Local Only | Local Translator |

Preserve existing Local Only choices and keep existing local-first users on Local First. An upgrade alone grants no additional permission to send text remotely. Hover Lookup stays offline, and translating the surrounding sentence requires a separate user action. The result identifies the provider that produced it.

## Consent and site overrides

Ask once when enabling an online mode, naming the providers that may receive text, including fallback providers. A site’s Local Only setting takes precedence over the global mode. It keeps offline dictionary and reading features available, unlike the Site Blacklist.

Option-hover performs an offline lookup. Option-Shift-hover explicitly requests sentence translation under the same permissions as the translation button. When online consent is granted and neither the global mode nor the site override is Local Only, Option-Shift-hover sentence translation prioritizes AI first (`Gemini → Google Translate → Local Translator`). Sentence Analysis uses the offline dictionary. Only a separate request for Sentence Explanation may send text to Gemini for explanation, subject to the same privacy restrictions.

For [v2](https://github.com/ngocdung211/meeting-live-translation/issues/11), Gemini denotes the Google AI stage with only Gemini Flash and Gemma in the configured order. Its five-second budget includes key and model retries. Cancellation stops fallback. Live Captions follow [ADR-0002](0002-dual-translation-pipeline.md). See [ADR-0006](0006-streaming-structured-page-translation-and-caption-card.md) for the streaming structured AI Page Translation pass, two-tier timeout budget, and Caption Surface reuse.
