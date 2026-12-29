# Duno hosted translation release checks

**No deployment has been verified.** A maintainer must confirm service eligibility, available project quota, platform limits and cost before authorizing a deployment. Google's [Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms) state that the service is for developers building for professional or business purposes, not consumer use; users must be 18 or older, and API clients may not be directed to or likely to be accessed by under-18s. Only Paid Services may be offered to users in the EEA, UK or Switzerland. This makes public consumer/student distribution a release blocker until the product audience and service contract are demonstrably eligible. Under unpaid service, Google may use submitted content and responses to improve products and human reviewers may process them. Never submit sensitive, confidential or personal information.

## Local checks

Run `npm run check:full` and `node scripts/verify-release.mjs`. For the isolated Worker integration check, install Miniflare outside the checkout and pass its package directory.

```sh
qa_dir=$(mktemp -d)
npm install --prefix "$qa_dir" miniflare@4.20260730.0
node scripts/qa-worker-local.mjs "$qa_dir"
node scripts/qa-worker-local.mjs "$qa_dir" --faults
```

The script intercepts every upstream call. It exercises local workerd and the SQLite Durable Object with synthetic requests and reduced caps. Never run failure injection, concurrency or quota exhaustion against a live service.

## Classifying HTTP 502

This candidate sets `X-Duno-Failure` on Worker-generated 502 responses. The field contains one fixed category. It requires no log collection. During an authorized smoke check retain only the category, status and elapsed time. Do not save a network trace or any request or response content.

| Category | Meaning |
| --- | --- |
| `http` | The provider returned an unsuccessful HTTP status after any permitted retry. HTTP 429 is handled separately. |
| `transport` | The request failed before receiving a response. |
| `empty` | No visible candidate text was available. |
| `invalid` | Response decoding or translation extraction failed. |
| `truncated` | The provider reported its output token limit. The incomplete result is discarded. |
| `stopped` | A prompt block or another nonstandard finish prevented a complete result. |

An absent field is inconclusive. An earlier build or another layer may have returned the error. The simulator uses synthetic fixtures only. These categories cannot establish the cause of a historical incident.

## Configuration for review

- [Worker configuration](../wrangler.toml) binds SHARED_QUOTA to [SharedQuota](../src/worker/quota.ts). The production handler fails closed with HTTP 503 if this binding is missing or unavailable. Check SQLite migration support, storage, alarms and billing eligibility before deployment.
- Set server secrets through the authorized platform secret store only. The Worker accepts GEMINI_API_KEY or a comma-separated GEMINI_API_KEYS pool. Keys on one project share quota. Rotation cannot increase the project allowance.
- The configured caps of 10 requests per IP and installation per minute, 15 upstream attempts per minute and 1,500 per Pacific calendar day are local policy. Confirm actual Gemini project limits separately. The installation marker is client-supplied and resettable. IP and global caps still apply. These controls do not authenticate users.
- Build with `DUNO_WORKER_ORIGIN=https://YOUR-SERVICE.YOUR-SUBDOMAIN.workers.dev npm run build` after replacing the placeholder with the verified lowercase public origin. The configured build restricts Worker host permission to that origin. Unconfigured production builds request no Worker host permission and ignore any URL left in local settings by an earlier version. Never insert a key in the client build.
- A bounded authorized smoke check uses public text via the extension, which posts to `/v1/ai/translate`. Check status and timing only. Confirm consent, revoke, Local Only and provider fallback before considering release. Do not retain payloads, headers or identifiers.
