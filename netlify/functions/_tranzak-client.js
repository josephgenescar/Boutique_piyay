const axios = require('axios');
const crypto = require('crypto');

const API_BASE_URL = 'https://tranzak.co/api/gateway/v1';

function getTranzakCredentials(env = process.env) {
  const apiKey = String(env.TRANZAK_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('Fonksyon an pa jwenn kle Tranzak la. Mete TRANZAK_API_KEY nan anviwònman sèvè a.');
  }
  const keyMode = /^tk_(test|live)_/i.exec(apiKey)?.[1]?.toLowerCase();
  if (!keyMode) {
    throw new Error('Kle Tranzak la pa valab. Sèvi ak yon kle tk_test_ oswa tk_live_.');
  }
  const configuredMode = String(env.TRANZAK_MODE || '').trim().toLowerCase();
  if (!['test', 'live'].includes(configuredMode)) {
    throw new Error('Mete TRANZAK_MODE sou test oswa live nan anviwònman sèvè a.');
  }
  if (configuredMode !== keyMode) {
    throw new Error('TRANZAK_MODE pa matche ak mòd kle Tranzak la.');
  }
  return { apiKey, mode: keyMode };
}

function getTranzakWebhookSecret(env = process.env) {
  const secret = String(env.TRANZAK_WEBHOOK_SECRET || '').trim();
  if (!secret) throw new Error('TRANZAK_WEBHOOK_SECRET pa configure.');
  return secret;
}

async function createTranzakPayment({
  amount,
  orderId,
  customerName,
  customerPhone,
  customerEmail,
  paymentMethod = 'moncash',
  metadata,
  returnUrl,
  cancelUrl
}) {
  const credentials = getTranzakCredentials();
  const body = {
    amount: Number(amount),
    currency: 'HTG',
    payment_method: paymentMethod,
    customer_name: customerName || 'Boutique Piyay kliyan',
    customer_phone: customerPhone || undefined,
    customer_email: customerEmail || undefined,
    reference: orderId,
    description: `Boutique Piyay - ${orderId}`,
    metadata: metadata || undefined
  };
  const response = await axios.post(`${API_BASE_URL}/payments`, body, {
    headers: {
      'X-Api-Key': credentials.apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    timeout: 15000
  });
  if (credentials.mode === 'live' && (response.data?.test_mode === true || response.data?.simulated === true)) {
    const error = new Error('Tranzak te retounen yon peman simulation pandan mòd live la aktive.');
    error.publicMessage = true;
    throw error;
  }
  if (response.data?.success !== true
    || !response.data?.transaction_id
    || !response.data?.payment_url) {
    throwTranzakResponseError(response);
  }
  let paymentUrl;
  try {
    paymentUrl = new URL(response.data.payment_url);
  } catch {
    const error = new Error('Tranzak pa retounen yon URL peman ki valab.');
    error.publicMessage = true;
    throw error;
  }
  if (paymentUrl.protocol !== 'https:' || paymentUrl.port
    || paymentUrl.username || paymentUrl.password || !paymentUrl.hostname) {
    const error = new Error('Tranzak retounen yon lyen peman ki pa an sekirite.');
    error.publicMessage = true;
    throw error;
  }
  return {
    transaction_id: String(response.data.transaction_id),
    payment_id: String(response.data.transaction_id),
    status: String(response.data.status || 'pending'),
    amount: String(response.data.amount),
    currency: String(response.data.currency || 'HTG'),
    checkout_url: response.data.payment_url,
    payment_url: response.data.payment_url
  };
}

async function getTranzakPayment(transactionId) {
  const credentials = getTranzakCredentials();
  const response = await axios.get(
    `${API_BASE_URL}/payments/${encodeURIComponent(String(transactionId))}`,
    {
      headers: { 'X-Api-Key': credentials.apiKey, Accept: 'application/json' },
      timeout: 15000
    }
  );
  return normalizeTranzakPayment(response.data);
}

async function verifyTranzakPayment(transactionId) {
  const credentials = getTranzakCredentials();
  const response = await axios.post(
    `${API_BASE_URL}/payments/${encodeURIComponent(String(transactionId))}/verify`,
    {},
    {
      headers: {
        'X-Api-Key': credentials.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      timeout: 15000
    }
  );
  const data = response.data?.data;
  if (response.data?.success !== true || !data) throwTranzakResponseError(response);
  return {
    transaction_id: String(data.transaction_id || transactionId),
    status: String(data.status || 'pending')
  };
}

function normalizeTranzakPayment(payload) {
  const data = payload?.data || payload;
  if (payload?.success === false) throwTranzakResponseError({ status: 400, data: payload });
  if (!data?.transaction_id) throwTranzakResponseError({ status: 502, data: payload });
  return data;
}

function isTranzakPaymentCompleted(payment) {
  return String(payment?.status || '').toLowerCase() === 'completed';
}

function isTranzakPaymentRetryable(payment) {
  return ['failed', 'cancelled', 'canceled', 'expired']
    .includes(String(payment?.status || '').toLowerCase());
}

function isMatchingTranzakPayment(payment, {
  transactionId,
  reference,
  amount,
  currency = 'HTG',
  paymentMethods = ['moncash', 'natcash']
}) {
  const paymentAmount = Number(payment?.amount);
  return String(payment?.transaction_id || '') === String(transactionId)
    && String(payment?.reference || '') === String(reference)
    && Number.isFinite(paymentAmount)
    && Math.round(paymentAmount * 100) === Math.round(Number(amount) * 100)
    && String(payment?.currency || '').toUpperCase() === String(currency).toUpperCase()
    && paymentMethods.includes(String(payment?.payment_method || '').toLowerCase());
}

function verifyTranzakWebhookSignature(rawBody, signature, secret) {
  if (!rawBody || !signature || !secret) return false;
  const expected = crypto.createHmac('sha256', secret)
    .update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8'))
    .digest('hex');
  const supplied = String(signature).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(supplied) || supplied.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(expected, 'hex'));
}

function getTranzakErrorMessage(error) {
  const status = Number(error?.response?.status);
  const responseBody = error?.response?.data;
  const message = typeof responseBody?.message === 'string'
    ? responseBody.message
    : typeof responseBody?.error === 'string'
      ? responseBody.error
      : '';
  const messages = {
    400: 'Tranzak rejte demann peman an (400).',
    401: 'Kle Tranzak la pa valab (401).',
    403: 'Sit Tranzak la pa aktive oswa kle a pa otorize (403).',
    404: 'Tranzak pa jwenn tranzaksyon an (404).',
    422: 'Done peman Tranzak yo pa valab (422).',
    429: 'Tranzak limite demann yo (429). Eseye ankò apre yon ti moman.',
    500: 'Sèvè Tranzak la gen yon pwoblèm (500).'
  };
  const base = messages[status] || `Tranzak pa t kapab trete demann an (HTTP ${status || 'enkoni'}).`;
  return message ? `${base} Detay: ${message}` : base;
}

function throwTranzakResponseError(response) {
  const error = new Error(response.data?.message || 'Tranzak pa retounen repons li te espere a.');
  error.response = { status: response.status, data: response.data };
  throw error;
}

module.exports = {
  API_BASE_URL,
  getTranzakCredentials,
  getTranzakWebhookSecret,
  createTranzakPayment,
  getTranzakPayment,
  verifyTranzakPayment,
  isTranzakPaymentCompleted,
  isTranzakPaymentRetryable,
  isMatchingTranzakPayment,
  verifyTranzakWebhookSignature,
  getTranzakErrorMessage
};
