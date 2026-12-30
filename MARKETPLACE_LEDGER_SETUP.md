# Marketplace Payment and Ledger Setup

## Deployment

1. Apply `supabase-schema.sql` to the intended Supabase project if it has not already been applied.
2. Apply `supabase-schema-profile-rls-recursion-fix.sql` before the ledger migration. It replaces recursive admin RLS checks and removes unrestricted profile insert/update policies without disabling RLS.
3. Apply `supabase-schema-vendor-applications.sql`. Its auth signup trigger creates the profile and affiliate record from the selected signup role; without it, affiliate accounts will not be linked to their dashboard.
4. Apply `supabase-schema-marketplace-ledger.sql` in the same project's SQL editor. It creates the ledger tables, RLS policies, private `payment-proofs` storage bucket, security-definer RPCs, and the hourly `pg_cron` job.
5. Apply `supabase-migration-order-delivery-review.sql`, then `supabase-migration-public-seller-profiles-security.sql`. The first creates the private delivery-proof workflow and replaces direct public profile reads with an allowlisted seller-profile view; the second replaces that view with an RLS-protected public seller projection, avoiding a SECURITY DEFINER view. Do this before deploying the matching Netlify function and dashboard changes.
6. Apply `supabase-migration-vendor-zone-sync.sql`. It copies a vendor application's commune/zone into the seller profile when the profile is blank or only says Haiti, and backfills existing applications without overwriting a zone already entered by the seller.
7. Apply `supabase-schema-affiliate-program.sql` after the vendor application and marketplace ledger schemas.
8. Apply `supabase-migration-commission-policy-20-10-375.sql` only if it has not already been applied. It installs the existing verified-registration referral credit. Do not apply it again after the monetization migration below.
9. Apply `supabase-migration-paid-promotions-subscriptions.sql` after the affiliate, vendor-registration, and ledger schemas/migrations. It preserves historical orders and ledger rows, sets future product-sale platform commission to 0%, and lets sellers choose each product's affiliate rate. It also adds the three-month trial and paid 14-day homepage promotions.
10. Apply `supabase-migration-fix-security-definer-views.sql`, then `supabase-migration-admin-featured-products.sql`. The second migration adds an admin-only, free 14-day featured placement for eligible products. It records this as a sponsored placement (not a customer payment or ledger revenue). Admins can manage it from **Tout Pwodwi** in `/admin-stats.html`.
11. Apply `supabase-schema-affiliate-clicks.sql` after the affiliate and ledger schemas. It enables unique browser-profile visitor counts without storing raw IP addresses.
12. For an existing installation or affiliate accounts missing their referral record, apply `supabase-migration-affiliate-dashboard-provisioning.sql`. It backfills existing affiliate profiles and ensures future affiliate profiles receive a referral record.
13. In Netlify, set `SUPABASE_URL` to that exact project URL, `SUPABASE_SERVICE_ROLE_KEY` to that project's service-role key, `GROQ_API_KEY` for general AI answers, and `SITE_ORIGIN` to the deployed site origin (comma-separated if more than one origin is needed). Keep every key server-side only, then redeploy the functions.
14. Sign in at `/admin-stats.html`, open the **Peman & Ledger** tab, and configure platform MonCash/NatCash numbers or QR image URLs, expiry hours, refund hold days, and minimum payout. Product commission controls no longer apply to new orders. The legacy `/admin/finance.html` URL redirects to that tab.
15. The hourly job is named `marketplace-ledger-hourly`. For an immediate test, an authorized database administrator can run `SELECT public.run_marketplace_ledger_jobs();`.

For an already installed database, confirm the vendor registration, affiliate, and ledger schemas are present. If the monetization migration has not yet been applied, apply `supabase-migration-paid-promotions-subscriptions.sql` once; then apply `supabase-migration-fix-security-definer-views.sql` and `supabase-migration-admin-featured-products.sql`. The referenced `supabase-migration-commission-split-45-30.sql` does not exist in this repository. Do not rerun `supabase-migration-commission-policy-20-10-375.sql` after the monetization migration because it would replace the new product allocation function.

The admin orders tab can archive all orders, including pending and approved ones, from its active list. Archiving preserves the order, payment, and append-only ledger records; it does not erase financial history. The RPC and archive columns are installed by `supabase-schema-marketplace-ledger.sql`.

## Production reset and Tranzak go-live

Before requesting live Tranzak access:

1. Confirm every production test order and payment record is known and intentional. Test/sandbox data is not distinguished reliably from live numeric transaction IDs in existing rows, so do not delete order or ledger records without a specific audit review.
2. Run `supabase-production-reset-test-notifications.sql` once only when it is time to clear test notification records. The script deletes only test notification types, test event keys, notification delivery logs for those test events, and WhatsApp test-message logs. It does not delete users, sellers, products, real orders, real payments, ledger rows, or push subscriptions.
3. In Tranzak, keep Test mode for sandbox work. Use `tk_test_...` only in Netlify Test environment variables. No live key should be placed in source code or pasted into chat.
4. Use the Tranzak dashboard owner approval flow to go live. Configure the public webhook to `https://<production-domain>/.netlify/functions/tranzak-webhook` and the customer return URL to `https://<production-domain>/merci.html`. Set `TRANZAK_API_KEY` plus `TRANZAK_WEBHOOK_SECRET` to live values only after approval.
5. Redeploy Netlify after environment-variable changes. Verify MonCash and NatCash in production with a small real payment, then confirm the webhook, ledger, and order state.

## Tranzak Payment Deployment

1. Create a test website and API key in the Tranzak developer dashboard. Configure the public webhook URL as `https://<site-domain>/.netlify/functions/tranzak-webhook`.
2. In Netlify private environment variables, set `TRANZAK_API_KEY` to a `tk_test_...` key and `TRANZAK_WEBHOOK_SECRET` to the test webhook secret. Set `TRANZAK_BASE_URL=https://tranzak.co` only if the project needs an explicit base URL.
3. Apply `supabase-migration-tranzak-marketplace-payments.sql` once in Supabase SQL Editor. It creates the Tranzak order-confirmation RPC while preserving existing 4Poch and MonCash compatibility.
4. Redeploy Netlify after changing private environment variables. Treat a browser redirect as pending; only a signed webhook or a completed Tranzak payment read is proof of payment.

## Money Rules

- Amounts are HTG `numeric(12,2)`. PostgreSQL `round(numeric, 2)` rounds half away from zero.
- The platform product-sale commission is 0%. An affiliate-enabled product uses the seller-selected rate (from 0 to 100%); this amount is deducted from the seller's proceeds. Without an affiliate, the seller receives the full product amount.
- Product price and seller-selected affiliate rate are read from the database when the order is created and snapshotted on each `order_items` row. Historical order and ledger amounts are not recalculated.
- For each item: `line_total = supplier_net + affiliate_amount`; platform product commission is zero. A product cannot use affiliate sales and a paid homepage promotion at the same time.
- A new approved seller receives a three-month trial after the verified one-time 1,000 HTG registration payment. Renewals are manual 1,000 HTG monthly MonCash payments; a referring affiliate receives 100 HTG for each verified renewal. A homepage promotion costs 500 HTG for 14 days.
- Ledger rows are append-only. Current pending/available/paid/reversed state is derived from append-only ledger events. Refunds add exact opposite entries and mark the source entries reversed.
- A payout request reserves available balance immediately. The database locks the supplier or affiliate row, checks the ledger balance and configured minimum, writes paired ledger entries, and audits the request in one transaction.
- Checkout retries reuse a UUID idempotency key; changing the cart under the same key is rejected. Resubmitting the same transaction ID for the same order is idempotent.

## Manual Acceptance Test

1. Create or use two active sellers, a referring affiliate, and approved products with known prices and sufficient stock. Enable affiliate sales at a chosen rate (for example 30%) on one product; leave another product without affiliate sales.
2. In admin finance settings, set a test MonCash number and optionally a QR URL. Confirm a 100 HTG product allocates 70 HTG to the seller and 30 HTG to the affiliate at a 30% seller-selected rate; without referral, the seller receives all 100 HTG. Confirm platform product commission is 0%. For a quick release test, temporarily set the refund hold to 0 days and minimum payout to a small test amount.
3. Open checkout with one item from each supplier, choose MonCash, and submit. Confirm the displayed total comes from the server, the `BP-...` reference is shown, and no client price or commission is sent in the create-order request.
4. Submit a transaction ID and a valid optional image. Confirm the order becomes `pending_verification`, and try that same transaction ID on another order; the second submission must fail.
5. In the admin dashboard's **Peman & Ledger** tab, verify the transaction in the Boutique Piyay account, then confirm. Check the order-tracking **Separasyon lajan** details and ledger report. For 100 and 200 HTG products with a 30% seller-selected affiliate rate, the expected snapshots are seller net 70 and 140 HTG, affiliate commission 30 and 60 HTG, and platform product commission 0 HTG. Without affiliate attribution, the seller receives the full item amount. The signed entries for each item sum to zero. This is accounting allocation, not an automatic external transfer; seller and affiliate payouts still require admin review and payment.
6. In the supplier dashboards, each supplier should see only their own items. Mark each paid order as shipped, then sign in as the customer and confirm receipt. A COD order can ship before collection, but remains uncredited until admin confirms the cash reached the platform.
7. Run `SELECT public.run_marketplace_ledger_jobs();` in the Supabase SQL editor. Supplier and affiliate credits should move to available after the configured hold. Request a payout at or below available balance; request more than available and confirm it is rejected. In the **Peman & Ledger** tab, verify vendor and affiliate totals separately, inspect the requester's identity, earnings source, destination, and balances, approve the request, then mark it paid with a payment reference. Confirm the history records the payment and total paid out increases.
8. Use the admin refund action on a paid order. Confirm new reversal ledger rows exist, original rows remain intact, supplier/affiliate balances and net report totals reverse, and audit entries are present.
9. In the **Peman & Ledger** tab, filter the report by date and payment method, export CSV, and compare sales, platform product commission (zero for new orders), affiliate commission, seller due, registration revenue, subscription revenue, homepage-promotion revenue, and paid payouts against ledger entries.
10. As supplier A, request supplier B's balance, items, or payout history through the API; it must return only supplier A's data. Try direct browser inserts/updates to `orders`, `order_items`, `ledger_entries`, and `payout_requests`; they must be denied. Tamper with checkout JSON to include price, commission, or balance fields; those fields must have no effect.
11. Run `node --test tests/marketplace-money-security.test.js`. Run `supabase/tests/marketplace-ledger-security.sql` in Supabase SQL Editor; it must finish without raising an exception.
12. Open an affiliate referral link in a fresh browser profile and confirm its visitor count increases. Reopen the same link from that profile and confirm it is still counted once; open it from another profile and confirm the count increases again.
13. Register an affiliate and verify `profiles.role = 'affiliate'` and an `affiliates.user_id` row for the same user. Sign in with an affiliate redirect parameter and confirm the affiliate dashboard still opens. Confirm an affiliate is redirected away from `/dashboard.html` and an active seller is redirected away from `/affiliate-dashboard.html` to the seller dashboard.
14. As a seller, mark an eligible order shipped and upload a delivery photo/receipt. Confirm it is private and appears only to admins as a short-lived signed link. Reject it with a reason and confirm the seller can resubmit; then approve a proof and confirm the order becomes delivered with `delivered_at` set. Confirm the seller cannot call the status endpoint to mark the order delivered directly.
15. As anon and as a normal authenticated user, query `profiles` for an active seller and confirm no row is returned unless it is the user's own profile. Confirm public storefront, product, cart, and shop pages still load seller details through `public_seller_profiles`, which must not expose role, points, or wallet balance.
16. On staging, verify a newly approved seller has a three-month trial; confirm a manually verified 1,000 HTG renewal extends it by one month and credits 100 HTG to its referring affiliate. Pay 500 HTG for a promotion and confirm it is listed for 14 days, displays the seller-set promotional price, and cannot be enabled on an affiliate-enabled product.

For an expiry test, create an unpaid order and set `payment_expiry_hours` to 1, then run the scheduled job after its `expires_at`; verify its status becomes `expired` and reserved stock is restored.