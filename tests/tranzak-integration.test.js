const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const axios = require('axios');
const {
  getTranzakCredentials,
  createTranzakPayment,
  getTranzakPayment,
  verifyTranzakWebhookSignature,
  isTranzakPaymentCompleted,
  isTranzakPaymentRetryable,
  isMatchingTranzakPayment
} = require('../netlify/functions/_tranzak-client');
const { confirmTranzakMarketplacePayment } = require('../netlify/functions/_tranzak-marketplace');
const fs = require('node:fs');

test('Tranzak requires a server-side test or live API key', () => {
  assert.throws(() => getTranzakCredentials({}), /TRANZAK_API_KEY/);
  assert.throws(() => getTranzakCredentials({ TRANZAK_API_KEY: 'secret' }), /tk_test_|tk_live_/);
  assert.throws(() => getTranzakCredentials({
    TRANZAK_API_KEY: 'tk_test_example'
  }), /TRANZAK_MODE/);
  assert.deepEqual(
    getTranzakCredentials({ TRANZAK_API_KEY: ' tk_test_example ', TRANZAK_MODE: 'test' }),
    { apiKey: 'tk_test_example', mode: 'test' }
  );
  assert.deepEqual(
    getTranzakCredentials({ TRANZAK_API_KEY: ' tk_live_example ', TRANZAK_MODE: 'live' }),
    { apiKey: 'tk_live_example', mode: 'live' }
  );
  assert.throws(() => getTranzakCredentials({
    TRANZAK_API_KEY: 'tk_test_example',
    TRANZAK_MODE: 'live'
  }), /does not match|pa matche/);
});

test('Tranzak creates an HTG MonCash payment and stores the transaction reference', async () => {
  const originalPost = axios.post;
  const originalKey = process.env.TRANZAK_API_KEY;
  const originalMode = process.env.TRANZAK_MODE;
  process.env.TRANZAK_API_KEY = 'tk_test_example';
  process.env.TRANZAK_MODE = 'test';
  try {
    let requestUrl;
    let requestBody;
    let requestConfig;
    axios.post = async (url, body, config) => {
      requestUrl = url;
      requestBody = body;
      requestConfig = config;
      return {
        status: 201,
        data: {
          success: true,
          transaction_id: '17843268616389',
          status: 'processing',
          amount: '500.00',
          currency: 'HTG',
          payment_url: 'https://checkout.provider.example/pay/17843268616389'
        }
      };
    };
    const payment = await createTranzakPayment({
      amount: 500,
      orderId: 'PROMO-test',
      customerName: 'Boutique Piyay seller',
      paymentMethod: 'moncash'
    });
    assert.equal(requestUrl, 'https://tranzak.co/api/gateway/v1/payments');
    assert.equal(requestConfig.headers['X-Api-Key'], 'tk_test_example');
    assert.equal(requestBody.currency, 'HTG');
    assert.equal(requestBody.amount, 500);
    assert.equal(requestBody.payment_method, 'moncash');
    assert.equal(requestBody.reference, 'PROMO-test');
    assert.equal(payment.transaction_id, '17843268616389');
    assert.equal(payment.payment_url, 'https://checkout.provider.example/pay/17843268616389');
  } finally {
    axios.post = originalPost;
    if (originalKey === undefined) delete process.env.TRANZAK_API_KEY;
    else process.env.TRANZAK_API_KEY = originalKey;
    if (originalMode === undefined) delete process.env.TRANZAK_MODE;
    else process.env.TRANZAK_MODE = originalMode;
  }
});

test('Tranzak status and webhook helpers distinguish completed, retryable, and signed events', async () => {
  assert.equal(isTranzakPaymentCompleted({ status: 'completed' }), true);
  assert.equal(isTranzakPaymentCompleted({ status: 'processing' }), false);
  assert.equal(isTranzakPaymentRetryable({ status: 'failed' }), true);
  assert.equal(isTranzakPaymentRetryable({ status: 'cancelled' }), true);
  const completedPayment = {
    transaction_id: 'tx-1234',
    reference: 'VND-order',
    amount: 1000,
    currency: 'HTG',
    payment_method: 'moncash'
  };
  assert.equal(isMatchingTranzakPayment(completedPayment, {
    transactionId: 'tx-1234',
    reference: 'VND-order',
    amount: 1000
  }), true);
  assert.equal(isMatchingTranzakPayment(completedPayment, {
    transactionId: 'tx-1234',
    reference: 'VND-other',
    amount: 1000
  }), false);
  assert.equal(isMatchingTranzakPayment({ ...completedPayment, amount: 999 }, {
    transactionId: 'tx-1234',
    reference: 'VND-order',
    amount: 1000
  }), false);

  const secret = 'whsec_test_secret';
  const rawBody = Buffer.from(JSON.stringify({
    event: 'payment.success',
    data: { transaction_id: '17843268616389', status: 'completed' }
  }));
  const signature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  assert.equal(verifyTranzakWebhookSignature(rawBody, signature, secret), true);
  assert.equal(verifyTranzakWebhookSignature(rawBody, '0'.repeat(64), secret), false);
});

test('Tranzak accepts provider-hosted HTTPS URLs and rejects unsafe checkout URLs', async () => {
  const originalPost = axios.post;
  const originalKey = process.env.TRANZAK_API_KEY;
  const originalMode = process.env.TRANZAK_MODE;
  process.env.TRANZAK_API_KEY = 'tk_test_example';
  process.env.TRANZAK_MODE = 'test';
  try {
    for (const paymentUrl of [
      'http://checkout.provider.example/pay',
      'https://user:password@checkout.provider.example/pay',
      'https://checkout.provider.example:8443/pay'
    ]) {
      axios.post = async () => ({
        status: 201,
        data: {
          success: true,
          transaction_id: '17843268616391',
          status: 'processing',
          amount: '500.00',
          currency: 'HTG',
          payment_url: paymentUrl
        }
      });
      await assert.rejects(() => createTranzakPayment({
        amount: 500,
        orderId: 'BP-TEST',
        customerName: 'Test',
        paymentMethod: 'moncash'
      }), /lyen peman ki pa an sekirite/);
    }
  } finally {
    axios.post = originalPost;
    if (originalKey === undefined) delete process.env.TRANZAK_API_KEY;
    else process.env.TRANZAK_API_KEY = originalKey;
    if (originalMode === undefined) delete process.env.TRANZAK_MODE;
    else process.env.TRANZAK_MODE = originalMode;
  }
});

test('Tranzak NatCash uses the official natcash payment method', async () => {
  const originalPost = axios.post;
  const originalKey = process.env.TRANZAK_API_KEY;
  const originalMode = process.env.TRANZAK_MODE;
  process.env.TRANZAK_API_KEY = 'tk_test_example';
  process.env.TRANZAK_MODE = 'test';
  try {
    let requestBody;
    axios.post = async (_url, body) => {
      requestBody = body;
      return {
        status: 201,
        data: {
          success: true,
          transaction_id: '17843268616390',
          status: 'processing',
          amount: '500.00',
          currency: 'HTG',
          payment_url: 'https://tranzak.co/pay/17843268616390'
        }
      };
    };
    const payment = await createTranzakPayment({
      amount: 500,
      orderId: 'BP-NATCASH',
      customerName: 'Boutique Piyay client',
      paymentMethod: 'natcash'
    });
    assert.equal(requestBody.payment_method, 'natcash');
    assert.equal(requestBody.currency, 'HTG');
    assert.equal(payment.transaction_id, '17843268616390');
  } finally {
    axios.post = originalPost;
    if (originalKey === undefined) delete process.env.TRANZAK_API_KEY;
    else process.env.TRANZAK_API_KEY = originalKey;
    if (originalMode === undefined) delete process.env.TRANZAK_MODE;
    else process.env.TRANZAK_MODE = originalMode;
  }
});

test('a partial Tranzak checkout payment is not recorded as a paid marketplace order', async () => {
  const originalGet = axios.get;
  const originalKey = process.env.TRANZAK_API_KEY;
  const originalMode = process.env.TRANZAK_MODE;
  process.env.TRANZAK_API_KEY = 'tk_test_partial_payment';
  process.env.TRANZAK_MODE = 'test';
  let confirmationCalls = 0;
  const supabase = {
    from(table) {
      assert.equal(table, 'marketplace_payments');
      return {
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({
          data: {
            order_group_id: 'BP-ORDER-500',
            payment_method: 'moncash',
            expected_amount: 500,
            currency: 'HTG',
            payment_status: 'pending_payment',
            provider_transaction_id: 'tranzak-partial'
          },
          error: null
        })
      };
    },
    async rpc() {
      confirmationCalls += 1;
      return { error: null };
    }
  };

  try {
    axios.get = async () => ({
      data: {
        success: true,
        data: {
          transaction_id: 'tranzak-partial',
          reference: 'BP-ORDER-500',
          status: 'completed',
          amount: 250,
          currency: 'HTG',
          payment_method: 'moncash'
        }
      }
    });

    await assert.rejects(
      () => confirmTranzakMarketplacePayment(supabase, 'BP-ORDER-500', 'tranzak-partial'),
      /does not match the order amount/
    );
    assert.equal(confirmationCalls, 0);
  } finally {
    axios.get = originalGet;
    if (originalKey === undefined) delete process.env.TRANZAK_API_KEY;
    else process.env.TRANZAK_API_KEY = originalKey;
    if (originalMode === undefined) delete process.env.TRANZAK_MODE;
    else process.env.TRANZAK_MODE = originalMode;
  }
});

test('Tranzak rejects a simulated checkout when configured for live mode', async () => {
  const originalPost = axios.post;
  const originalKey = process.env.TRANZAK_API_KEY;
  const originalMode = process.env.TRANZAK_MODE;
  process.env.TRANZAK_API_KEY = 'tk_live_example';
  process.env.TRANZAK_MODE = 'live';
  try {
    axios.post = async () => ({
      status: 201,
      data: {
        success: true,
        test_mode: true,
        simulated: true,
        transaction_id: '17843268616392',
        status: 'processing',
        amount: '500.00',
        currency: 'HTG',
        payment_url: 'https://tranzak.co/pay/17843268616392'
      }
    });
    await assert.rejects(() => createTranzakPayment({
      amount: 500,
      orderId: 'BP-LIVE-GUARD',
      customerName: 'Test',
      paymentMethod: 'moncash'
    }), /peman simulation pandan mòd live la aktive/);
  } finally {
    axios.post = originalPost;
    if (originalKey === undefined) delete process.env.TRANZAK_API_KEY;
    else process.env.TRANZAK_API_KEY = originalKey;
    if (originalMode === undefined) delete process.env.TRANZAK_MODE;
    else process.env.TRANZAK_MODE = originalMode;
  }
});

test('Tranzak SQL confirmation accepts MonCash and NatCash without duplicate ledger sales', () => {
  const migration = fs.readFileSync('supabase-migration-tranzak-marketplace-payments.sql', 'utf8');
  assert.match(migration, /v_payment\.payment_method NOT IN \('moncash', 'natcash'\)/);
  assert.match(migration, /lower\(COALESCE\(p_payment_method, ''\)\) NOT IN \('moncash', 'natcash'\)/);
  const grossSaleEntries = migration.match(/Gross sale clearing entry/g) || [];
  assert.equal(grossSaleEntries.length, 1);
});
