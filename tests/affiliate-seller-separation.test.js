const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('admin shop controls exclude affiliates but allow admins with a named shop', () => {
  const adminPage = fs.readFileSync('admin-stats.html', 'utf8');
  const publicProfileLoader = fs.readFileSync('assets/js/public-seller-profiles.js', 'utf8');
  assert.match(adminPage, /u\.role === 'seller' \|\| \(u\.role === 'admin' && Boolean\(u\.shop_name\)\)/);
  assert.match(adminPage, /profile\?\.role === 'admin' && Boolean\(profile\.shop_name\?\.trim\(\)\)/);
  assert.match(adminPage, /\.in\('role', \['seller', 'admin'\]\)\s*\.eq\('is_active_seller', true\)/);
  assert.match(publicProfileLoader, /\.in\('role', \['seller', 'admin'\]\)/);
});

test('affiliate seller separation migration blocks affiliate shops and restores named admin shops', () => {
  const migration = fs.readFileSync('supabase-migration-affiliate-seller-separation.sql', 'utf8');
  assert.match(migration, /NEW\.role IS DISTINCT FROM 'seller'\s+AND NEW\.role IS DISTINCT FROM 'admin'/);
  assert.match(migration, /NEW\.role = 'admin'\s+AND NULLIF\(BTRIM\(NEW\.shop_name\), ''\) IS NULL/);
  assert.match(migration, /WHERE role = 'admin'\s+AND NULLIF\(BTRIM\(shop_name\), ''\) IS NOT NULL/);
  assert.match(migration, /WHERE role IS DISTINCT FROM 'seller'\s+AND role IS DISTINCT FROM 'admin'\s+AND is_active_seller IS TRUE/);
  assert.match(migration, /BEFORE INSERT OR UPDATE OF role, is_active_seller, shop_name/);
});

test('affiliate profiles cannot be assigned a shop name and existing affiliate shops are cleared', () => {
  const migration = fs.readFileSync('supabase-migration-affiliate-no-shop.sql', 'utf8');
  const schema = fs.readFileSync('supabase-schema-vendor-applications.sql', 'utf8');
  assert.match(migration, /NEW\.role = 'affiliate'\s+AND NULLIF\(BTRIM\(NEW\.shop_name\), ''\) IS NOT NULL/);
  assert.match(migration, /SET shop_name = NULL,\s+is_active_seller = false\s+WHERE role = 'affiliate'/);
  assert.match(schema, /NEW\.role = 'affiliate'\s+AND NULLIF\(BTRIM\(NEW\.shop_name\), ''\) IS NOT NULL/);
});

test('affiliate signup explains automatic access and does not submit shop fields', () => {
  const signup = fs.readFileSync('signup.html', 'utf8');
  const schema = fs.readFileSync('supabase-schema-vendor-applications.sql', 'utf8');
  assert.match(signup, /affiliate_note/);
  assert.match(signup, /if \(currentRole === 'seller'\) \{\s+signupMetadata\.shop_name/);
  assert.match(schema, /CASE WHEN requested_role = 'seller' THEN 'pending_seller' ELSE 'affiliate' END/);
  assert.match(schema, /INSERT INTO public\.affiliates \(user_id, referral_code, balance, total_referrals\)/);
});
