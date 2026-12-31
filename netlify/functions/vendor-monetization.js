const crypto = require('crypto');
const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');
const {
  retrieveMoncashTransaction,
  getTransactionDetails,
  isVerifiedMoncashPayment
} = require('./_moncash-client');
const {
  getTranzakCredentials,
  createTranzakPayment,
  getTranzakPayment,
  isTranzakPaymentCompleted,
  isTranzakPaymentRetryable,
  getTranzakErrorMessage
} = require('./_tranzak-client');
const {
  getFourPochPayment,
  isFourPochPaymentCompleted,
  isFourPochPaymentRetryable,
  getBoutiquePiyayPaymentReference
} = require('./_fourpoch-client');
const { sendTransactionalEvent, getProfileEmails } = require('./_transactional-event-email');

const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceKey
  ? createClient(supabaseUrl, serviceKey, { realtime: { transport: ws } })
  : null;
const allowedOrigins = (process.env.SITE_ORIGIN || 'https://boutiquepiyay.com')
  .split(',').map((origin) => origin.trim());

exports.handler = async (event) => {
  const origin = event.headers.origin || event.headers.Origin || '';
  const headers = {
    'Access-Control-Allow-Origin': allowedOrigins.includes(origin) ? origin : allowedOrigins[0],
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
    Vary: 'Origin'
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers };
  if (event.httpMethod !== 'POST') return respond(405, { error: 'Method not allowed' }, headers);
  if (!supabase) return respond(500, { error: 'Payment service is not configured' }, headers);

  try {
    const token = String(event.headers.authorization || event.headers.Authorization || '')
      .replace(/^Bearer\s+/i, '').trim();
    if (!token) return respond(401, { error: 'Sign in to manage seller payments.' }, headers);
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !authData?.user) return respond(401, { error: 'Invalid login session' }, headers);

    const body = JSON.parse(event.body || '{}');
    let result;
    switch (body.action) {
      case 'subscription-status':
        result = await getSubscriptionStatus(authData.user.id);
        break;
      case 'create-subscription-payment':
        result = await createSubscriptionPayment(authData.user.id, body.payment_method);
        break;
      case 'verify-subscription-payment':
        result = await verifyPayment({
          orderId: body.order_id,
          ownerId: authData.user.id,
          table: 'vendor_subscription_payments',
          ownerColumn: 'user_id',
          amount: 1000,
          rpc: 'confirm_vendor_subscription_payment',
          providerColumn: 'payment_provider',
          paymentMethodColumn: 'payment_method'
        });
        break;
      case 'create-promotion-payment':
        result = await createPromotionPayment(authData.user.id, body);
        break;
      case 'verify-promotion-payment':
        result = await verifyPayment({
          orderId: body.order_id,
          ownerId: authData.user.id,
          table: 'product_promotions',
          ownerColumn: 'seller_id',
          amount: 500,
          rpc: 'confirm_product_promotion_payment',
          providerColumn: 'payment_provider',
          paymentMethodColumn: 'payment_method'
        });
        break;
      default:
        return respond(400, { error: 'Invalid payment action' }, headers);
    }
    return respond(200, result, headers);
  } catch (error) {
    console.error('Seller monetization request failed:', {
      code: error.code || null,
      constraint: error.constraint || null,
      message: error.message
    });
    const failure = getSellerPaymentFailure(error);
    return respond(failure.statusCode, { error: failure.message }, headers);
  }
};

async function getSubscriptionStatus(userId, client = supabase) {
  const { data, error } = await client.from('vendor_subscriptions')
    .select('status,trial_ends_at,current_period_end,referred_by_affiliate_id')
    .eq('user_id', userId).maybeSingle();
  if (error) throw error;
  if (!data) return { subscription: null };
  const { data: pendingRows, error: pendingError } = await client.from('vendor_subscription_payments')
    .select('order_id,status,payment_method').eq('user_id', userId).eq('status', 'pending')
    .order('created_at', { ascending: false }).limit(1);
  if (pendingError) throw pendingError;
  const dueAt = data.status === 'trial' ? data.trial_ends_at : data.current_period_end;
  const dueTime = dueAt ? Date.parse(dueAt) : NaN;
  const graceEndsAt = Number.isFinite(dueTime) ? new Date(dueTime + 7 * 86400000).toISOString() : null;
  const now = Date.now();
  const graceEndTime = Number.isFinite(dueTime) ? dueTime + 7 * 86400000 : NaN;
  const displayedStatus = data.status === 'canceled' ? 'canceled'
    : now > graceEndTime ? 'inactive'
      : now > dueTime ? 'past_due' : data.status;
  return {
    subscription: {
      ...data,
      status: displayedStatus,
      due_at: dueAt,
      grace_ends_at: graceEndsAt,
      can_pay: data.status !== 'canceled' && Number.isFinite(dueTime) && now >= dueTime - 7 * 86400000
    },
    pending_payment: pendingRows?.[0] || null
  };
}

async function createSubscriptionPayment(userId, requestedPaymentMethod = 'moncash', {
  client = supabase,
  createTranzak = createTranzakPayment,
  getTranzakConfig = getTranzakCredentials,
  env = process.env
} = {}) {
  const paymentMethod = String(requestedPaymentMethod || 'moncash').toLowerCase();
  if (!['moncash', 'natcash'].includes(paymentMethod)) {
    throw publicError(400, 'Choose MonCash or NatCash for the Tranzak payment.');
  }
  const { data: profile, error: profileError } = await client.from('profiles')
    .select('role,is_active_seller').eq('id', userId).maybeSingle();
  if (profileError) throw profileError;
  if (profile?.role !== 'seller' || profile.is_active_seller !== true) {
    throw publicError(403, 'Only approved active sellers can renew their subscription.');
  }

  const { subscription } = await getSubscriptionStatus(userId, client);
  if (!subscription) throw publicError(409, 'Seller subscription is not set up yet.');
  if (!subscription.can_pay) {
    throw publicError(409, 'Your next 1,000 HTG payment is not due yet.');
  }

  const { data: previousRows, error: previousError } = await client.from('vendor_subscription_payments')
    .select('id,order_id,status,payment_url,payment_provider,payment_method,created_at')
    .eq('user_id', userId).in('status', ['creating', 'pending'])
    .order('created_at', { ascending: false }).limit(1);
  if (previousError) throw previousError;
  const previous = previousRows?.[0];
  if (previous?.status === 'pending') {
    if (previous.payment_provider !== 'tranzak') {
      throw publicError(409, 'An older subscription payment is still pending. Verify it before opening a new Tranzak payment.');
    }
    if ((previous.payment_method || 'moncash') !== paymentMethod) {
      throw publicError(409, `A ${previous.payment_method || 'moncash'} payment is already pending. Finish or verify it before choosing the other method.`);
    }
    return {
      status: 'pending',
      order_id: previous.order_id,
      redirect_url: previous.payment_url,
      payment_method: paymentMethod
    };
  }
  if (previous?.status === 'creating'
    && Date.now() - Date.parse(previous.created_at) < 2 * 60 * 1000) {
    return { status: 'creating', order_id: previous.order_id };
  }
  try {
    getTranzakConfig();
  } catch (error) {
    throw publicError(503, error.message);
  }
  if (previous?.status === 'creating') {
    const { error } = await client.from('vendor_subscription_payments')
      .update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', previous.id);
    if (error) throw error;
  }

  const orderId = `SUB-${crypto.randomUUID()}`;
  const { data: payment, error: insertError } = await client.from('vendor_subscription_payments')
    .insert({
      user_id: userId,
      order_id: orderId,
      expected_amount: 1000,
      currency: 'HTG',
      payment_provider: 'tranzak',
      payment_method: paymentMethod,
      status: 'creating'
    })
    .select('id').single();
  if (insertError) {
    if (insertError.code === '23505') {
      throw publicError(409, 'A subscription payment is already being prepared. Please retry shortly.');
    }
    throw insertError;
  }

  try {
    const redirect = new URL('/dashboard.html', String(env.SITE_ORIGIN || env.URL || 'https://boutiquepiyay.com')
      .split(',')[0].trim());
    redirect.searchParams.set('subscription_payment', '1');
    redirect.searchParams.set('order_id', orderId);
    const cancel = new URL(redirect.href);
    cancel.searchParams.set('cancelled', '1');
    const providerPayment = await createTranzak({
      amount: 1000,
      orderId,
      customerName: 'Boutique Piyay vendeur',
      paymentMethod,
      metadata: { payment_type: 'vendor_subscription', user_id: userId },
      returnUrl: redirect.href,
      cancelUrl: cancel.href
    });
    const redirectUrl = providerPayment.payment_url || providerPayment.checkout_url;
    const transactionId = providerPayment.transaction_id || providerPayment.payment_id;
    if (!redirectUrl || !transactionId) {
      throw publicError(502, 'Tranzak pa retounen yon lyen peman konplè.');
    }
    const { error } = await client.from('vendor_subscription_payments')
      .update({
        status: 'pending',
        payment_url: redirectUrl,
        provider_transaction_id: transactionId,
        updated_at: new Date().toISOString()
      })
      .eq('id', payment.id).eq('status', 'creating');
    if (error) throw error;
    return { status: 'pending', order_id: orderId, redirect_url: redirectUrl, payment_method: paymentMethod };
  } catch (error) {
    const { error: updateError } = await client.from('vendor_subscription_payments')
      .update({ status: 'failed', updated_at: new Date().toISOString() })
      .eq('id', payment.id).eq('status', 'creating');
    if (updateError) throw updateError;
    if (!error.publicMessage) {
      error.publicMessage = error.response ? getTranzakErrorMessage(error) : error.message;
      error.statusCode = error.statusCode || (error.response ? 502 : 500);
    }
    throw error;
  }
}

async function createPromotionPayment(userId, body, {
  client = supabase,
  createTranzak = createTranzakPayment,
  getTranzakConfig = getTranzakCredentials,
  createFourPoch = null,
  getFourPochConfig = null,
  env = process.env
} = {}) {
  const productId = String(body.product_id || '');
  const paymentProvider = 'tranzak';
  const promotionPaymentMethod = String(body.payment_method || 'moncash').toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(productId)) {
    throw publicError(400, 'Product is invalid.');
  }
  if (!['moncash', 'natcash'].includes(promotionPaymentMethod)) {
    throw publicError(400, 'Choose MonCash or NatCash for the Tranzak checkout.');
  }
  if (body.payment_provider && String(body.payment_provider).toLowerCase() !== paymentProvider) {
    throw publicError(400, 'Product promotions must use the Tranzak checkout.');
  }
  const selectedConfig = getFourPochConfig || getTranzakConfig;
  try {
    selectedConfig();
  } catch (error) {
    throw publicError(503, error.message);
  }

  const { data: product, error: productError } = await client.from('user_products')
    .select('id,seller_id,stock,is_approved,affiliate_enabled').eq('id', productId).maybeSingle();
  if (productError) throw productError;
  if (!product || product.seller_id !== userId || product.is_approved !== true
    || Number(product.stock) < 1) {
    throw publicError(404, 'This approved, in-stock product is not available for promotion.');
  }
  if (product.affiliate_enabled) {
    throw publicError(409, 'Disable product affiliate sales before purchasing a homepage promotion.');
  }

  const { data: activeSubscriptions, error: subscriptionError } = await client.rpc(
    'is_seller_subscription_current', { p_seller_id: userId }
  );
  if (subscriptionError) throw subscriptionError;
  if (activeSubscriptions !== true) throw publicError(403, 'Renew your seller subscription before promoting products.');

  const { data: activeRows, error: activeError } = await client.from('product_promotions')
    .select('id').eq('product_id', productId).in('status', ['paid', 'sponsored'])
    .gt('expires_at', new Date().toISOString()).limit(1);
  if (activeError) throw activeError;
  if (activeRows?.length) throw publicError(409, 'This product already has an active homepage promotion.');

  const { data: openRows, error: openError } = await client.from('product_promotions')
    .select('id,order_id,status,payment_url,payment_provider,payment_method,created_at')
    .eq('product_id', productId).in('status', ['creating', 'pending'])
    .order('created_at', { ascending: false }).limit(1);
  if (openError) throw openError;
  const previous = openRows?.[0];
  if (previous && (previous.payment_provider || 'moncash') !== paymentProvider) {
    throw publicError(409, 'A payment is already open with a different provider. Finish or verify it first.');
  }
  const previousPaymentMethod = String(previous?.payment_method || 'moncash').toLowerCase();
  if (previous && previousPaymentMethod !== promotionPaymentMethod) {
    const previousMethodLabel = previousPaymentMethod === 'natcash' ? 'NatCash' : 'MonCash';
    throw publicError(409, `A ${previousMethodLabel} payment is already open. Finish or verify it before choosing the other method.`);
  }
  if (previous?.status === 'pending') {
    return {
      status: 'pending',
      order_id: previous.order_id,
      redirect_url: previous.payment_url,
      payment_provider: previous.payment_provider,
      payment_method: previous.payment_method || 'moncash'
    };
  }
  if (previous?.status === 'creating'
    && Date.now() - Date.parse(previous.created_at) < 2 * 60 * 1000) {
    return { status: 'creating', order_id: previous.order_id };
  }
  if (previous?.status === 'creating') {
    const { error } = await client.from('product_promotions')
      .update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', previous.id);
    if (error) throw error;
  }

  const orderId = `PROMO-${crypto.randomUUID()}`;
  const { data: promotion, error: insertError } = await client.from('product_promotions')
    .insert({
      product_id: product.id,
      seller_id: userId,
      order_id: orderId,
      payment_provider: paymentProvider,
      payment_method: promotionPaymentMethod,
      expected_amount: 500,
      status: 'creating'
    })
    .select('id').single();
  if (insertError) {
    if (insertError.code === '23505') {
      throw publicError(409, 'A promotion payment is already being prepared for this product.');
    }
    const constraintDetails = [
      insertError.constraint,
      insertError.message,
      insertError.details
    ].filter(Boolean).join(' ');
    if (insertError.code === '23514'
      && constraintDetails.includes('product_promotions_expected_amount_check')) {
      throw publicError(
        503,
        'Supabase is rejecting the 500 HTG promotion amount. Apply the separate Tranzak promotion amount-check SQL migration, then try again.'
      );
    }
    throw insertError;
  }

  try {
    const siteOrigin = String(env.SITE_ORIGIN || env.URL || 'https://boutiquepiyay.com')
      .split(',')[0].trim();
    const redirect = new URL('/dashboard.html', siteOrigin);
    redirect.searchParams.set('promotion_payment', '1');
    redirect.searchParams.set('order_id', orderId);
    const cancel = new URL(redirect.href);
    cancel.searchParams.set('cancelled', '1');
    const createPayment = createFourPoch || createTranzak;
    const payment = await createPayment({
      amount: 500,
      orderId,
      customerName: 'Boutique Piyay seller',
      paymentMethod: promotionPaymentMethod,
      metadata: { promotion_id: promotion.id },
      returnUrl: redirect.href,
      cancelUrl: cancel.href
    });
    const paymentUrl = payment.payment_url || payment.checkout_url;
    const transactionId = payment.transaction_id || payment.payment_id;
    if (!paymentUrl || !transactionId) throw publicError(502, 'The payment gateway returned an incomplete payment response.');
    const { error } = await client.from('product_promotions')
      .update({
        status: 'pending',
        payment_url: paymentUrl,
        provider_transaction_id: transactionId,
        updated_at: new Date().toISOString()
      })
      .eq('id', promotion.id).eq('status', 'creating');
    if (error) throw error;
    return {
      status: 'pending',
      order_id: orderId,
      redirect_url: paymentUrl,
      payment_provider: paymentProvider,
      payment_method: promotionPaymentMethod
    };
  } catch (error) {
    const { error: updateError } = await client.from('product_promotions')
      .update({ status: 'failed', updated_at: new Date().toISOString() })
      .eq('id', promotion.id).eq('status', 'creating');
    if (updateError) throw updateError;
    if (paymentProvider === 'tranzak' && !error.publicMessage) {
      error.publicMessage = error.response ? getTranzakErrorMessage(error) : error.message;
      error.statusCode = error.statusCode || (error.response ? 502 : 500);
    }
    throw error;
  }
}

async function verifyPayment({
  orderId,
  ownerId,
  table,
  ownerColumn,
  amount,
  rpc,
  providerColumn,
  paymentMethodColumn,
  client = supabase
}) {
  const id = String(orderId || '');
  if (!id || id.length > 100) throw publicError(400, 'Payment reference is invalid.');
  const columns = ['id', 'order_id', 'expected_amount', 'status', 'provider_transaction_id'];
  if (providerColumn) columns.push(providerColumn, 'currency');
  if (paymentMethodColumn) columns.push(paymentMethodColumn);
  const { data: payment, error: paymentError } = await client.from(table)
    .select(columns.join(','))
    .eq('order_id', id).eq(ownerColumn, ownerId).maybeSingle();
  if (paymentError) throw paymentError;
  if (!payment) throw publicError(404, 'Payment was not found.');
  if (payment.status === 'paid') return { status: 'paid', order_id: id };
  if (payment.status === 'failed' || payment.status === 'expired' || payment.status === 'canceled') {
    return { status: 'failed', order_id: id };
  }
  if (payment.status !== 'pending') throw publicError(409, 'This payment is not awaiting confirmation.');
  if (Number(payment.expected_amount) !== amount) {
    throw publicError(409, 'The saved payment amount does not match the required amount.');
  }

  if (providerColumn && payment[providerColumn] === 'tranzak') {
    const paymentId = String(payment.provider_transaction_id || '');
    if (!paymentId) throw publicError(409, 'The Tranzak payment reference is missing.');
    const transaction = await getTranzakPayment(paymentId);
    if (String(transaction.transaction_id) !== paymentId) {
      throw publicError(502, 'Tranzak returned a different payment reference.');
    }
    if (isTranzakPaymentRetryable(transaction)) {
      const { error } = await client.from(table).update({
        status: 'failed',
        updated_at: new Date().toISOString()
      }).eq('id', payment.id).eq('status', 'pending');
      if (error) throw error;
      return { status: 'failed', order_id: id };
    }
    if (!isTranzakPaymentCompleted(transaction)) {
      return { status: 'pending', order_id: id };
    }
    const gatewayAmount = Number(transaction.amount);
    const gatewayCurrency = String(transaction.currency || '').toUpperCase();
    const gatewayMethod = String(transaction.payment_method || '').toLowerCase();
    if (!Number.isFinite(gatewayAmount)
      || Math.round(gatewayAmount * 100) !== Math.round(amount * 100)
      || gatewayCurrency !== String(payment.currency || '').toUpperCase()
      || !['moncash', 'natcash'].includes(gatewayMethod)
      || (paymentMethodColumn && gatewayMethod !== String(payment[paymentMethodColumn] || 'moncash').toLowerCase())) {
      throw publicError(409, 'The completed Tranzak payment does not match the required amount, currency, or method.');
    }
    const { error } = await client.rpc(rpc, {
      p_order_id: id,
      p_provider_transaction_id: paymentId
    });
    if (error) throw error;
    sendSellerPaymentEmail(client, ownerId, table, id).catch((error) => {
      console.error('Unable to start seller payment email:', error);
    });
    return { status: 'paid', order_id: id };
  }

  if (providerColumn && payment[providerColumn] === '4poch') {
    const paymentId = String(payment.provider_transaction_id || '');
    if (!paymentId) throw publicError(409, 'The 4Poch payment reference is missing.');
    const transaction = await getFourPochPayment(paymentId);
    if (getBoutiquePiyayPaymentReference(String(transaction.payment_id))
      !== getBoutiquePiyayPaymentReference(paymentId)) {
      throw publicError(502, '4Poch returned a different payment reference.');
    }
    if (isFourPochPaymentRetryable(transaction)) {
      const { error } = await client.from(table).update({
        status: 'failed',
        updated_at: new Date().toISOString()
      }).eq('id', payment.id).eq('status', 'pending');
      if (error) throw error;
      return { status: 'failed', order_id: id };
    }
    if (!isFourPochPaymentCompleted(transaction)) {
      return { status: 'pending', order_id: id };
    }
    const gatewayAmount = Number(transaction.amount);
    const gatewayCurrency = String(transaction.currency || '').toUpperCase();
    const gatewayMethod = String(transaction.payment_method || '').toLowerCase();
    if (!Number.isFinite(gatewayAmount)
      || Math.round(gatewayAmount * 100) !== Math.round(amount * 100)
      || gatewayCurrency !== String(payment.currency || '').toUpperCase()
      || !['4poch_htg', 'moncash'].includes(gatewayMethod)) {
      throw publicError(409, 'The completed 4Poch payment does not match the required amount, currency, or method.');
    }
    const { error } = await client.rpc(rpc, {
      p_order_id: id,
      p_provider_transaction_id: getBoutiquePiyayPaymentReference(paymentId)
    });
    if (error) throw error;
    sendSellerPaymentEmail(client, ownerId, table, id).catch((error) => {
      console.error('Unable to start seller payment email:', error);
    });
    return { status: 'paid', order_id: id };
  }

  const transaction = await retrieveMoncashTransaction(id);
  if (!isVerifiedMoncashPayment(transaction, id, amount)) {
    return { status: 'pending', order_id: id };
  }
  const details = getTransactionDetails(transaction);
  const { error } = await client.rpc(rpc, {
    p_order_id: id,
    p_provider_transaction_id: details.transactionId
  });
  if (error) throw error;
  sendSellerPaymentEmail(client, ownerId, table, id).catch((error) => {
    console.error('Unable to start seller payment email:', error);
  });
  return { status: 'paid', order_id: id };
}

async function sendSellerPaymentEmail(database, ownerId, table, orderId) {
  const vendorEmails = await getProfileEmails(database, [ownerId]);
  const label = table === 'vendor_subscription_payments'
    ? 'Abònman machann'
    : table === 'product_promotions'
      ? 'Piblisite pwodwi'
      : 'Peman machann';
  await sendTransactionalEvent({
    supabase: database,
    eventType: 'seller_payment_confirmed',
    vendorEmails,
    subject: `${label} konfime - ${orderId}`,
    html: `<p>Peman ${label.toLowerCase()} pou referans <strong>${String(orderId).replace(/[&<>"']/g, '')}</strong> te konfime sou Boutique Piyay.</p>`,
  });
}

function publicError(statusCode, publicMessage) {
  const error = new Error(publicMessage);
  error.statusCode = statusCode;
  error.publicMessage = publicMessage;
  return error;
}

function getSellerPaymentFailure(error) {
  if (error.publicMessage) {
    return {
      statusCode: error.statusCode || 500,
      message: error.publicMessage
    };
  }

  if (error.code === '23514'
    && error.constraint === 'product_promotions_expected_amount_check') {
    return {
      statusCode: 503,
      message: 'Supabase is rejecting the 500 HTG promotion amount. Apply the separate Tranzak promotion amount-check SQL migration, then try again.'
    };
  }

  if (['42P01', '42703', '42883'].includes(error.code)) {
    return {
      statusCode: 503,
      message: 'Seller payment database setup is incomplete. Apply the required seller monetization and promotion migrations in Supabase, then try again.'
    };
  }

  if (error.code === '42501') {
    return {
      statusCode: 503,
      message: 'Supabase denied the seller payment service access. The site administrator must check the server-side service role configuration.'
    };
  }

  return {
    statusCode: 500,
    message: 'Unable to process this seller payment.'
  };
}

function respond(statusCode, body, headers) {
  return { statusCode, headers, body: JSON.stringify(body) };
}

exports.verifyPayment = verifyPayment;
exports.createPromotionPayment = createPromotionPayment;
exports.createSubscriptionPayment = createSubscriptionPayment;
exports.getSellerPaymentFailure = getSellerPaymentFailure;
