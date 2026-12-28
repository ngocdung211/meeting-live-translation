# Duno AI Worker — Free-Tier Deployment & Release Verification

This guide documents the repeatable, zero-cost deployment and release verification procedure for the Duno serverless AI translation Worker (`src/worker/index.ts`) on **Cloudflare Workers Free**.

## 1. Free-Tier Limits & Quota Behavior

- **Cloudflare Workers Free**: 100,000 requests/day, 10 ms CPU time per invocation, no paid dependencies (no Durable Objects, no paid KV, no automatic paid-tier upgrade).
- **Gemini API Free Tier**: Rate limits (RPM, RPD, TPM) are enforced **per Google Cloud project**, not per API key. Multiple keys in the same project share the same project quota.
- **Conservative Worker Defaults** (configured in `wrangler.toml` `[vars]`):
  - `DAILY_QUOTA_LIMIT = "1500"`
  - `MINUTE_QUOTA_LIMIT = "15"`
  - `IP_MINUTE_LIMIT = "10"`
- **Exhaustion Behavior**: When the Worker's shared quota or Gemini's project quota (`429`) is exhausted, the Worker returns a bounded `429` / unavailable response without retrying `429`s, and the extension gracefully falls back to the next authorized provider (Google Translate or Local Translator).

## 2. Secure Provisioning & Deployment

> **Never** commit real Gemini API keys to the repository, `wrangler.toml`, client bundles, logs, or release ZIPs.

1. Authenticate with Cloudflare:
   ```bash
   npx wrangler login
   ```
2. Provision production Gemini API keys as a Worker secret (comma-separated if using a pool):
   ```bash
   npx wrangler secret put GEMINI_API_KEYS
   ```
3. Deploy the Worker:
   ```bash
   npx wrangler deploy
   ```
4. Record the deployed `*.workers.dev` URL and ensure the production extension build targets that verified URL.

## 3. Deployed-Endpoint Smoke Test

After deploying, run a small, non-sensitive smoke test against the deployed endpoint:

```bash
curl -sS -X POST "https://<your-worker-subdomain>.workers.dev/api/translate" \
  -H "Content-Type: application/json" \
  -d '{"text":"你好","targetLang":"vi","model":"gemini-2.5-flash"}'
```

Verify:
- Returns HTTP 200 with a valid translation payload and no secret leakage.
- Sending requests beyond `IP_MINUTE_LIMIT` returns HTTP 429, confirming rate-limit fallback.

## 4. Release Verification

Run the automated checks and release artifact verifier before packaging for Chrome Web Store:

```bash
npm run check
node scripts/verify-release.mjs
npm run test:e2e
```
