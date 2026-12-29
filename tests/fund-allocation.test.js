const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateOrderFundAllocation } = require('../netlify/functions/_fund-allocation');

test('fund allocation separates platform, supplier, and affiliate shares exactly', () => {
  const result = calculateOrderFundAllocation([
    {
      product_id: 'product-a',
      quantity: 1,
      line_total: '100.00',
      commission_amount: '45.00',
      commission_allocation_model: 'split',
      supplier_net: '55.00',
      affiliate_amount: '30.00',
    },
    {
      product_id: 'product-b',
      quantity: 2,
      line_total: '200.00',
      commission_amount: '90.00',
      commission_allocation_model: 'split',
      supplier_net: '110.00',
      affiliate_amount: '60.00',
    },
  ]);

  assert.deepEqual({
    gross: result.gross,
    platform: result.platform,
    supplier: result.supplier,
    affiliate: result.affiliate,
  }, {
    gross: 300,
    platform: 45,
    supplier: 165,
    affiliate: 90,
  });
  assert.equal(result.items.length, 2);
});

test('legacy split allocations without an affiliate send the commission to the platform', () => {
  const [item] = calculateOrderFundAllocation([{
    line_total: '100.00',
    commission_amount: '45.00',
    commission_allocation_model: 'split',
    supplier_net: '55.00',
    affiliate_amount: '0.00',
  }]).items;

  assert.deepEqual({
    platform: item.platform,
    supplier: item.supplier,
    affiliate: item.affiliate,
  }, { platform: 45, supplier: 55, affiliate: 0 });
});

test('seller-set product affiliate commission is deducted from the seller share with no platform cut', () => {
  const [item] = calculateOrderFundAllocation([{
    line_total: '100.00',
    commission_amount: '15.00',
    commission_allocation_model: 'split',
    supplier_net: '85.00',
    affiliate_amount: '15.00',
  }]).items;

  assert.deepEqual({
    platform: item.platform,
    supplier: item.supplier,
    affiliate: item.affiliate,
  }, { platform: 0, supplier: 85, affiliate: 15 });
});

test('seller bears the payment processing fee while affiliate commission stays unchanged', () => {
  const [item] = calculateOrderFundAllocation([{
    line_total: '500.00',
    commission_amount: '50.00',
    commission_allocation_model: 'split',
    supplier_net: '427.50',
    affiliate_amount: '50.00',
    payment_processing_fee_rate: '0.0450',
    payment_processing_fee: '22.50',
  }]).items;

  assert.deepEqual({
    platform: item.platform,
    supplier: item.supplier,
    affiliate: item.affiliate,
    payment_processing_fee_rate: item.payment_processing_fee_rate,
    payment_processing_fee: item.payment_processing_fee,
  }, { platform: 0, supplier: 427.5, affiliate: 50, payment_processing_fee_rate: 0.045, payment_processing_fee: 22.5 });
});

test('new product sales without an affiliate send the full amount to the seller', () => {
  const [item] = calculateOrderFundAllocation([{
    line_total: '100.00',
    commission_amount: '0.00',
    commission_allocation_model: 'split',
    supplier_net: '100.00',
    affiliate_amount: '0.00',
  }]).items;

  assert.deepEqual({
    platform: item.platform,
    supplier: item.supplier,
    affiliate: item.affiliate,
  }, { platform: 0, supplier: 100, affiliate: 0 });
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
