const axios = require('axios');

const API_BASE_URL = 'https://4poch.com/api/gateway/v1';

function getFourPochCredentials(env = process.env) {
  const apiKey = String(env.FOURPOCH_API_KEY || '').trim();
  const secretKey = String(env.FOURPOCH_SECRET_KEY || '').trim();
  if (!apiKey || !secretKey) {
    throw new Error('Fonksyon an pa jwenn kle 4Poch yo. Pou Netlify Dev lokal, mete FOURPOCH_API_KEY ak FOURPOCH_SECRET_KEY nan fichye .env ki nan rasin pwojè a, epi rekòmanse Netlify Dev.');
  }
  return { apiKey, secretKey };
}

function getFourPochReturnUrls(orderId, checkoutReference, env = process.env) {
  const siteOrigin = String(env.SITE_ORIGIN || env.URL || 'https://boutique-piyay.netlify.app').split(',')[0].trim();
  const redirectUrl = new URL('/merci.html', siteOrigin);
  const cancelUrl = new URL('/merci.html', siteOrigin);
  for (const url of [redirectUrl, cancelUrl]) {
    url.searchParams.set('order_id', orderId);
    url.searchParams.set('checkout_ref', checkoutReference);
  }
  cancelUrl.searchParams.set('cancelled', '1');
  return { redirectUrl: redirectUrl.href, cancelUrl: cancelUrl.href };
}

async function createFourPochPayment({
  amount,
  orderId,
  checkoutReference,
  customerName,
  customerPhone,
  customerEmail
}) {
  const credentials = getFourPochCredentials();
  const { redirectUrl, cancelUrl } = getFourPochReturnUrls(orderId, checkoutReference);
  const response = await axios.post(`${API_BASE_URL}/payments`, {
    amount: Number(amount),
    currency: 'HTG',
    payment_method: 'moncash',
    redirect_url: redirectUrl,
    cancel_url: cancelUrl,
    customer_name: customerName || undefined,
    customer_phone: customerPhone || undefined,
    customer_email: customerEmail || undefined,
    description: `Boutique Piyay - ${orderId}`
  }, {
    headers: {
      'X-API-Key': credentials.apiKey,
      'X-Secret-Key': credentials.secretKey,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    timeout: 15000
  });

  const payment = response.data?.data;
  if (response.data?.success !== true || !payment?.payment_id || !payment?.checkout_url) {
    throw new Error(response.data?.message || '4Poch pa retounen lyen checkout la.');
  }
  assertFourPochCheckoutUrl(payment.checkout_url);
  return {
    payment_id: String(payment.payment_id),
    checkout_url: payment.checkout_url
  };
}

async function getFourPochPayment(paymentId) {
  const credentials = getFourPochCredentials();
  const response = await axios.get(`${API_BASE_URL}/payments/${encodeURIComponent(String(paymentId))}`, {
    headers: {
      'X-API-Key': credentials.apiKey,
      'X-Secret-Key': credentials.secretKey,
      Accept: 'application/json'
    },
    timeout: 15000
  });
  const payment = response.data?.data;
  if (response.data?.success !== true || !payment?.payment_id) {
    throw new Error(response.data?.message || '4Poch pa t kapab jwenn detay peman an.');
  }
  return payment;
}

function isFourPochPaymentCompleted(payment) {
  return ['completed', 'successful', 'success', 'paid'].includes(String(payment?.status || '').toLowerCase());
}

function isFourPochPaymentRetryable(payment) {
  return ['failed', 'cancelled', 'canceled', 'expired'].includes(String(payment?.status || '').toLowerCase());
}

function assertFourPochCheckoutUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.hostname !== '4poch.com'
    || url.port || url.username || url.password) {
    throw new Error('4Poch te retounen yon lyen checkout ki pa valab.');
  }
}

module.exports = {
  getFourPochCredentials,
  getFourPochReturnUrls,
  createFourPochPayment,
  getFourPochPayment,
  isFourPochPaymentCompleted,
  isFourPochPaymentRetryable
};
