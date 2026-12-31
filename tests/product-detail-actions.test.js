const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

test('product detail cart and buy handlers use the seller profile outside its loading condition', () => {
  const page = readFileSync(join(__dirname, '..', 'pwodwi-machann.html'), 'utf8');
  const actionStart = page.indexOf('// Bouton aksyon');
  const actionEnd = page.indexOf('// Afiche kontni', actionStart);
  const actions = page.slice(actionStart, actionEnd);

  assert.notEqual(actionStart, -1);
  assert.notEqual(actionEnd, -1);
  assert.match(page.slice(0, actionStart), /let sellerProfile = null;/);
  assert.match(actions, /sellerProfile\?\.whatsapp_number/);
  assert.match(actions, /sellerProfile\?\.shop_name/);
  assert.doesNotMatch(actions, /\bprof\?\./);
  assert.equal((actions.match(/window\.orderProduct\(/g) || []).length, 2);
});
