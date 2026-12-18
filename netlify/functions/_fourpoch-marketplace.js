const {
  getFourPochPayment,
  isFourPochPaymentCompleted,
  getBoutiquePiyayPaymentReference,
  getFourPochGatewayPaymentId
} = require('./_fourpoch-client');
const { sendTransactionalEvent, getProfileEmails } = require('./_transactional-event-email');

async function confirmFourPochMarketplacePayment(supabase, orderGroupId, paymentId) {
  const { data: storedPayment, error: paymentError } = await supabase.from('marketplace_payments')
    .select('order_group_id,payment_method,expected_amount,currency,payment_status,provider_transaction_id')
    .eq('order_group_id', orderGroupId)
    .maybeSingle();
  if (paymentError) throw paymentError;
  const prefixedPaymentId = getBoutiquePiyayPaymentReference(paymentId);
  const storedPaymentId = getBoutiquePiyayPaymentReference(storedPayment?.provider_transaction_id);
  if (!storedPayment || storedPayment.payment_method !== 'moncash'
    || storedPaymentId !== prefixedPaymentId) {
    throw new Error('4Poch payment does not match the stored order.');
  }

  const gatewayPayment = await getFourPochPayment(paymentId);
  if (String(gatewayPayment.payment_id) !== prefixedPaymentId) {
    throw new Error('4Poch returned a different payment ID.');
  }
  if (!isFourPochPaymentCompleted(gatewayPayment)) {
    return { payment_status: storedPayment.payment_status, gateway_status: gatewayPayment.status || 'pending' };
  }

  const amount = Number(gatewayPayment.amount);
  const expectedAmount = Number(storedPayment.expected_amount);
  const gatewayMethod = String(gatewayPayment.payment_method || '').toLowerCase();
  if (!Number.isFinite(amount) || Math.round(amount * 100) !== Math.round(expectedAmount * 100)
    || String(gatewayPayment.currency || '').toUpperCase() !== String(storedPayment.currency).toUpperCase()
    || !['4poch_htg', 'moncash'].includes(gatewayMethod)) {
    throw new Error('Completed 4Poch payment does not match the order amount, currency, or method.');
  }

  const { error: confirmationError } = await supabase.rpc('confirm_fourpoch_marketplace_payment', {
    p_order_group_id: orderGroupId,
    p_payment_id: prefixedPaymentId,
    p_amount: amount,
    p_currency: String(gatewayPayment.currency).toUpperCase(),
    p_payment_method: 'moncash'
  });
  if (confirmationError) throw confirmationError;
  sendPaymentConfirmedEmails(supabase, orderGroupId).catch((error) => {
    console.error('Unable to start payment confirmation emails:', error);
  });
  return { payment_status: 'paid', gateway_status: gatewayPayment.status };
}

async function sendPaymentConfirmedEmails(supabase, orderGroupId) {
  const { data: orders, error } = await supabase
    .from('orders')
    .select('seller_id,customer_email,order_items,amount')
    .eq('order_group_id', orderGroupId);
  if (error) throw error;
  const customerEmails = [...new Set((orders || []).map((order) => order.customer_email).filter(Boolean))];
  const sellerIds = [...new Set((orders || []).map((order) => order.seller_id).filter(Boolean))];
  const vendorEmails = await getProfileEmails(supabase, sellerIds);
  await sendTransactionalEvent({
    supabase,
    eventType: 'payment_confirmed',
    customerEmails,
    vendorEmails,
    subject: `Peman konfime - Kòmand ${orderGroupId}`,
    html: `<p>Peman pou kòmand <strong>${escapeEmailHtml(orderGroupId)}</strong> te konfime. Nouvo estati kòmand la ap bay machann yo ak kliyan an.</p>`,
  });
}

function escapeEmailHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

async function confirmFourPochMarketplacePaymentById(supabase, paymentId) {
  const gatewayPaymentId = getFourPochGatewayPaymentId(paymentId);
  const prefixedPaymentId = getBoutiquePiyayPaymentReference(gatewayPaymentId);
  let { data, error } = await supabase.from('marketplace_payments')
    .select('order_group_id')
    .eq('provider_transaction_id', prefixedPaymentId)
    .maybeSingle();
  if (!error && !data && gatewayPaymentId !== prefixedPaymentId) {
    const legacyLookup = await supabase.from('marketplace_payments')
      .select('order_group_id')
      .eq('provider_transaction_id', gatewayPaymentId)
      .maybeSingle();
    data = legacyLookup.data;
    error = legacyLookup.error;
  }
  if (error) throw error;
  if (!data) return { payment_status: 'unmatched', gateway_status: null };
  return confirmFourPochMarketplacePayment(supabase, data.order_group_id, paymentId);
}

module.exports = {
  confirmFourPochMarketplacePayment,
  confirmFourPochMarketplacePaymentById
};
