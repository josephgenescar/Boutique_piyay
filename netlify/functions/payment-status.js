const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');
const { confirmTranzakMarketplacePayment, getTranzakErrorMessage } = require('./_tranzak-marketplace');
const { confirmFourPochMarketplacePayment } = require('./_fourpoch-marketplace');

const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceKey ? createClient(supabaseUrl, serviceKey, { realtime: { transport: ws } }) : null;
const allowedOrigins = (process.env.SITE_ORIGIN || 'https://boutique-piyay.netlify.app').split(',').map((origin) => origin.trim());

exports.handler = async (event) => {
  const requestOrigin = event.headers.origin || event.headers.Origin || '';
  const headers = {
    'Access-Control-Allow-Origin': allowedOrigins.includes(requestOrigin) ? requestOrigin : allowedOrigins[0],
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Vary': 'Origin',
    'Content-Type': 'application/json'
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers };
  if (event.httpMethod !== 'GET') return respond(405, { error: 'Method not allowed' }, headers);
  if (!supabase) return respond(503, { error: 'Payment service is not configured' }, headers);

  const params = event.queryStringParameters || {};
  const orderGroupId = String(params.order_id || '');
  const checkoutReference = String(params.checkout_ref || '');
  if (!/^BP-[A-F0-9]{10}$/i.test(orderGroupId) || !/^[0-9a-f-]{36}$/i.test(checkoutReference)) {
    return respond(400, { error: 'Order reference is invalid.' }, headers);
  }

  try {
    const { data: request, error: requestError } = await supabase.from('order_creation_requests')
      .select('response')
      .eq('idempotency_key', checkoutReference)
      .maybeSingle();
    if (requestError) throw requestError;
    if (request?.response?.order_group_id !== orderGroupId) {
      return respond(404, { error: 'Order not found.' }, headers);
    }

    const { data: payment, error: paymentError } = await supabase.from('marketplace_payments')
      .select('payment_status,expected_amount,currency,provider_transaction_id')
      .eq('order_group_id', orderGroupId)
      .maybeSingle();
    if (paymentError) throw paymentError;
    if (!payment) return respond(404, { error: 'Order payment was not found.' }, headers);

    let status = payment.payment_status;
    let gatewayStatus = null;
    if (payment.provider_transaction_id && status !== 'paid') {
      const isLegacyFourPoch = String(payment.provider_transaction_id).startsWith('boutique-piyay-')
        || String(payment.provider_transaction_id).startsWith('4poch');
      const verified = isLegacyFourPoch
        ? await confirmFourPochMarketplacePayment(supabase, orderGroupId, payment.provider_transaction_id)
        : await confirmTranzakMarketplacePayment(supabase, orderGroupId, payment.provider_transaction_id);
      status = verified.payment_status;
      gatewayStatus = verified.gateway_status;
    }

    return respond(200, {
      order_id: orderGroupId,
      payment_status: status,
      gateway_status: gatewayStatus,
      amount: Number(payment.expected_amount),
      currency: payment.currency
    }, headers);
  } catch (error) {
    console.error('Unable to verify Tranzak payment return:', error.message || error);
    return respond(502, {
      error: error.response
        ? getTranzakErrorMessage(error)
        : 'Nou pa t kapab verifye peman an kounye a. Eseye rechaje paj la.'
    }, headers);
  }
};

function respond(statusCode, payload, headers) {
  return { statusCode, headers, body: JSON.stringify(payload) };
}
