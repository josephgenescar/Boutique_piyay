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

test('homepage promotion cards use the live public view price columns', () => {
  const homepage = fs.readFileSync('index.html', 'utf8');

  assert.match(
    homepage,
    /\.select\('promotion_id,product_id,seller_id,title,image_url,shop_name,stock,original_price,promotional_price,paid_at,expires_at'\)/
  );
  assert.match(
    homepage,
    /while \(!paidPromoProducts\.length && completedPage\.length < pageSize\)/,
  );
  assert.doesNotMatch(homepage, /stock,product_price/);
});
