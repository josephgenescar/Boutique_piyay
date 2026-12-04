const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateOrderFundAllocation } = require('../netlify/functions/_fund-allocation');

test('fund allocation separates platform, supplier, and affiliate shares exactly', () => {
  const result = calculateOrderFundAllocation([
    {
      product_id: 'product-a',
      quantity: 1,
      line_total: '100.00',
      commission_amount: '20.00',
      commission_allocation_model: 'split',
      supplier_net: '80.00',
      affiliate_amount: '10.00',
    },
    {
      product_id: 'product-b',
      quantity: 2,
      line_total: '200.00',
      commission_amount: '40.00',
      commission_allocation_model: 'split',
      supplier_net: '160.00',
      affiliate_amount: '20.00',
    },
  ]);

  assert.deepEqual({
    gross: result.gross,
    platform: result.platform,
    supplier: result.supplier,
    affiliate: result.affiliate,
  }, {
    gross: 300,
    platform: 30,
    supplier: 240,
    affiliate: 30,
  });
  assert.equal(result.items.length, 2);
});

test('legacy additive allocations keep affiliate funds outside the platform share', () => {
  const [item] = calculateOrderFundAllocation([{
    product_id: 'legacy-product',
    quantity: 1,
    line_total: '110.00',
    commission_amount: '20.00',
    commission_allocation_model: 'legacy_additive',
    supplier_net: '80.00',
    affiliate_amount: '10.00',
  }]).items;

  assert.deepEqual({
    platform: item.platform,
    supplier: item.supplier,
    affiliate: item.affiliate,
  }, { platform: 20, supplier: 80, affiliate: 10 });
});

test('fund allocation rejects snapshots that do not balance to the order item total', () => {
  assert.throws(() => calculateOrderFundAllocation([{
    line_total: '100.00',
    commission_amount: '20.00',
    commission_allocation_model: 'split',
    supplier_net: '75.00',
    affiliate_amount: '10.00',
  }]), /does not match its gross amount/);
});
