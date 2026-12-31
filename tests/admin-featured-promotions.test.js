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

test('homepage promotion view includes active admin-sponsored rows and can be repaired separately', () => {
  const paidMigration = fs.readFileSync(
    'supabase-migration-paid-promotions-subscriptions.sql',
    'utf8'
  );
  const repair = fs.readFileSync(
    'supabase-migration-fix-admin-featured-view.sql',
    'utf8'
  );

  assert.match(paidMigration, /WHERE promotion\.status IN \('paid', 'sponsored'\)/);
  assert.doesNotMatch(paidMigration, /AND promotion\.paid_at IS NOT NULL/);
  assert.match(repair, /CREATE OR REPLACE VIEW public\.active_paid_promotional_products/);
  assert.match(repair, /FROM public\.get_active_paid_promotional_products\(\) AS source/);
  assert.doesNotMatch(repair, /UPDATE public\.product_promotions|ALTER TABLE public\.product_promotions/);
});

test('homepage promotion cards use the live public view price columns', () => {
  const homepage = fs.readFileSync('index.html', 'utf8');

  assert.match(
    homepage,
    /\.select\('promotion_id,product_id,seller_id,title,image_url,shop_name,stock,original_price,promotional_price,paid_at,expires_at'\)/
  );
  assert.match(homepage, /data-paid-promo-slot/);
  assert.match(homepage, /rotatePaidPromoSlot\(slotIndex\)/);
  assert.doesNotMatch(homepage, /stock,product_price/);
});
