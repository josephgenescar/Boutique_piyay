# Tranzak HTG sandbox and legacy provider checkout

The marketplace checkout creates a server-priced order through `netlify/functions/create-order.js`, then the server creates a 4Poch HTG payment. The browser only receives `checkout_url` and redirects to it. The external gateway request uses `payment_method: "4poch_htg"`; the app keeps its existing internal `moncash` payment record for compatibility with its order and ledger schema.

An order is marked paid only after either:

- the signed webhook at `/.netlify/functions/moncash-webhook` is accepted, after which the server fetches the payment from 4Poch and checks its status, amount, currency, method, and saved payment ID; or
- the return page calls `payment-status`, which performs the same authoritative GET check.

The webhook signature is HMAC-SHA256 of the JSON payload with the `signature` property excluded; that property contains the resulting hex digest. Signature comparison is constant-time. A redirect to the return page does not itself confirm payment.

## Environment variables

Set these only in the server environment:

- `POCH_API_KEY` — use a key beginning with `test_gw_` for sandbox.
- `POCH_SECRET_KEY` — pair it with the `test_sk_` secret from the same sandbox.
- `SUPABASE_SERVICE_ROLE_KEY` — server-only Supabase service role key.
- `SUPABASE_URL` — optional if using the configured project URL.
- `SITE_ORIGIN` — public site origin; may contain comma-separated allowed origins.

For local development, copy `.env.example` to `.env` in the repository root and replace the placeholders with your test gateway keys and Supabase service role key. `.env` is Git-ignored. Restart Netlify Dev after changing it. Never place either 4Poch key or the Supabase service-role key in browser code or send them in chat.

For Netlify deployment, add the same variables under the site's private environment-variable settings, selecting sandbox keys and sandbox mode in the 4Poch Gateway settings. Do not mix test and live keys. The function also rejects mismatched key prefixes.

## Test API credentials

Before testing a payment, verify the keys with this PowerShell command:

```powershell
curl.exe -sS "https://4poch.com/api/gateway/v1/methods" `
  -H "X-API-Key: $env:POCH_API_KEY" `
  -H "X-Secret-Key: $env:POCH_SECRET_KEY" `
  -H "Accept: application/json"
```

Both headers are required. The endpoint must include `/api/`. A 401 response means to check, in order: both headers are present; their exact names are `X-API-Key` and `X-Secret-Key`; no spaces remain in the values; both keys are from the same test or live pair; the URL includes `/api/`; sandbox mode is enabled in the Gateway settings.

## Webhook and database setup

Configure the 4Poch webhook URL as:

`https://<your-site>/.netlify/functions/moncash-webhook`

Apply `supabase-migration-fourpoch-marketplace-payments.sql` after `supabase-schema-marketplace-ledger.sql` before creating marketplace orders.

## Local test

Build the static site and run it through Netlify Dev so the functions are available:

```powershell
bundle exec jekyll build
netlify dev --dir _site --functions netlify/functions --no-open --port 8888
```

Open the Netlify Dev address, add an available product to the cart, and complete checkout. The checkout uses `4poch_htg`; sandbox payments auto-complete without moving real money. Do not use `jekyll serve` to test `/.netlify/functions/*`; it serves only static files.
