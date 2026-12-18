const axios = require('axios');
const crypto = require('crypto');

const API_BASE_URL = 'https://4poch.com/api/gateway/v1';
const PAYMENT_REFERENCE_PREFIX = 'boutique-piyay-';

function getFourPochGatewayPaymentId(paymentId) {
  const value = String(paymentId || '').trim();
  return value.toLowerCase().startsWith(PAYMENT_REFERENCE_PREFIX)
    ? value.slice(PAYMENT_REFERENCE_PREFIX.length)
    : value;
}

function getBoutiquePiyayPaymentReference(paymentId) {
  const gatewayPaymentId = getFourPochGatewayPaymentId(paymentId);
  return gatewayPaymentId
    ? `${PAYMENT_REFERENCE_PREFIX}${gatewayPaymentId}`
    : '';
}

function getFourPochCredentials(env = process.env) {
  const apiKey = String(env.POCH_API_KEY || '').trim();
  const secretKey = String(env.POCH_SECRET_KEY || '').trim();
  if (!apiKey || !secretKey) {
    throw new Error('Fonksyon an pa jwenn kle 4Poch yo. Mete POCH_API_KEY ak POCH_SECRET_KEY nan anviwònman sèvè a.');
  }
  const isTestApiKey = apiKey.startsWith('test_gw_');
  const isTestSecretKey = secretKey.startsWith('test_sk_');
  const isLiveApiKey = apiKey.startsWith('gw_') && !isTestApiKey;
  const isLiveSecretKey = secretKey.startsWith('sk_') && !isTestSecretKey;
  if (!((isTestApiKey && isTestSecretKey) || (isLiveApiKey && isLiveSecretKey))) {
    throw new Error('Kle 4Poch yo pa matche: sèvi ak yon pè test_gw_/test_sk_ oswa yon pè gw_/sk_.');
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
  customerEmail,
  returnUrls
}) {
  const credentials = getFourPochCredentials();
  const defaults = getFourPochReturnUrls(orderId, checkoutReference);
  const redirectUrl = returnUrls?.redirectUrl || defaults.redirectUrl;
  const cancelUrl = returnUrls?.cancelUrl || defaults.cancelUrl;
  const response = await requestFourPoch('post', '/payments', {
    amount: Number(amount),
    currency: 'HTG',
    payment_method: '4poch_htg',
    redirect_url: redirectUrl,
    cancel_url: cancelUrl,
    customer_name: customerName || undefined,
    customer_phone: customerPhone || undefined,
    customer_email: customerEmail || undefined,
    description: `Boutique Piyay - ${orderId}`
  }, credentials);

  const payment = response.data?.data;
  if (response.data?.success !== true || !payment?.payment_id || !payment?.checkout_url) {
    throwGatewayResponseError(response);
  }
  assertFourPochCheckoutUrl(payment.checkout_url);
  return {
    payment_id: getBoutiquePiyayPaymentReference(payment.payment_id),
    gateway_payment_id: String(payment.payment_id),
    checkout_url: payment.checkout_url
  };
}

async function getFourPochPayment(paymentId) {
  const credentials = getFourPochCredentials();
  const gatewayPaymentId = getFourPochGatewayPaymentId(paymentId);
  const response = await requestFourPoch('get', `/payments/${encodeURIComponent(gatewayPaymentId)}`, undefined, credentials);
  const payment = response.data?.data;
  if (response.data?.success !== true || !payment?.payment_id) {
    throwGatewayResponseError(response);
  }
  return {
    ...payment,
    payment_id: getBoutiquePiyayPaymentReference(payment.payment_id)
  };
}

function isFourPochPaymentCompleted(payment) {
  return String(payment?.status || '').toLowerCase() === 'completed';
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

async function requestFourPoch(method, path, body, credentials = getFourPochCredentials()) {
  const config = {
    headers: {
      'X-API-Key': credentials.apiKey,
      'X-Secret-Key': credentials.secretKey,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    timeout: 15000
  };
  try {
    return method === 'post'
      ? await axios.post(`${API_BASE_URL}${path}`, body, config)
      : await axios.get(`${API_BASE_URL}${path}`, config);
  } catch (error) {
    if (error.response) {
      console.error('4Poch API request failed:', {
        status: error.response.status,
        response: error.response.data
      });
    }
    throw error;
  }
}

function throwGatewayResponseError(response) {
  console.error('4Poch API request failed:', {
    status: response.status,
    response: response.data
  });
  const error = new Error(response.data?.message || '4Poch pa retounen repons li te espere a.');
  error.response = { status: response.status, data: response.data };
  throw error;
}

function getFourPochErrorMessage(error) {
  const status = Number(error?.response?.status);
  const responseBody = error?.response?.data;
  const messages = {
    400: '4Poch rejte paramèt peman yo (400).',
    401: '4Poch pa aksepte kle API yo (401). Verifye POCH_API_KEY, POCH_SECRET_KEY ak mòd sandbox lan.',
    404: '4Poch pa jwenn resous peman an (404).',
    429: '4Poch limite demann yo (429). Tann yon ti moman epi eseye ankò.',
    500: '4Poch gen yon pwoblèm sou sèvè li (500). Eseye ankò pita.'
  };
  const baseMessage = messages[status] || `4Poch pa t kapab prepare peman an (HTTP ${status || 'enkoni'}).`;
  const detail = typeof responseBody?.message === 'string' ? responseBody.message.trim() : '';
  return detail ? `${baseMessage} Detay: ${detail}` : baseMessage;
}

function verifyFourPochWebhookSignature(payload, secretKey) {
  const signature = String(payload?.signature || '');
  if (!/^[a-f0-9]{64}$/i.test(signature) || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return false;
  }
  const { signature: _signature, ...unsignedPayload } = payload;
  const expected = crypto.createHmac('sha256', secretKey).update(JSON.stringify(unsignedPayload)).digest();
  const provided = Buffer.from(signature, 'hex');
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}

module.exports = {
  PAYMENT_REFERENCE_PREFIX,
  getFourPochGatewayPaymentId,
  getBoutiquePiyayPaymentReference,
  getFourPochCredentials,
  getFourPochReturnUrls,
  createFourPochPayment,
  getFourPochPayment,
  isFourPochPaymentCompleted,
  isFourPochPaymentRetryable,
  getFourPochErrorMessage,
  verifyFourPochWebhookSignature
};
