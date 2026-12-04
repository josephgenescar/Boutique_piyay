const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const {
  getFourPochCredentials,
  getFourPochReturnUrls,
  createFourPochPayment,
  isFourPochPaymentCompleted,
  isFourPochPaymentRetryable
} = require('../netlify/functions/_fourpoch-client');

test('4Poch credentials are required and return URLs retain order references', () => {
  assert.throws(() => getFourPochCredentials({}), /FOURPOCH_API_KEY/);
  assert.deepEqual(getFourPochCredentials({
    FOURPOCH_API_KEY: ' test_api ',
    FOURPOCH_SECRET_KEY: ' test_secret '
  }), { apiKey: 'test_api', secretKey: 'test_secret' });

  const { redirectUrl, cancelUrl } = getFourPochReturnUrls(
    'BP-ABC1234567',
    '123e4567-e89b-12d3-a456-426614174000',
    { SITE_ORIGIN: 'https://shop.example' }
  );
  assert.equal(new URL(redirectUrl).searchParams.get('order_id'), 'BP-ABC1234567');
  assert.equal(new URL(redirectUrl).searchParams.get('checkout_ref'), '123e4567-e89b-12d3-a456-426614174000');
  assert.equal(new URL(cancelUrl).searchParams.get('cancelled'), '1');
});

test('4Poch checkout creates a MonCash payment and rejects untrusted redirect URLs', async () => {
  const originalPost = axios.post;
  const originalEnv = {
    FOURPOCH_API_KEY: process.env.FOURPOCH_API_KEY,
    FOURPOCH_SECRET_KEY: process.env.FOURPOCH_SECRET_KEY,
    SITE_ORIGIN: process.env.SITE_ORIGIN
  };
  process.env.FOURPOCH_API_KEY = 'test_api';
  process.env.FOURPOCH_SECRET_KEY = 'test_secret';
  process.env.SITE_ORIGIN = 'https://shop.example';
  try {
    let requestBody;
    axios.post = async (_url, body) => {
      requestBody = body;
      return {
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
      checkoutReference: '123e4567-e89b-12d3-a456-426614174000'
    });
    assert.equal(result.payment_id, '4poch_test_123');
    assert.equal(requestBody.payment_method, 'moncash');
    assert.equal(requestBody.amount, 125);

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
  assert.equal(isFourPochPaymentRetryable({ status: 'failed' }), true);
  assert.equal(isFourPochPaymentRetryable({ status: 'pending' }), false);
});
