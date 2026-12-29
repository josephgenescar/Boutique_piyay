const test = require('node:test');
const assert = require('node:assert/strict');
const { calculatePayoutFee, calculateSellerSaleBreakdown } = require('../netlify/functions/_marketplace-fees');

const rates = {
  tranzak_collection_fee_rate: 0.045,
  moncash_withdrawal_fee_rate: 0.04,
  natcash_withdrawal_fee_rate: 0.03
};

test('seller sale estimate keeps seller-set affiliate commission and charges collection fee to seller', () => {
  assert.deepEqual(calculateSellerSaleBreakdown(500, 0.1, rates), {
    gross: 500,
    affiliate_commission: 50,
    collection_fee: 22.5,
    seller_before_withdrawal: 427.5,
    moncash_net: 410.4,
    natcash_net: 414.67
  });
});

test('cash sale estimate does not add a mobile-money collection fee', () => {
  const result = calculateSellerSaleBreakdown(500, 0, rates, 'cash');
  assert.equal(result.collection_fee, 0);
  assert.equal(result.seller_before_withdrawal, 500);
});

test('payout preview deducts the correct method fee from the requested gross amount', () => {
  assert.deepEqual(calculatePayoutFee(500, 'moncash', rates), {
    gross: 500, rate: 0.04, fee: 20, net: 480
  });
  assert.deepEqual(calculatePayoutFee(500, 'natcash', rates), {
    gross: 500, rate: 0.03, fee: 15, net: 485
  });
});

test('payout preview does not pretend an unknown method has no fees', () => {
  assert.deepEqual(calculatePayoutFee(500, 'bank', rates), {
    gross: 500, rate: null, fee: null, net: null
  });
});

test('sale estimate rejects affiliate and collection fees that exceed the sale price', () => {
  assert.throws(() => calculateSellerSaleBreakdown(500, 1, rates), /exceed the sale price/);
});
