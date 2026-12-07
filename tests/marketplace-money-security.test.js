const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeItems,
  getQuotedProductPrice,
  saveSellerOrderNotifications
} = require('../netlify/functions/create-order');
const {
  getAffiliateAccount,
  readProof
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

test('new seller orders are saved in the notification inbox used by the dashboard', async () => {
  let inserted;
  const database = {
    from(table) {
      assert.equal(table, 'notifications');
      return {
        async insert(rows) {
          inserted = rows;
          return { error: null };
        }
      };
    }
  };
  const order = {
    id: '123e4567-e89b-12d3-a456-426614174002',
    seller_id: '123e4567-e89b-12d3-a456-426614174001',
    amount: '125.00',
    payment_method: 'moncash'
  };

  assert.equal(await saveSellerOrderNotifications(database, [order], 'BP-123'), 1);
  assert.deepEqual(inserted, [{
    seller_id: order.seller_id,
    user_id: order.seller_id,
    type: 'new_order',
    title: 'Nouvo kòmand sou boutik ou',
    message: 'Ou resevwa kòmand BP-123 — total 125 HTG.',
    data: {
      order_id: order.id,
      order_group_id: 'BP-123',
      amount: 125,
      payment_method: 'moncash'
    },
    is_read: false
  }]);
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