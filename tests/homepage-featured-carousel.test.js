const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('homepage featured promotions use three fixed independent slots', () => {
  const homepage = fs.readFileSync('index.html', 'utf8');

  assert.match(homepage, /grid-template-columns:\s*repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(homepage, /function rotatePaidPromoSlot\(slotIndex\)/);
  assert.match(homepage, /5000/);
  assert.match(homepage, /paidPromoSlotIndices\s*=\s*\[0,\s*1,\s*2\]/);
  assert.match(homepage, /paidPromoSlotTimers/);
});

test('homepage featured promotion refresh uses database realtime and polling', () => {
  const homepage = fs.readFileSync('index.html', 'utf8');

  assert.match(homepage, /table:\s*'product_promotions'/);
  assert.match(homepage, /setInterval\(loadPaidPromotions,\s*60000\)/);
  assert.match(homepage, /supabaseHome\.rpc\('get_active_paid_promotional_products'\)/);
  assert.match(homepage, /filter\(product =>/);
  assert.match(homepage, /if \(section\) section\.hidden = true/);
  assert.doesNotMatch(homepage, /paidPromoAutoplay/);
});
