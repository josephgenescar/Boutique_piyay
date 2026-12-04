const axios = require('axios');

const headers = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers };
  if (event.httpMethod !== 'POST') return respond(405, { error: 'Method Not Allowed' });

  try {
    const body = JSON.parse(event.body || '{}');
    const amount = Number(body.amount);
    const orderId = String(body.orderId || '').trim();
    if (!Number.isFinite(amount) || amount < 0.01) return respond(400, { error: 'Montan peman an pa valab.' });
    if (!orderId) return respond(400, { error: 'Referans kòmand lan obligatwa.' });

    const fourPochApiKey = String(process.env.FOURPOCH_API_KEY || '').trim();
    const fourPochSecretKey = String(process.env.FOURPOCH_SECRET_KEY || '').trim();
    if (fourPochApiKey && fourPochSecretKey) {
      return await createFourPochPayment({ amount, orderId, fourPochApiKey, fourPochSecretKey });
    }

    return await createDirectMoncashPayment({ amount, orderId });
  } catch (error) {
    console.error('MonCash payment creation error:', {
      message: error.message,
      status: error.response?.status,
      data: error.response?.data
    });
    return respond(error.response?.status || 500, {
      error: error.response?.data?.message || error.response?.data?.error_description || error.message || 'Peman an pa t kapab kreye.'
    });
  }
};

async function createFourPochPayment({ amount, orderId, fourPochApiKey, fourPochSecretKey }) {
  const redirectUrl = String(process.env.FOURPOCH_REDIRECT_URL || `${process.env.URL || 'https://boutique-piyay.netlify.app'}/merci.html`).trim();
  const cancelUrl = String(process.env.FOURPOCH_CANCEL_URL || `${process.env.URL || 'https://boutique-piyay.netlify.app'}/peye.html`).trim();
  const response = await axios.post('https://4poch.com/api/gateway/v1/payments', {
    amount,
    currency: 'HTG',
    payment_method: 'moncash',
    redirect_url: redirectUrl,
    cancel_url: cancelUrl,
    description: `Boutique Piyay - ${orderId}`
  }, {
    headers: {
      'X-API-Key': fourPochApiKey,
      'X-Secret-Key': fourPochSecretKey,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    timeout: 15000
  });

  const payment = response.data?.data;
  if (!payment?.checkout_url) throw new Error('4Poch pa retounen lyen peman an.');
  return respond(200, { redirectURL: payment.checkout_url, payment_id: payment.payment_id, provider: '4poch' });
}

async function createDirectMoncashPayment({ amount, orderId }) {
  const clientId = String(process.env.MONCASH_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.MONCASH_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) throw new Error('Kle peman yo poko configure sou Netlify.');

  const isProduction = String(process.env.MONCASH_ENV || 'sandbox').toLowerCase() === 'production';
  const apiBaseUrl = String(process.env.MONCASH_API_BASE_URL || (isProduction
    ? ''
    : 'https://sandbox.moncashbutton.digicelgroup.com/Api')).replace(/\/+$/, '');
  const checkoutBaseUrl = String(process.env.MONCASH_CHECKOUT_BASE_URL || (isProduction
    ? ''
    : 'https://sandbox.moncashbutton.digicelgroup.com/MonCash-middleware/Checkout')).replace(/\/+$/, '');
  if (!apiBaseUrl || !checkoutBaseUrl) throw new Error('URL production MonCash yo poko configure.');

  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const tokenResponse = await axios.post(`${apiBaseUrl}/oauth/token`, null, {
    params: { grant_type: 'client_credentials' },
    headers: { Authorization: `Basic ${credentials}`, Accept: 'application/json' },
    timeout: 15000
  });
  const accessToken = tokenResponse.data?.access_token;
  if (!accessToken) throw new Error('MonCash pa retounen yon access token.');

  const paymentResponse = await axios.post(`${apiBaseUrl}/v1/CreatePayment`, {
    amount,
    orderId
  }, {
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    timeout: 15000
  });
  const paymentToken = paymentResponse.data?.payment_token?.token || paymentResponse.data?.token;
  if (!paymentToken) throw new Error('MonCash pa retounen checkout token.');

  return respond(200, {
    redirectURL: `${checkoutBaseUrl}/${encodeURIComponent(String(paymentToken))}`,
    provider: 'direct-moncash'
  });
}

function respond(statusCode, body) {
  return { statusCode, headers, body: JSON.stringify(body) };
}
