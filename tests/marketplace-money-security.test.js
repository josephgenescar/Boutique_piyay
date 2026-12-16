const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeItems,
  getQuotedProductPrice
} = require('../netlify/functions/create-order');
const {
  getAffiliateAccount,
  readProof,
  calculateLedgerAccountBalances,
  calculateAccountBalance,
  sumPlatformCommission,
  sumPlatformRevenueByNote,
  calculateVendorRegistrationRetained
} = require('../netlify/functions/marketplace-payments');

test('checkout accepts product IDs and quantities, discarding client money fields', () => {
  const result = normalizeItems([{
    product_id: '123e4567-e89b-12d3-a456-426614174000',
    quantity: 2,
    price: 0.01,
    unit_price: 0.01,
    total_amount: 0.02,
    commission_rate: 0,
    commission_amount: 0,
    affiliate_amount: 999999,
    supplier_net: 999999,
    balance: 999999
  }]);

  assert.deepEqual(result, [{
    product_id: '123e4567-e89b-12d3-a456-426614174000',
    quantity: 2
  }]);
});

test('checkout rejects invalid quantities and non-UUID product identifiers', () => {
  assert.throws(() => normalizeItems([{ product_id: 'product-1', quantity: 1 }]), /product IDs/);
  assert.throws(() => normalizeItems([{ product_id: '123e4567-e89b-12d3-a456-426614174000', quantity: 0 }]), /product IDs/);
  assert.throws(() => normalizeItems([]), /order item/);
});

test('checkout quote rejects unavailable stock before enabling payment', () => {
  const product = {
    id: '123e4567-e89b-12d3-a456-426614174000',
    price: '500.00',
    stock: 1,
    is_approved: true,
    seller_id: '123e4567-e89b-12d3-a456-426614174001'
  };
  assert.equal(getQuotedProductPrice(product, {
    product_id: product.id,
    quantity: 1
  }), 500);
  assert.throws(() => getQuotedProductPrice({ ...product, stock: 0 }, {
    product_id: product.id,
    quantity: 1
  }), /insufficient stock/);
  assert.throws(() => getQuotedProductPrice(product, {
    product_id: product.id,
    quantity: 2
  }), /insufficient stock/);
});

test('delivery proof accepts image signatures and rejects unsupported or oversized files', () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');
  const jpeg = Buffer.from([0xff, 0xd8, 0xff]).toString('base64');
  assert.equal(readProof(`data:image/png;base64,${png}`).mime, 'image/png');
  assert.equal(readProof(`data:image/jpeg;base64,${jpeg}`).extension, 'jpg');
  assert.match(readProof(`data:image/png;base64,${Buffer.from('not an image').toString('base64')}`).error, /Only valid/);
  assert.match(readProof(`data:image/png;base64,${'A'.repeat(6 * 1024 * 1024)}`).error, /too large|4 MB/i);
});

test('affiliate dashboard distinguishes missing profiles, wrong roles, and missing referral records', async () => {
  const userId = '123e4567-e89b-12d3-a456-426614174000';
  const databaseFor = (profileResult, affiliateResult) => ({
    from(table) {
      return {
        select() {
          return {
            eq() {
              return {
                maybeSingle: async () => table === 'profiles' ? profileResult : affiliateResult
              };
            }
          };
        }
      };
    }
  });

  assert.deepEqual(await getAffiliateAccount(databaseFor(
    { data: null, error: null },
    { data: null, error: null }
  ), userId), {
    statusCode: 404,
    error: 'No profile was found for the signed-in account.'
  });

  assert.deepEqual(await getAffiliateAccount(databaseFor(
    { data: { role: 'client' }, error: null },
    { data: null, error: null }
  ), userId), {
    statusCode: 403,
    error: 'The signed-in profile is not an affiliate account.'
  });

  assert.deepEqual(await getAffiliateAccount(databaseFor(
    { data: { role: 'affiliate' }, error: null },
    { data: null, error: null }
  ), userId), {
    statusCode: 409,
    error: 'Your affiliate referral record is missing. Run the affiliate dashboard provisioning migration in Supabase.'
  });

  await assert.rejects(() => getAffiliateAccount(databaseFor(
    { data: null, error: { message: 'permission denied' } },
    { data: null, error: null }
  ), userId), /Unable to verify affiliate profile: permission denied/);

  await assert.rejects(() => getAffiliateAccount(databaseFor(
    { data: { role: 'affiliate' }, error: null },
    { data: null, error: { message: 'affiliate table unavailable' } }
  ), userId), /Unable to load affiliate referral record: affiliate table unavailable/);
});

test('admin account balances separate pending, available, requested, paid, and earned funds', () => {
  assert.deepEqual(calculateAccountBalance({
    pending_balance: '20.00',
    available_balance: '40.00',
    total_paid_out: '30.00'
  }, [
    { status: 'requested', amount: '10.00' },
    { status: 'approved', amount: '5.00' }
  ]), {
    pending_balance: 20,
    available_balance: 40,
    requested_payouts: 10,
    approved_payouts: 5,
    open_payouts: 15,
    total_owed: 75,
    total_paid_out: 30,
    total_earned: 105
  });
});

test('platform income excludes seller balances and subtracts commission refunds', () => {
  assert.equal(sumPlatformCommission([
    { id: 'commission-1', entry_type: 'commission', amount: '200.00' },
    { entry_type: 'sale', amount: '-1000.00' },
    { id: 'refund-commission-1', entry_type: 'refund', reversal_of: 'commission-1', amount: '-25.00' },
    { entry_type: 'refund', reverses_entry_type: 'supplier_credit', amount: '-800.00' }
  ]), 175);
});

test('platform income includes categorized seller monetization revenue and subtracts its refunds', () => {
  assert.equal(sumPlatformRevenueByNote([
    { id: 'subscription-1', account_type: 'platform', entry_type: 'adjustment', amount: '900.00', note: 'vendor_subscription_revenue' },
    { id: 'promotion-1', account_type: 'platform', entry_type: 'adjustment', amount: '500.00', note: 'product_promotion_revenue' },
    { id: 'referral-1', account_type: 'affiliate', entry_type: 'affiliate_commission', amount: '100.00', note: 'vendor subscription renewal' },
    { id: 'subscription-refund', account_type: 'platform', entry_type: 'refund', amount: '-100.00', reversal_of: 'subscription-1' }
  ], 'vendor_subscription_revenue'), 800);
  assert.equal(sumPlatformRevenueByNote([
    { id: 'subscription-1', account_type: 'platform', entry_type: 'adjustment', amount: '900.00', note: 'vendor_subscription_revenue' },
    { id: 'promotion-1', account_type: 'platform', entry_type: 'adjustment', amount: '500.00', note: 'product_promotion_revenue' }
  ], 'product_promotion_revenue'), 500);
});

test('system registration income excludes unapproved fees and subtracts affiliate referral credits', () => {
  assert.equal(calculateVendorRegistrationRetained([
    { application_id: 'approved-referral', status: 'paid', expected_amount: '1000.00' },
    { application_id: 'approved-direct', status: 'paid', expected_amount: '1000.00' },
    { application_id: 'pending', status: 'paid', expected_amount: '1000.00' },
    { application_id: 'approved-referral', status: 'refunded', expected_amount: '1000.00' }
  ], new Set(['approved-referral', 'approved-direct']), [
    { id: 'referral-1', account_type: 'affiliate', entry_type: 'vendor_referral_commission', amount: '375.00' }
  ]), 1625);
});

test('Netlify calculates account balances from ledger entries and their latest events', () => {
  const balances = calculateLedgerAccountBalances([
    { id: 'pending-sale', account_type: 'supplier', account_id: 'seller-1', entry_type: 'supplier_credit', amount: '100.00', status: 'pending' },
    { id: 'released-sale', account_type: 'supplier', account_id: 'seller-1', entry_type: 'supplier_credit', amount: '50.00', status: 'pending' },
    { id: 'paid-out', account_type: 'supplier', account_id: 'seller-1', entry_type: 'payout', amount: '-20.00', status: 'available' },
    { id: 'affiliate-commission', account_type: 'affiliate', account_id: 'affiliate-1', entry_type: 'affiliate_commission', amount: '30.00', status: 'available' }
  ], [
    { id: 'event-1', ledger_entry_id: 'released-sale', status: 'available', created_at: '2026-01-01T00:00:00Z' },
    { id: 'event-2', ledger_entry_id: 'paid-out', status: 'paid', created_at: '2026-01-02T00:00:00Z' }
  ]);

  assert.deepEqual(balances.get('supplier:seller-1'), {
    pending_balance: 100,
    available_balance: 30,
    total_paid_out: 20
  });
  assert.deepEqual(balances.get('affiliate:affiliate-1'), {
    pending_balance: 0,
    available_balance: 30,
    total_paid_out: 0
  });
});