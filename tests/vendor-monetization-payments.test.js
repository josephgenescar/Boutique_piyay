const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const {
  createPromotionPayment,
  verifyPayment,
  getSellerPaymentFailure
} = require('../netlify/functions/vendor-monetization');

function createPromotionDb(product, promotionResults = [], promotionInsertError = null) {
  const inserts = [];
  const updates = [];
  const db = {
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        gt() { return this; },
        order() { return this; },
        async maybeSingle() { return { data: product, error: null }; },
        async limit() { return { data: promotionResults.shift() || [], error: null }; },
        insert(values) {
          inserts.push({ table, values });
          return {
            select() { return this; },
            async single() {
              return promotionInsertError
                ? { data: null, error: promotionInsertError }
                : { data: { id: 'promotion-id' }, error: null };
            }
          };
        },
        update(values) {
          updates.push({ table, values });
          return {
            eq() { return this; },
            then(resolve, reject) {
              return Promise.resolve({ error: null }).then(resolve, reject);
            }
          };
        }
      };
    },
    async rpc() {
      return { data: true, error: null };
    }
  };
  return { db, inserts, updates };
}

function createPaymentDb(payment) {
  const rpcCalls = [];
  const updates = [];
  const db = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        then(resolve, reject) {
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
        maybeSingle: async () => ({ data: payment, error: null }),
        update(values) {
          updates.push(values);
          return {
            eq() { return this; },
            then(resolve, reject) {
              return Promise.resolve({ error: null }).then(resolve, reject);
            }
          };
        }
      };
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      return { error: null };
    }
  };
  return { db, rpcCalls, updates };
}

async function verifyTranzakPromotionPayment() {
  const payment = {
    id: 'promotion-row',
    order_id: 'PROMO-test',
    expected_amount: 500,
    status: 'pending',
    payment_provider: 'tranzak',
    payment_method: 'natcash',
    provider_transaction_id: 'tranzak_promotion_123',
    currency: 'HTG'
  };
  const state = createPaymentDb(payment);
  const result = await verifyPayment({
    orderId: payment.order_id,
    ownerId: 'seller-id',
    table: 'product_promotions',
    ownerColumn: 'seller_id',
    amount: 500,
    rpc: 'confirm_product_promotion_payment',
    providerColumn: 'payment_provider',
    paymentMethodColumn: 'payment_method',
    client: state.db
  });
  return { result, ...state };
}

async function verifyFourPochPayment() {
  const payment = {
    id: 'promotion-row',
    order_id: 'PROMO-test',
    expected_amount: 500,
    status: 'pending',
    payment_provider: '4poch',
    provider_transaction_id: '4poch_test_123',
    currency: 'HTG'
  };
  const state = createPaymentDb(payment);
  const result = await verifyPayment({
    orderId: payment.order_id,
    ownerId: 'seller-id',
    table: 'product_promotions',
    ownerColumn: 'seller_id',
    amount: 500,
    rpc: 'confirm_product_promotion_payment',
    providerColumn: 'payment_provider',
    client: state.db
  });
  return { result, ...state };
}

test('homepage promotion creates a Tranzak checkout with the selected payment method', async () => {
  const product = {
    id: '65f4acb6-486a-4ff9-97ce-861393cf9019',
    seller_id: 'seller-id',
    price: 500,
    stock: 1,
    is_approved: true,
    affiliate_enabled: false
  };
  const { db, inserts, updates } = createPromotionDb(product);
  let chargedAmount;
  let gatewayRequest;
  const result = await createPromotionPayment('seller-id', {
    product_id: product.id,
    payment_method: 'natcash'
  }, {
    client: db,
    getTranzakConfig: () => ({ mode: 'live' }),
    createTranzak: async request => {
      gatewayRequest = request;
      chargedAmount = request.amount;
      return {
        transaction_id: 'tranzak_promotion_123',
        payment_url: 'https://checkout.provider.example/pay/promotion'
      };
    }
  });

  assert.equal(result.redirect_url, 'https://checkout.provider.example/pay/promotion');
  assert.equal(result.payment_provider, 'tranzak');
  assert.equal(result.payment_method, 'natcash');
  assert.equal(chargedAmount, 500);
  assert.equal(gatewayRequest.paymentMethod, 'natcash');
  assert.equal(product.price, 500);
  assert.deepEqual(inserts[0].values, {
    product_id: product.id,
    seller_id: 'seller-id',
    order_id: result.order_id,
    payment_provider: 'tranzak',
    payment_method: 'natcash',
    expected_amount: 500,
    status: 'creating'
  });
  assert.equal(updates[0].table, 'product_promotions');
  assert.equal(updates[0].values.provider_transaction_id, 'tranzak_promotion_123');

  await assert.rejects(() => createPromotionPayment('seller-id', {
    product_id: product.id,
    payment_method: 'bitcoin'
  }, { client: db }), /Choose MonCash or NatCash/);
  await assert.rejects(() => createPromotionPayment('seller-id', {
    product_id: product.id,
    payment_method: 'moncash',
    payment_provider: 'moncash'
  }, { client: db }), /must use the Tranzak checkout/);
});

test('an open promotion payment cannot be switched to another payment method', async () => {
  const product = {
    id: '65f4acb6-486a-4ff9-97ce-861393cf9019',
    seller_id: 'seller-id',
    stock: 1,
    is_approved: true,
    affiliate_enabled: false
  };
  const { db, inserts } = createPromotionDb(product, [[], [{
    id: 'pending-promotion',
    order_id: 'PROMO-pending',
    status: 'pending',
    payment_provider: 'tranzak',
    payment_method: 'moncash'
  }]]);
  await assert.rejects(() => createPromotionPayment('seller-id', {
    product_id: product.id,
    payment_method: 'natcash'
  }, {
    client: db,
    getTranzakConfig: () => ({ mode: 'live' })
  }), /MonCash payment is already open/);
  assert.equal(inserts.length, 0);
});

test('promotion insert reports the exact Supabase amount-constraint migration requirement', async () => {
  const product = {
    id: '65f4acb6-486a-4ff9-97ce-861393cf9019',
    seller_id: 'seller-id',
    stock: 1,
    is_approved: true,
    affiliate_enabled: false
  };
  const { db } = createPromotionDb(product, [[], []], {
    code: '23514',
    constraint: 'product_promotions_expected_amount_check',
    message: 'new row violates check constraint'
  });
  await assert.rejects(() => createPromotionPayment('seller-id', {
    product_id: product.id,
    payment_method: 'natcash'
  }, {
    client: db,
    getTranzakConfig: () => ({ mode: 'live' })
  }), /Apply the separate Tranzak promotion amount-check SQL migration/);
});

test('seller payment API explains known Supabase schema and access failures', () => {
  assert.deepEqual(getSellerPaymentFailure({
    code: '42703',
    message: 'column payment_method does not exist'
  }), {
    statusCode: 503,
    message: 'Seller payment database setup is incomplete. Apply the required seller monetization and promotion migrations in Supabase, then try again.'
  });
  assert.deepEqual(getSellerPaymentFailure({
    code: '42501',
    message: 'permission denied'
  }), {
    statusCode: 503,
    message: 'Supabase denied the seller payment service access. The site administrator must check the server-side service role configuration.'
  });
  assert.deepEqual(getSellerPaymentFailure({
    publicMessage: 'Set TRANZAK_API_KEY on the server.',
    statusCode: 503
  }), {
    statusCode: 503,
    message: 'Set TRANZAK_API_KEY on the server.'
  });
});

test('promotion verification requires Tranzak completion and the selected payment method', async () => {
  const originalGet = axios.get;
  const originalApiKey = process.env.TRANZAK_API_KEY;
  const originalMode = process.env.TRANZAK_MODE;
  process.env.TRANZAK_API_KEY = 'tk_test_promotion_verification';
  process.env.TRANZAK_MODE = 'test';
  try {
    axios.get = async () => ({
      data: {
        success: true,
        data: {
          transaction_id: 'tranzak_promotion_123',
          status: 'processing',
          amount: 500,
          currency: 'HTG',
          payment_method: 'natcash'
        }
      }
    });
    const pending = await verifyTranzakPromotionPayment();
    assert.equal(pending.result.status, 'pending');
    assert.equal(pending.rpcCalls.length, 0);

    axios.get = async () => ({
      data: {
        success: true,
        data: {
          transaction_id: 'tranzak_promotion_123',
          status: 'completed',
          amount: 250,
          currency: 'HTG',
          payment_method: 'natcash'
        }
      }
    });
    await assert.rejects(() => verifyTranzakPromotionPayment(), /does not match/);

    axios.get = async () => ({
      data: {
        success: true,
        data: {
          transaction_id: 'tranzak_promotion_123',
          status: 'completed',
          amount: 500,
          currency: 'HTG',
          payment_method: 'moncash'
        }
      }
    });
    await assert.rejects(() => verifyTranzakPromotionPayment(), /does not match/);

    axios.get = async () => ({
      data: {
        success: true,
        data: {
          transaction_id: 'tranzak_promotion_123',
          status: 'completed',
          amount: 500,
          currency: 'HTG',
          payment_method: 'natcash'
        }
      }
    });
    const paid = await verifyTranzakPromotionPayment();
    assert.equal(paid.result.status, 'paid');
    assert.equal(paid.rpcCalls[0].name, 'confirm_product_promotion_payment');
  } finally {
    axios.get = originalGet;
    if (originalApiKey === undefined) delete process.env.TRANZAK_API_KEY;
    else process.env.TRANZAK_API_KEY = originalApiKey;
    if (originalMode === undefined) delete process.env.TRANZAK_MODE;
    else process.env.TRANZAK_MODE = originalMode;
  }
});

test('admin-sponsored homepage promotion blocks a seller from opening another promotion payment', async () => {
  const product = {
    id: '65f4acb6-486a-4ff9-97ce-861393cf9019',
    seller_id: 'seller-id',
    price: 500,
    stock: 1,
    is_approved: true,
    affiliate_enabled: false
  };
  const { db, inserts } = createPromotionDb(product, [[{
    id: 'admin-promotion-id',
    status: 'sponsored'
  }]]);

  await assert.rejects(() => createPromotionPayment('seller-id', {
    product_id: product.id
  }, {
    client: db,
    getFourPochConfig: () => ({})
  }), /already has an active homepage promotion/);
  assert.equal(inserts.length, 0);
});

test('promotion verification confirms only a completed, matching 4Poch payment', async () => {
  const originalGet = axios.get;
  const originalApiKey = process.env.POCH_API_KEY;
  const originalSecretKey = process.env.POCH_SECRET_KEY;
  process.env.POCH_API_KEY = 'test_gw_example';
  process.env.POCH_SECRET_KEY = 'test_sk_example';
  try {
    axios.get = async () => ({
      data: {
        success: true,
        data: {
          payment_id: '4poch_test_123',
          status: 'completed',
          amount: 500,
          currency: 'HTG',
          payment_method: '4poch_htg'
        }
      }
    });
    const { result, rpcCalls } = await verifyFourPochPayment();
    assert.deepEqual(result, { status: 'paid', order_id: 'PROMO-test' });
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, 'confirm_product_promotion_payment');
    assert.equal(rpcCalls[0].args.p_provider_transaction_id, 'boutique-piyay-4poch_test_123');

    for (const mismatch of [{ amount: 499 }, { currency: 'USD' }, { payment_method: 'unknown' }]) {
      axios.get = async () => ({
        data: {
          success: true,
          data: {
            payment_id: '4poch_test_123',
            status: 'completed',
            amount: 500,
            currency: 'HTG',
            payment_method: '4poch_htg',
            ...mismatch
          }
        }
      });
      await assert.rejects(() => verifyFourPochPayment(), /does not match/);
    }
  } finally {
    axios.get = originalGet;
    if (originalApiKey === undefined) delete process.env.POCH_API_KEY;
    else process.env.POCH_API_KEY = originalApiKey;
    if (originalSecretKey === undefined) delete process.env.POCH_SECRET_KEY;
    else process.env.POCH_SECRET_KEY = originalSecretKey;
  }
});

test('pending 4Poch payments remain pending and failed ones become retryable', async () => {
  const originalGet = axios.get;
  const originalApiKey = process.env.POCH_API_KEY;
  const originalSecretKey = process.env.POCH_SECRET_KEY;
  process.env.POCH_API_KEY = 'test_gw_example';
  process.env.POCH_SECRET_KEY = 'test_sk_example';
  try {
    axios.get = async () => ({
      data: { success: true, data: { payment_id: '4poch_test_123', status: 'pending' } }
    });
    const pending = await verifyFourPochPayment();
    assert.equal(pending.result.status, 'pending');
    assert.equal(pending.rpcCalls.length, 0);
    assert.equal(pending.updates.length, 0);

    axios.get = async () => ({
      data: { success: true, data: { payment_id: '4poch_test_123', status: 'failed' } }
    });
    const failed = await verifyFourPochPayment();
    assert.equal(failed.result.status, 'failed');
    assert.equal(failed.updates[0].status, 'failed');
    assert.equal(failed.rpcCalls.length, 0);
  } finally {
    axios.get = originalGet;
    if (originalApiKey === undefined) delete process.env.POCH_API_KEY;
    else process.env.POCH_API_KEY = originalApiKey;
    if (originalSecretKey === undefined) delete process.env.POCH_SECRET_KEY;
    else process.env.POCH_SECRET_KEY = originalSecretKey;
  }
});
