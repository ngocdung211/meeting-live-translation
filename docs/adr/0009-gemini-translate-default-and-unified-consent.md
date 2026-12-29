# Default to Gemini Translate with Unified Online Consent and Streamlined Side Panel

We shift the default **Page Translation Mode** from `Local First` (`auto_local`) to **Gemini Translate** (`ai_first`) while keeping `optional_host_permissions` (`http://*/*`, `https://*/*`) unchanged for fast Chrome Web Store review. To remove onboarding friction without sending text silently, we consolidate the three separate remote consent flags (`captionOnlineConsent`, `pageOnlineConsent`, `pageHostedConsent`) into a single **Online Translation Consent** opt-in: shown prominently at the top of the **Side Panel** until granted, then moved beneath Settings; also grantable directly inside the closed Shadow DOM **Translation Card** via a trusted user click (`event.isTrusted`) paired with an inline privacy disclosure. Inline study notes (key vocabulary and implied meaning) and the local IndexedDB **Translation Cache** are enabled by default without toggle checkboxes (retaining a Clear Cache button), and the standalone **Side Panel** Dictionary tab is removed.

## Considered Options

- **Keep `auto_local` default and fall back silently when unconsented (ADR 0004/0006)**: Caused fresh installs to hit Chrome's on-device language pack download error (requiring a manual Side Panel click) instead of presenting the Gemini Translate consent action.
- **Request `<all_urls>` / blanket `host_permissions` at install time**: Rejected to keep Chrome Web Store review fast and avoid broad install-time permission warnings; users grant access via `optional_host_permissions` guided by the 5-step onboarding page (`guide.html`).
- **Keep consent mutation strictly inside Side Panel (ADR 0006)**: Forced learners out of their reading flow; keeping the **Translation Card** inside a closed Shadow DOM and gating mutations on `event.isTrusted` preserves the trust boundary while reducing friction.
- **Keep separate Dictionary tab and study/cache checkboxes**: Added UI clutter for rarely toggled controls; offline dictionary data continues powering **Hover Lookup**, **Selection Lookup**, **Reading Mode**, and Vocabulary saving.

## Consequences

- Unconsented requests in `ai_first` or `google_first` return `CONSENT_REQUIRED` instead of falling back to `local_translator`, ensuring the on-device language pack download prompt only appears when learners explicitly choose `Local First` or `Local Only`.
- Granting **Online Translation Consent** persists `pageConsentOrigin` / `captionConsentOrigin` alongside the boolean flags so `runtimeSettings()` origin checks remain intact, and any existing explicit `local_only` setting is preserved on upgrade.
- UI terminology standardizes on **Gemini Translate** (Vietnamese/English) and **Gemini 翻譯** (Traditional Chinese); `Duno` is reserved for product identity and privacy disclosure text.
