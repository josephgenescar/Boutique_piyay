# MonCash checkout through 4Poch

The marketplace checkout offers MonCash only. `create-order` creates the order and its 4Poch payment; the browser redirects to the HTTPS checkout URL returned by 4Poch. The return page does not mark an order paid by itself: `payment-status` and the webhook retrieve the payment from 4Poch and verify the stored ID, amount, currency, and method before the server-only Supabase RPC records payment and ledger entries.

## Required server configuration

Set these variables in Netlify's private environment settings for deployment:

- `FOURPOCH_API_KEY`
- `FOURPOCH_SECRET_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SUPABASE_URL` (optional if using the configured project URL)
- `SITE_ORIGIN` (the public site origin; may contain comma-separated allowed origins)

Never put either 4Poch key or the Supabase service-role key in browser code or send them in chat.

For local Netlify Dev, the project must be linked to the Netlify site and the CLI must be logged in before site environment variables are available. If the keys are scoped to the production context, start the local server with:

```powershell
netlify dev --context production --dir _site --functions netlify/functions --no-open --port 8888
```

Alternatively, copy `.env.example` to `.env` in the repository root, replace the placeholders with the test keys and service-role key, then stop and restart Netlify Dev. The `.env` file is Git-ignored. Do not copy the placeholder values from `.env.example` as real credentials.

Apply `supabase-migration-fourpoch-marketplace-payments.sql` after `supabase-schema-marketplace-ledger.sql` before creating marketplace orders. Configure the 4Poch webhook to call:

`https://<your-site>/.netlify/functions/moncash-webhook`

The webhook is only a notification; the server fetches authoritative payment details from 4Poch before confirming an order.

## Local test

Build the static site and run it through Netlify Dev so the functions are available:

```powershell
bundle exec jekyll build
netlify dev --dir _site --functions netlify/functions --no-open --port 8888
```

Open the Netlify Dev address, add an available product to the cart, and complete checkout. Do not use `jekyll serve` to test `/.netlify/functions/*`; it serves only static files. No live deployment is required for local testing.
