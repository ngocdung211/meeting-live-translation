# Stream structured AI Page Translation and reuse Translation Card on Caption Surfaces

Revise the [ADR-0004](0004-page-translation-provider-choice.md) boundary that limited AI **Page Translation** to plain translation inside a single 5-second non-streaming request and separated all explanation into a second **Sentence Explanation** call. When AI translates a short passage (≤ 300 Unicode characters, with an opt-out toggle in Settings), stream a single structured response returning natural Vietnamese translation first, followed by 2–3 highlighted difficult vocabulary items and optional implied meaning (`Hàm ý`). Use a two-tier timeout budget: 5 seconds for first translation output (falling back to Google Translate if exceeded) and 12 seconds total once streaming begins (retaining an already-streamed translation if the tail is cut off).

Keep [ADR-0004](0004-page-translation-provider-choice.md)'s provider order and security boundary intact: online consent (`pageOnlineConsent`) remains editable only in the **Side Panel** (moved directly beneath **Page Translation Mode**), while the **Translation Card** surfaces a one-shot AI retry (when consent was not revoked) plus a direct jump to **Side Panel** settings whenever **Local Translator** is used.

Reuse the **Translation Card** inside `FloatingSubtitleOverlay` via the sentence shortcut (`Option/Alt + Shift` or `Ctrl + Shift`) across Google Meet, Microsoft Teams Web, Zoom Web Client, YouTube, and Picture-in-Picture, merging meeting context with **Page Translation Context** under the same `ai_first` consent and site-override rules. This keeps **Live Captions** fast and free on Google Translate while enabling on-demand AI study on hard utterances.

## Considered Options

- **Keep translation and explanation as two separate AI requests (ADR-0004 original)**: Doubles API quota/RPM consumption and hides vocabulary and nuance behind an extra click.
- **Single non-streaming JSON call**: Forces learners to wait 2–5 seconds before seeing any translation and frequently hits the 5-second timeout on Gemma 4 31B.
- **Allow one-click persistent consent mutation inside the webpage Translation Card**: Expands the trust boundary so webpage content scripts can toggle persistent outbound data permissions.

## Consequences

- Streaming markers need a resilient fallback parser so malformed output still displays as plain translation.
- **Translation Cache** stores structured entries keyed by the study-notes toggle and a hash of the effective context (**Page Translation Context**, plus meeting context on **Caption Surfaces**); **Translation History** and clipboard copy remain plain translation text.
- `PRIVACY_POLICY.md` must disclose **Page Translation Context**, inline study notes, and **Caption Surface** on-demand AI translation.
