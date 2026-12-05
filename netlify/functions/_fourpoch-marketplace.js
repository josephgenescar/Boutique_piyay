const {
  getFourPochPayment,
  isFourPochPaymentCompleted
} = require('./_fourpoch-client');

async function confirmFourPochMarketplacePayment(supabase, orderGroupId, paymentId) {
  const { data: storedPayment, error: paymentError } = await supabase.from('marketplace_payments')
    .select('order_group_id,payment_method,expected_amount,currency,payment_status,provider_transaction_id')
    .eq('order_group_id', orderGroupId)
    .maybeSingle();
  if (paymentError) throw paymentError;
  if (!storedPayment || storedPayment.payment_method !== 'moncash'
    || storedPayment.provider_transaction_id !== paymentId) {
    throw new Error('4Poch payment does not match the stored order.');
  }

  const gatewayPayment = await getFourPochPayment(paymentId);
  if (String(gatewayPayment.payment_id) !== paymentId) {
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
    p_payment_id: paymentId,
    p_amount: amount,
    p_currency: String(gatewayPayment.currency).toUpperCase(),
    p_payment_method: 'moncash'
  });
  if (confirmationError) throw confirmationError;
  return { payment_status: 'paid', gateway_status: gatewayPayment.status };
}

async function confirmFourPochMarketplacePaymentById(supabase, paymentId) {
  const { data, error } = await supabase.from('marketplace_payments')
    .select('order_group_id')
    .eq('provider_transaction_id', paymentId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { payment_status: 'unmatched', gateway_status: null };
  return confirmFourPochMarketplacePayment(supabase, data.order_group_id, paymentId);
}

module.exports = {
  confirmFourPochMarketplacePayment,
  confirmFourPochMarketplacePaymentById
};
