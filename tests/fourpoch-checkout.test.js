const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const crypto = require('crypto');
const {
  getFourPochCredentials,
  getFourPochReturnUrls,
  createFourPochPayment,
  getFourPochPayment,
  getFourPochErrorMessage,
  getBoutiquePiyayPaymentReference,
  getFourPochGatewayPaymentId,
  isFourPochPaymentCompleted,
  isFourPochPaymentRetryable,
  verifyFourPochWebhookSignature
} = require('../netlify/functions/_fourpoch-client');
const { confirmFourPochMarketplacePayment } = require('../netlify/functions/_fourpoch-marketplace');

test('4Poch credentials are required and return URLs retain order references', () => {
  assert.equal(getBoutiquePiyayPaymentReference('4poch_test_123'), 'boutique-piyay-4poch_test_123');
  assert.equal(getFourPochGatewayPaymentId('boutique-piyay-4poch_test_123'), '4poch_test_123');
  assert.throws(() => getFourPochCredentials({}), /POCH_API_KEY/);
  assert.deepEqual(getFourPochCredentials({
    POCH_API_KEY: ' test_gw_example ',
    POCH_SECRET_KEY: ' test_sk_example '
  }), { apiKey: 'test_gw_example', secretKey: 'test_sk_example' });
  assert.throws(() => getFourPochCredentials({
    POCH_API_KEY: 'test_gw_example',
    POCH_SECRET_KEY: 'sk_live_example'
  }), /pa matche/);

  const { redirectUrl, cancelUrl } = getFourPochReturnUrls(
    'BP-ABC1234567',
    '123e4567-e89b-12d3-a456-426614174000',
    { SITE_ORIGIN: 'https://shop.example' }
  );
  assert.equal(new URL(redirectUrl).searchParams.get('order_id'), 'BP-ABC1234567');
  assert.equal(new URL(redirectUrl).searchParams.get('checkout_ref'), '123e4567-e89b-12d3-a456-426614174000');
  assert.equal(new URL(cancelUrl).searchParams.get('cancelled'), '1');
});

test('4Poch checkout creates an HTG payment with both headers and rejects untrusted redirect URLs', async () => {
  const originalPost = axios.post;
  const originalEnv = {
    POCH_API_KEY: process.env.POCH_API_KEY,
    POCH_SECRET_KEY: process.env.POCH_SECRET_KEY,
    SITE_ORIGIN: process.env.SITE_ORIGIN
  };
  process.env.POCH_API_KEY = 'test_gw_example';
  process.env.POCH_SECRET_KEY = 'test_sk_example';
  process.env.SITE_ORIGIN = 'https://shop.example';
  try {
    let requestBody;
    let requestUrl;
    let requestConfig;
    axios.post = async (url, body, config) => {
      requestUrl = url;
      requestBody = body;
      requestConfig = config;
      return {
        status: 201,
        data: {
          success: true,
          data: {
            payment_id: '4poch_test_123',
            checkout_url: 'https://4poch.com/gateway/pay/4poch_test_123'
          }
        }
      };
    };
    const result = await createFourPochPayment({
      amount: 125,
      orderId: 'BP-ABC1234567',
      checkoutReference: '123e4567-e89b-12d3-a456-426614174000',
      returnUrls: {
        redirectUrl: 'https://shop.example/dashboard.html?promotion_payment=1',
        cancelUrl: 'https://shop.example/dashboard.html?promotion_payment=1&cancelled=1'
      }
    });
    assert.equal(result.payment_id, 'boutique-piyay-4poch_test_123');
    assert.equal(result.gateway_payment_id, '4poch_test_123');
    assert.equal(requestBody.payment_method, '4poch_htg');
    assert.equal(requestBody.amount, 125);
    assert.equal(requestBody.currency, 'HTG');
    assert.equal(requestBody.redirect_url, 'https://shop.example/dashboard.html?promotion_payment=1');
    assert.equal(requestBody.cancel_url, 'https://shop.example/dashboard.html?promotion_payment=1&cancelled=1');
    assert.equal(requestConfig.headers['X-API-Key'], 'test_gw_example');
    assert.equal(requestConfig.headers['X-Secret-Key'], 'test_sk_example');
    assert.equal(requestConfig.headers.Authorization, undefined);
    assert.equal(requestUrl, 'https://4poch.com/api/gateway/v1/payments');

    for (const checkout_url of ['https://attacker.example/pay', 'https://4poch.com:8443/pay']) {
      axios.post = async () => ({
        data: {
          success: true,
          data: { payment_id: '4poch_test_456', checkout_url }
        }
      });
      await assert.rejects(() => createFourPochPayment({
        amount: 125,
        orderId: 'BP-ABC1234567',
        checkoutReference: '123e4567-e89b-12d3-a456-426614174000'
      }), /checkout ki pa valab/);
    }
  } finally {
    axios.post = originalPost;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('gateway statuses distinguish completed and retryable payments', () => {
  assert.equal(isFourPochPaymentCompleted({ status: 'completed' }), true);
  assert.equal(isFourPochPaymentCompleted({ status: 'pending' }), false);
  assert.equal(isFourPochPaymentCompleted({ status: 'paid' }), false);
  assert.equal(isFourPochPaymentRetryable({ status: 'failed' }), true);
  assert.equal(isFourPochPaymentRetryable({ status: 'pending' }), false);
});

test('4Poch errors include readable HTTP status guidance and gateway details', () => {
  for (const status of [400, 401, 404, 429, 500]) {
    const message = getFourPochErrorMessage({
      response: { status, data: { success: false, message: 'gateway detail' } }
    });
    assert.match(message, new RegExp(`\\(${status}\\)`));
    assert.match(message, /gateway detail/);
  }
});

test('4Poch status lookup also sends both gateway headers to the required API path', async () => {
  const originalGet = axios.get;
  const originalEnv = {
    POCH_API_KEY: process.env.POCH_API_KEY,
    POCH_SECRET_KEY: process.env.POCH_SECRET_KEY
  };
  process.env.POCH_API_KEY = 'test_gw_example';
  process.env.POCH_SECRET_KEY = 'test_sk_example';
  try {
    let requestUrl;
    let requestConfig;
    axios.get = async (url, config) => {
      requestUrl = url;
      requestConfig = config;
      return { data: { success: true, data: { payment_id: '4poch_test_123', status: 'completed' } } };
    };
    const payment = await getFourPochPayment('4poch_test_123');
    assert.equal(payment.payment_id, 'boutique-piyay-4poch_test_123');
    assert.equal(payment.status, 'completed');
    assert.equal(requestUrl, 'https://4poch.com/api/gateway/v1/payments/4poch_test_123');
    assert.equal(requestConfig.headers['X-API-Key'], 'test_gw_example');
    assert.equal(requestConfig.headers['X-Secret-Key'], 'test_sk_example');
  } finally {
    axios.get = originalGet;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('completed sandbox payments are confirmed from the gateway status, not the checkout link', async () => {
  const originalGet = axios.get;
  const originalEnv = {
    POCH_API_KEY: process.env.POCH_API_KEY,
    POCH_SECRET_KEY: process.env.POCH_SECRET_KEY
  };
  process.env.POCH_API_KEY = 'test_gw_example';
  process.env.POCH_SECRET_KEY = 'test_sk_example';
  try {
    axios.get = async () => ({
      data: {
        success: true,
        data: {
          payment_id: 'boutique-piyay-4poch_sandbox_completed',
          amount: 125,
          currency: 'HTG',
          payment_method: '4poch_htg',
          status: 'completed'
        }
      }
    });
    const calls = [];
    const storedPayment = {
      order_group_id: 'BP-ABC1234567',
      payment_method: 'moncash',
      expected_amount: 125,
      currency: 'HTG',
      payment_status: 'pending_payment',
      provider_transaction_id: '4poch_sandbox_completed'
    };
    const query = {
      select() { return this; },
      eq() { return this; },
      async maybeSingle() { return { data: storedPayment, error: null }; }
    };
    const supabase = {
      from() { return query; },
      async rpc(name, params) {
        calls.push({ name, params });
        return { error: null };
      }
    };

    const result = await confirmFourPochMarketplacePayment(
      supabase,
      'BP-ABC1234567',
      '4poch_sandbox_completed'
    );
    assert.equal(result.payment_status, 'paid');
    assert.equal(calls[0].name, 'confirm_fourpoch_marketplace_payment');
    assert.equal(calls[0].params.p_payment_method, 'moncash');
    assert.equal(calls[0].params.p_payment_id, 'boutique-piyay-4poch_sandbox_completed');
  } finally {
    axios.get = originalGet;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('4Poch webhook signature is checked against the payload without its signature field', () => {
  const secretKey = 'test_sk_webhook';
  const payload = {
    event: 'payment.completed',
    payment_id: '4poch_test_123',
    amount: 125,
    currency: 'HTG',
    status: 'completed'
  };
  const signature = crypto.createHmac('sha256', secretKey)
    .update(JSON.stringify(payload))
    .digest('hex');
  assert.equal(verifyFourPochWebhookSignature({ ...payload, signature }, secretKey), true);
  assert.equal(verifyFourPochWebhookSignature({ ...payload, amount: 126, signature }, secretKey), false);
  assert.equal(verifyFourPochWebhookSignature({ ...payload, signature: 'invalid' }, secretKey), false);
});
