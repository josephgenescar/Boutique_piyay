# Seller subscriptions and paid promotions

This change adds a verified seller subscription, seller-controlled product affiliate rates, and a paid homepage carousel. It does not change completed orders or their ledger history.

## Rules

- Seller registration remains a one-time 1,000 HTG payment. After payment verification and application approval, the seller receives a three-month trial.
- Sellers already active when the migration runs receive three months from the migration time; they are not charged a second registration fee and do not receive another initial referral credit.
- After the trial, a seller starts each 1,000 HTG monthly MonCash payment manually from the seller dashboard. There is no automatic debit.
- A referring affiliate receives the existing 375 HTG registration credit and 100 HTG for each verified monthly renewal.
- Sellers may choose either affiliate sales for a product or a paid homepage promotion for it. A seller sets the product affiliate rate; product sales have no platform commission.
- For new MonCash/NatCash product sales, the configured Tranzak collection fee is deducted from the seller share after the seller-set affiliate commission. The checkout total paid by the customer does not change. The seller dashboard shows an estimated fee and net sale amount before setting the price; admin order tracking shows the recorded fee and allocation.
- Seller and affiliate withdrawal requests are entered as gross amounts. The fee is deducted from that amount, and the estimated net amount is shown before the request and in admin. The seller bears the fee on seller withdrawals; the affiliate bears the fee on affiliate withdrawals. Unknown payout methods do not receive a fabricated fee estimate.
- Initial configured fee rates are 4.5% for Tranzak collection, 4% for MonCash withdrawal, and 3% for NatCash withdrawal. Admin can update the rates under payment settings. Each new order item and payout request stores the rate and fee snapshot used; historical sales and payouts are not recalculated.
- A homepage placement costs the seller 500 HTG for 14 days and is paid through the Tranzak API. It does not change or discount the product's sale price or alter its separate flash-sale settings. Only verified, active placements appear in the carousel.
- After a subscription due date, sellers have seven days of grace. After that, products are hidden from public listings and checkout; the seller dashboard remains accessible.

## Safe rollout

1. Back up the Supabase database and test this on a staging project first.
2. Confirm staging already has the vendor application and registration-payment tables, profiles, affiliates, marketplace order/ledger tables, and their existing payment RPCs. The current initial 375 HTG referral flow comes from `supabase-migration-commission-policy-20-10-375.sql`; ensure it is already installed if that flow is in use, but do not rerun it after the monetization migration.
3. This migration has not yet been validated against a live or staging Supabase database. Review it and test it on a staging database backup first; do not apply it to production until the SQL, MonCash flow, and acceptance tests pass. When approved for staging, apply [`supabase-migration-paid-promotions-subscriptions.sql`](./supabase-migration-paid-promotions-subscriptions.sql) once in Supabase SQL Editor. It is transactional; if it errors, stop and resolve the error before deploying the frontend.
4. After the monetization migration, apply [`supabase-migration-tranzak-fee-transparency.sql`](./supabase-migration-tranzak-fee-transparency.sql). It snapshots collection fees on new sales and withdrawal fees on new payout requests; it does not rewrite existing ledger history.
5. After the admin-featured-products migration, apply [`supabase-migration-fix-promotion-prices-nullable.sql`](./supabase-migration-fix-promotion-prices-nullable.sql). This idempotent compatibility fix lets paid placement records leave legacy `original_price` and `promotional_price` fields null; it does not change product prices.
6. Apply [`supabase-migration-archive-ordered-products.sql`](./supabase-migration-archive-ordered-products.sql) before deploying the seller dashboard update. It adds an archive timestamp so products referenced by orders can be hidden from the shop without deleting order history.
7. Deploy the application only after the required migrations succeed. The monetization migration creates public product views required by the storefront and checkout.
8. In Netlify, set `TRANZAK_API_KEY` to a test key (`tk_test_...`) or approved live key (`tk_live_...`) and `TRANZAK_WEBHOOK_SECRET` to the website webhook secret. Configure `TRANZAK_BASE_URL` only if a non-default environment is explicitly required. Keep `SUPABASE_SERVICE_ROLE_KEY` and `SITE_ORIGIN` configured server-side. Seller subscription renewals remain MonCash-only. Never put live keys in source code or the browser.
9. On staging, verify a seller trial, a manually initiated 1,000 HTG renewal, the affiliate 100 HTG renewal credit, and a 500 HTG / 14-day promotion through Tranzak. Confirm only signed webhooks or completed, amount-matched reads activate the carousel placement; also test hiding products after the seven-day grace period. Then test a 500 HTG checkout with and without a seller-enabled affiliate rate, and confirm the 4.5% collection fee is deducted from the seller share without changing the affiliate commission or customer total. Test MonCash and NatCash payout previews and confirm the admin sends the displayed net amount. Verify historical order/ledger rows remain unchanged.

Do not expose a Supabase service-role key in the browser or commit payment credentials.
