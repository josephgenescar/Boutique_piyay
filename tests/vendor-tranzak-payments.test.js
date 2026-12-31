const test = require('node:test');
const assert = require('node:assert/strict');
const { createPayment, verifyPayment } = require('../netlify/functions/vendor-registration-payment');
const { createSubscriptionPayment } = require('../netlify/functions/vendor-monetization');

function createDb({ application, subscription } = {}) {
  const inserts = [];
  const updates = [];
  const client = {
    auth: {
      admin: {
        async getUserById() {
          return {
            data: { user: { user_metadata: { vendor_registration_payment_key: 'access-key-12345678901234567890' } } },
            error: null
          };
        }
      }
    },
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        order() { return this; },
        async maybeSingle() {
          if (table === 'vendor_applications') return { data: application, error: null };
          if (table === 'profiles') return { data: { role: 'seller', is_active_seller: true }, error: null };
          if (table === 'vendor_subscriptions') return { data: subscription, error: null };
          return { data: null, error: null };
        },
        async limit() { return { data: [], error: null }; },
        insert(values) {
          inserts.push({ table, values });
          return this;
        },
        async single() { return { data: { id: 'payment-row' }, error: null }; },
        update(values) {
          updates.push({ table, values });
          return this;
        },
        then(resolve, reject) {
          return Promise.resolve({ error: null }).then(resolve, reject);
        }
      };
    }
  };
  return { client, inserts, updates };
}

test('vendor registration creates its 1,000 HTG checkout through Tranzak', async () => {
  const userId = 'c60bd451-f6fb-4c98-b6ba-20ef186a4133';
  const { client, inserts, updates } = createDb({
    application: { id: 'application-id', user_id: userId, status: 'pending' }
  });
  let gatewayRequest;
  const response = await createPayment({
    user_id: userId,
    access_key: 'access-key-12345678901234567890',
    payment_method: 'natcash'
  }, {}, {
    client,
    getTranzakConfig: () => ({ mode: 'live' }),
    env: { SITE_ORIGIN: 'https://boutiquepiyay.com' },
    createTranzak: async request => {
      gatewayRequest = request;
      return {
        transaction_id: 'tranzak-registration-1234',
        payment_url: 'https://checkout.provider.example/pay/registration'
      };
    }
  });
  const payload = JSON.parse(response.body);
  assert.equal(response.statusCode, 200);
  assert.equal(payload.redirect_url, 'https://checkout.provider.example/pay/registration');
  assert.equal(gatewayRequest.amount, 1000);
  assert.equal(gatewayRequest.paymentMethod, 'natcash');
  assert.match(gatewayRequest.returnUrl, /vendor-registration-payment\.html/);
  assert.equal(inserts[0].values.payment_provider, 'tranzak');
  assert.equal(inserts[0].values.payment_method, 'natcash');
  assert.equal(updates[0].values.provider_transaction_id, 'tranzak-registration-1234');
});

test('seller subscription renewal creates its 1,000 HTG checkout through Tranzak', async () => {
  const { client, inserts, updates } = createDb({
    subscription: {
      status: 'active',
      trial_ends_at: '2025-01-01T00:00:00.000Z',
      current_period_end: '2025-01-01T00:00:00.000Z'
    }
  });
  let gatewayRequest;
  const result = await createSubscriptionPayment('seller-id', 'natcash', {
    client,
    getTranzakConfig: () => ({ mode: 'live' }),
    env: { SITE_ORIGIN: 'https://boutiquepiyay.com' },
    createTranzak: async request => {
      gatewayRequest = request;
      return {
        transaction_id: 'tranzak-subscription-1234',
        payment_url: 'https://checkout.provider.example/pay/subscription'
      };
    }
  });
  assert.equal(result.redirect_url, 'https://checkout.provider.example/pay/subscription');
  assert.equal(gatewayRequest.amount, 1000);
  assert.equal(gatewayRequest.paymentMethod, 'natcash');
  assert.match(gatewayRequest.returnUrl, /subscription_payment=1/);
  assert.equal(inserts[0].values.payment_provider, 'tranzak');
  assert.equal(inserts[0].values.payment_method, 'natcash');
  assert.equal(updates[0].values.provider_transaction_id, 'tranzak-subscription-1234');
});

test('vendor registration verification requires completion and the selected Tranzak method', async () => {
  const payment = {
    id: 'payment-row',
    order_id: 'VND-c60bd451-f6fb-4c98-b6ba-20ef186a4133',
    expected_amount: 1000,
    currency: 'HTG',
    status: 'pending',
    payment_provider: 'tranzak',
    payment_method: 'natcash',
    provider_transaction_id: 'tranzak-registration-1234'
  };
  const rpcCalls = [];
  const client = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: payment, error: null }; }
      };
    },
    async rpc(...args) {
      rpcCalls.push(args);
      return { error: null };
    }
  };
  const response = await verifyPayment({ order_id: payment.order_id }, {}, {
    client,
    tranzakLookup: async () => ({
      transaction_id: payment.provider_transaction_id,
      reference: payment.order_id,
      status: 'processing',
      amount: 1000,
      currency: 'HTG',
      payment_method: 'natcash'
    })
  });
  assert.deepEqual(JSON.parse(response.body), { status: 'pending' });
  assert.equal(rpcCalls.length, 0);

  const mismatchedMethod = await verifyPayment({ order_id: payment.order_id }, {}, {
    client,
    tranzakLookup: async () => ({
      transaction_id: payment.provider_transaction_id,
      reference: payment.order_id,
      status: 'completed',
      amount: 1000,
      currency: 'HTG',
      payment_method: 'moncash'
    })
  });
  assert.equal(mismatchedMethod.statusCode, 409);
  assert.equal(rpcCalls.length, 0);
});
