const {
  getTranzakPayment,
  isTranzakPaymentCompleted,
  getTranzakErrorMessage
} = require('./_tranzak-client');
const { sendTransactionalEvent, getProfileEmails } = require('./_transactional-event-email');

async function confirmTranzakMarketplacePayment(supabase, orderGroupId, transactionId) {
  const { data: storedPayment, error: paymentError } = await supabase
    .from('marketplace_payments')
    .select('order_group_id,payment_method,expected_amount,currency,payment_status,provider_transaction_id')
    .eq('order_group_id', orderGroupId)
    .maybeSingle();
  if (paymentError) throw paymentError;
  if (!storedPayment
    || !['moncash', 'natcash'].includes(storedPayment.payment_method)
    || storedPayment.provider_transaction_id !== String(transactionId)) {
    throw new Error('Tranzak payment does not match the stored order.');
  }

  const gatewayPayment = await getTranzakPayment(transactionId);
  if (!isTranzakPaymentCompleted(gatewayPayment)) {
    return {
      payment_status: storedPayment.payment_status,
      gateway_status: gatewayPayment.status || 'pending'
    };
  }
  if (String(gatewayPayment.reference || '') !== String(orderGroupId)
    || String(gatewayPayment.transaction_id) !== String(transactionId)) {
    throw new Error('Tranzak returned a different order or transaction reference.');
  }

  const amount = Number(gatewayPayment.amount);
  const expectedAmount = Number(storedPayment.expected_amount);
  const gatewayCurrency = String(gatewayPayment.currency || '').toUpperCase();
  const gatewayMethod = String(gatewayPayment.payment_method || '').toLowerCase();
  if (!Number.isFinite(amount)
    || Math.round(amount * 100) !== Math.round(expectedAmount * 100)
    || gatewayCurrency !== String(storedPayment.currency).toUpperCase()
    || !['moncash', 'natcash'].includes(gatewayMethod)
    || storedPayment.payment_method !== gatewayMethod) {
    throw new Error('Completed Tranzak payment does not match the order amount, currency, or method.');
  }

  const { error } = await supabase.rpc('confirm_tranzak_marketplace_payment', {
    p_order_group_id: orderGroupId,
    p_payment_id: String(transactionId),
    p_amount: amount,
    p_currency: gatewayCurrency,
    p_payment_method: gatewayMethod
  });
  if (error) throw error;

  sendPaymentConfirmedEmails(supabase, orderGroupId).catch((emailError) => {
    console.error('Unable to start Tranzak payment confirmation emails:', emailError);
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
    html: `<p>Peman pou kòmand <strong>${escapeEmailHtml(orderGroupId)}</strong> te konfime ak Tranzak. Nouvo estati kòmand la ap bay machann yo ak kliyan an.</p>`
  });
}

function escapeEmailHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

module.exports = {
  confirmTranzakMarketplacePayment,
  getTranzakErrorMessage
};
