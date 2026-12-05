const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');
const { confirmFourPochMarketplacePaymentById } = require('./_fourpoch-marketplace');
const {
  getFourPochCredentials,
  getFourPochErrorMessage,
  verifyFourPochWebhookSignature
} = require('./_fourpoch-client');

const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceKey ? createClient(supabaseUrl, serviceKey, { realtime: { transport: ws } }) : null;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return respond(405, { error: 'Method not allowed' });
  if (!supabase) return respond(503, { error: 'Payment service is not configured' });

  let payload;
  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return respond(400, { error: 'Invalid webhook payload' });
  }
  let credentials;
  try {
    credentials = getFourPochCredentials();
  } catch (error) {
    console.error('4Poch webhook credentials are not configured:', error.message);
    return respond(503, { error: '4Poch webhook is not configured' });
  }
  if (!verifyFourPochWebhookSignature(payload, credentials.secretKey)) {
    return respond(401, { error: 'Invalid 4Poch webhook signature' });
  }
  if (payload.event !== 'payment.completed' || String(payload.status || '').toLowerCase() !== 'completed') {
    return respond(400, { error: 'Unsupported 4Poch webhook event' });
  }
  const paymentId = String(payload.payment_id || '').trim();
  if (!paymentId) return respond(400, { error: 'Payment ID is required' });

  try {
    const result = await confirmFourPochMarketplacePaymentById(supabase, paymentId);
    if (result.payment_status === 'unmatched') {
      console.warn('Ignoring unmatched 4Poch webhook payment ID.');
    }
    return respond(200, { received: true, payment_status: result.payment_status });
  } catch (error) {
    console.error('4Poch webhook verification failed:', error.message || error);
    return respond(502, {
      error: error.response ? getFourPochErrorMessage(error) : 'Unable to verify payment with 4Poch'
    });
  }
};

function respond(statusCode, payload) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  };
}
