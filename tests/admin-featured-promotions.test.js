const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('admin featured migration keeps free placements isolated from paid sellers', () => {
  const migration = fs.readFileSync(
    'supabase-migration-admin-featured-products.sql',
    'utf8'
  );

  assert.match(migration, /IF NOT public\.is_boutique_admin\(\)/);
  assert.match(migration, /payment_provider = 'admin'/);
  assert.match(migration, /expected_amount = 0/);
  assert.match(migration, /pg_catalog\.now\(\) \+ interval '14 days'/);
  assert.match(migration, /NEW\.payment_provider <> 'admin'/);
  assert.doesNotMatch(migration, /INSERT INTO public\.ledger_entries/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.admin_set_product_featured/);
});

test('active homepage promotion function includes free admin-sponsored rows', () => {
  const adminMigration = fs.readFileSync(
    'supabase-migration-admin-featured-products.sql',
    'utf8'
  );

  assert.match(adminMigration, /WHERE promotion\.status IN \('paid', 'sponsored'\)/);
  assert.match(adminMigration, /GRANT EXECUTE ON FUNCTION public\.get_active_paid_promotional_products\(\) TO anon, authenticated/);
});

test('security advisor repair backs public catalog views with restricted definer functions', () => {
  const migration = fs.readFileSync(
    'supabase-migration-fix-security-definer-views.sql',
    'utf8'
  );

  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.get_marketplace_public_products\(\)/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.get_active_paid_promotional_products\(\)/);
  assert.match(migration, /SECURITY DEFINER/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_marketplace_public_products\(\) TO anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_active_paid_promotional_products\(\) TO anon, authenticated/);
  assert.match(migration, /WITH \(security_invoker = true\) AS SELECT %s FROM public\.get_marketplace_public_products\(\) AS source/);
  assert.match(migration, /WITH \(security_invoker = true\) AS SELECT %s FROM public\.get_active_paid_promotional_products\(\) AS source/);
  assert.doesNotMatch(migration, /INSERT INTO public\.|UPDATE public\.|DELETE FROM public\./);
});

test('Tranzak seller promotions use a separate amount-constraint repair without changing rows', () => {
  const migration = fs.readFileSync(
    'supabase-migration-fix-tranzak-promotion-amount-check.sql',
    'utf8'
  );

  assert.match(migration, /DROP CONSTRAINT IF EXISTS product_promotions_expected_amount_check/);
  assert.match(migration, /payment_provider IN \('moncash', '4poch', 'tranzak'\)/);
  assert.match(migration, /payment_provider = 'admin' AND expected_amount = 0/);
  assert.match(migration, /expected_amount = 500/);
  assert.match(migration, /\) NOT VALID;/);
  assert.doesNotMatch(migration, /UPDATE public\.product_promotions|DELETE FROM public\.product_promotions/);
});

test('homepage promotion cards consume the public active-promotion function fields', () => {
  const homepage = fs.readFileSync('index.html', 'utf8');

  assert.match(homepage, /supabaseHome\.rpc\('get_active_paid_promotional_products'\)/);
  assert.match(homepage, /product\.product_id && product\.image_url && product\.title/);
  assert.match(homepage, /product\.promotional_price \?\? product\.original_price/);
  assert.match(homepage, /data-paid-promo-slot/);
  assert.match(homepage, /rotatePaidPromoSlot\(slotIndex\)/);
});
