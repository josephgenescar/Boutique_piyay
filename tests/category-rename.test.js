const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('perfume category is consistent across product forms, catalog, and translations', () => {
  const publishPage = read('vendre.html');
  const editPage = read('edit-product.html');
  const categoryPage = read('kategori.html');
  const categoryCollection = read('_categories/parfum.md');
  const french = JSON.parse(read('locales/fr.json'));
  const creole = JSON.parse(read('locales/ht.json'));

  assert.match(publishPage, /value="parfum" data-i18n="product_publish\.category_perfumes"/);
  assert.match(editPage, /value="parfum">Parfum/);
  assert.match(categoryPage, /'parfum':\s+'🧴 Parfum'/);
  assert.match(categoryCollection, /title: "parfum"/);
  assert.equal(french.product_publish.category_perfumes, '🧴 Parfum');
  assert.equal(creole.product_publish.category_perfumes, '🧴 Pafen');
  assert.doesNotMatch(publishPage + editPage + categoryPage, /value="fleurs"|'fleurs':/);
});

test('category migration moves existing flower-category products to perfume', () => {
  const migration = read('supabase-migration-rename-fleurs-to-parfum.sql');
  assert.match(migration, /pg_get_expr\(constraint_row\.conbin, constraint_row\.conrelid\)/);
  assert.match(migration, /regexp_replace\([\s\S]*'''fleurs''',[\s\S]*'''parfum'''/);
  assert.match(migration, /DROP CONSTRAINT user_products_category_check/);
  assert.match(migration, /ADD CONSTRAINT user_products_category_check CHECK/);
  assert.match(migration, /UPDATE public\.user_products/);
  assert.match(migration, /SET category = 'parfum'/);
  assert.match(migration, /lower\(btrim\(category\)\) = 'fleurs'/);
});
