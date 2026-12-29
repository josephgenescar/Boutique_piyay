# Seller subscriptions and paid promotions

This change adds a verified seller subscription, seller-controlled product affiliate rates, and a paid homepage carousel. It does not change completed orders or their ledger history.

## Rules

- Seller registration remains a one-time 1,000 HTG payment. After payment verification and application approval, the seller receives a three-month trial.
- Sellers already active when the migration runs receive three months from the migration time; they are not charged a second registration fee and do not receive another initial referral credit.
- After the trial, a seller starts each 1,000 HTG monthly MonCash payment manually from the seller dashboard. There is no automatic debit.
- A referring affiliate receives the existing 375 HTG registration credit and 100 HTG for each verified monthly renewal.
- Sellers may choose either affiliate sales for a product or a paid homepage promotion for it. A seller sets the product affiliate rate; product sales have no platform commission.
- A homepage placement costs the seller 500 HTG for 14 days and is paid through the Tranzak API. It does not change or discount the product's sale price or alter its separate flash-sale settings. Only verified, active placements appear in the carousel.
- After a subscription due date, sellers have seven days of grace. After that, products are hidden from public listings and checkout; the seller dashboard remains accessible.

## Safe rollout

1. Back up the Supabase database and test this on a staging project first.
2. Confirm staging already has the vendor application and registration-payment tables, profiles, affiliates, marketplace order/ledger tables, and their existing payment RPCs. The current initial 375 HTG referral flow comes from `supabase-migration-commission-policy-20-10-375.sql`; ensure it is already installed if that flow is in use, but do not rerun it after the monetization migration.
3. This migration has not yet been validated against a live or staging Supabase database. Review it and test it on a staging database backup first; do not apply it to production until the SQL, MonCash flow, and acceptance tests pass. When approved for staging, apply [`supabase-migration-paid-promotions-subscriptions.sql`](./supabase-migration-paid-promotions-subscriptions.sql) once in Supabase SQL Editor. It is transactional; if it errors, stop and resolve the error before deploying the frontend.
4. After the monetization and admin-featured-products migrations, apply [`supabase-migration-fix-promotion-prices-nullable.sql`](./supabase-migration-fix-promotion-prices-nullable.sql). This idempotent compatibility fix allows paid placement records to leave their legacy `original_price` and `promotional_price` fields null; it does not change product prices.
5. Deploy the application after the migrations succeed. The migration creates the public product views required by the updated storefront and checkout.
6. In Netlify, set `TRANZAK_API_KEY` to a test key (`tk_test_...`) or approved live key (`tk_live_...`) and `TRANZAK_WEBHOOK_SECRET` to the website webhook secret. Configure `TRANZAK_BASE_URL` only if a non-default environment is explicitly required. Keep `SUPABASE_SERVICE_ROLE_KEY` and `SITE_ORIGIN` configured server-side. Seller subscription renewals remain MonCash-only. Never put live keys in source code or the browser.
7. On staging, verify a seller trial, a manually initiated 1,000 HTG renewal, the affiliate 100 HTG renewal credit, and a 500 HTG / 14-day promotion through Tranzak. Confirm only signed webhooks or completed, amount-matched reads activate the carousel placement; also test hiding products after the seven-day grace period. Then test checkout with and without a seller-enabled affiliate rate; verify the platform product-sale commission is zero and historical order/ledger rows remain unchanged.

Do not expose a Supabase service-role key in the browser or commit payment credentials.
