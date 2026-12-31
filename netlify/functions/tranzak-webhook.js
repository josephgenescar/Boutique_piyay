const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');
const {
  getTranzakWebhookSecret,
  verifyTranzakWebhookSignature
} = require('./_tranzak-client');

const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceKey
  ? createClient(supabaseUrl, serviceKey, { realtime: { transport: ws } })
  : null;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return respond(405, { error: 'Method not allowed' });
  if (!supabase) return respond(503, { error: 'Payment service is not configured' });

  let secret;
  try {
    secret = getTranzakWebhookSecret();
  } catch (error) {
    return respond(503, { error: error.message });
  }

  const rawBody = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64')
    : Buffer.from(event.body || '', 'utf8');
  const signature = event.headers?.['x-tranzak-signature']
    || event.headers?.['X-Tranzak-Signature']
    || '';
  if (!verifyTranzakWebhookSignature(rawBody, signature, secret)) {
    return respond(401, { error: 'Invalid Tranzak webhook signature' });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return respond(400, { error: 'Invalid webhook payload' });
  }

  const eventName = String(payload.event || event.headers?.['x-tranzak-event'] || '');
  const transaction = payload.data || {};
  const transactionId = String(transaction.transaction_id || '').trim();
  if (!transactionId) return respond(400, { error: 'Transaction ID is required' });
  const failureEvents = ['payment.failed', 'payment.cancelled', 'payment.canceled', 'payment.expired'];
  if (eventName !== 'payment.success' && !failureEvents.includes(eventName)) {
    return respond(400, { error: 'Unsupported Tranzak webhook event' });
  }
  if (eventName === 'payment.success' && String(transaction.status || '').toLowerCase() !== 'completed') {
    return respond(400, { error: 'Tranzak success event is not completed' });
  }

  try {
    const registrationResult = await processVendorPayment({
      table: 'vendor_registration_payments',
      rpc: 'confirm_vendor_registration_payment',
      transactionId,
      transaction,
      eventName: failureEvents.includes(eventName) ? 'payment.failed' : eventName,
      amount: 1000
    });
    if (registrationResult === 'processed') return respond(200, { received: true });

    const subscriptionResult = await processVendorPayment({
      table: 'vendor_subscription_payments',
      rpc: 'confirm_vendor_subscription_payment',
      transactionId,
      transaction,
      eventName: failureEvents.includes(eventName) ? 'payment.failed' : eventName,
      amount: 1000
    });
    if (subscriptionResult === 'processed') return respond(200, { received: true });

    const { data: promotion, error: promotionError } = await supabase
      .from('product_promotions')
      .select('id,order_id,status,expected_amount,currency')
      .eq('provider_transaction_id', transactionId)
      .maybeSingle();
    if (promotionError) throw promotionError;
    if (promotion) {
      if (failureEvents.includes(eventName)) {
        await supabase.from('product_promotions')
          .update({ status: 'failed', updated_at: new Date().toISOString() })
          .eq('id', promotion.id).eq('status', 'pending');
      } else if (eventName === 'payment.success') {
        await supabase.rpc('confirm_product_promotion_payment', {
          p_order_id: promotion.order_id,
          p_provider_transaction_id: transactionId
        });
      }
    }

    const { data: orderPayment, error: orderPaymentError } = await supabase
      .from('marketplace_payments')
      .select('order_group_id')
      .eq('provider_transaction_id', transactionId)
      .maybeSingle();
    if (orderPaymentError) throw orderPaymentError;
    if (orderPayment?.order_group_id) {
      if (eventName === 'payment.success') {
        if (String(transaction.reference || '') !== String(orderPayment.order_group_id)) {
          return respond(400, { error: 'Tranzak reference does not match the stored order' });
        }
        await supabase.rpc('confirm_tranzak_marketplace_payment', {
          p_order_group_id: orderPayment.order_group_id,
          p_payment_id: transactionId,
          p_amount: Number(transaction.amount),
          p_currency: String(transaction.currency || 'HTG').toUpperCase(),
          p_payment_method: String(transaction.payment_method || 'moncash').toLowerCase()
        });
      }
    }

    return respond(200, { received: true });
  } catch (error) {
    console.error('Tranzak webhook processing failed:', error.message || error);
    return respond(502, { error: 'Unable to process Tranzak webhook' });
  }
};

function respond(statusCode, payload) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  };
}

async function processVendorPayment({ table, rpc, transactionId, transaction, eventName, amount }) {
  const { data: payment, error } = await supabase.from(table)
    .select('id,order_id,status,expected_amount,currency,payment_provider,payment_method')
    .eq('provider_transaction_id', transactionId)
    .maybeSingle();
  if (error) throw error;
  if (!payment || payment.payment_provider !== 'tranzak') return 'not-found';
  if (eventName === 'payment.failed') {
    const { error: updateError } = await supabase.from(table)
      .update({ status: 'failed', updated_at: new Date().toISOString() })
      .eq('id', payment.id).eq('status', 'pending');
    if (updateError) throw updateError;
    return 'processed';
  }
  const gatewayAmount = Number(transaction.amount);
  if (String(transaction.reference || '') !== payment.order_id
    || !Number.isFinite(gatewayAmount)
    || Math.round(gatewayAmount * 100) !== Math.round(Number(payment.expected_amount || amount) * 100)
    || String(transaction.currency || '').toUpperCase() !== String(payment.currency || 'HTG').toUpperCase()
    || !['moncash', 'natcash'].includes(String(transaction.payment_method || '').toLowerCase())
    || String(transaction.payment_method || '').toLowerCase()
      !== String(payment.payment_method || 'moncash').toLowerCase()) {
    throw new Error('Tranzak vendor payment webhook does not match the stored payment');
  }
  const { error: confirmError } = await supabase.rpc(rpc, {
    p_order_id: payment.order_id,
    p_provider_transaction_id: transactionId
  });
  if (confirmError) throw confirmError;
  return 'processed';
}
