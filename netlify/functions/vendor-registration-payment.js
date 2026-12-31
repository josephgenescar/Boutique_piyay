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
  isMatchingTranzakPayment,
  getTranzakErrorMessage
} = require('./_tranzak-client');
const { sendTransactionalEvent } = require('./_transactional-event-email');

const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceKey ? createClient(supabaseUrl, serviceKey, { realtime: { transport: ws } }) : null;
const allowedOrigins = (process.env.SITE_ORIGIN || 'https://boutiquepiyay.com')
  .split(',').map((origin) => origin.trim());
const userIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const orderIdPattern = /^VND-[0-9a-f-]{36}$/i;

exports.handler = async (event) => {
  const origin = event.headers.origin || event.headers.Origin || '';
  const headers = {
    'Access-Control-Allow-Origin': allowedOrigins.includes(origin) ? origin : allowedOrigins[0],
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
    'Vary': 'Origin'
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers };
  if (event.httpMethod !== 'POST') return respond(405, { error: 'Method not allowed' }, headers);
  if (!supabase) return respond(500, { error: 'Vendor registration payment service is not configured' }, headers);

  try {
    const body = JSON.parse(event.body || '{}');
    if (body.action === 'create') return await createPayment(body, headers);
    if (body.action === 'verify') return await verifyPayment(body, headers);
    return respond(400, { error: 'Invalid payment action' }, headers);
  } catch (error) {
    console.error('Vendor registration payment request failed:', error.message);
    return respond(500, { error: 'Unable to process the vendor registration payment request' }, headers);
  }
};

async function createPayment(body, headers, {
  client = supabase,
  createTranzak = createTranzakPayment,
  getTranzakConfig = getTranzakCredentials,
  env = process.env
} = {}) {
  const userId = String(body.user_id || '');
  const accessKey = String(body.access_key || '');
  const paymentMethod = String(body.payment_method || 'moncash').toLowerCase();
  if (!userIdPattern.test(userId) || accessKey.length < 24 || accessKey.length > 200) {
    return respond(400, { error: 'Vendor registration payment details are invalid' }, headers);
  }
  if (!['moncash', 'natcash'].includes(paymentMethod)) {
    return respond(400, { error: 'Chwazi MonCash oswa NatCash pou peye atravè Tranzak.' }, headers);
  }

  const { data: userResult, error: userError } = await client.auth.admin.getUserById(userId);
  if (userError) throw userError;
  if (userResult.user?.user_metadata?.vendor_registration_payment_key !== accessKey) {
    return respond(403, { error: 'Vendor registration payment access is invalid' }, headers);
  }

  const { data: application, error: applicationError } = await client.from('vendor_applications')
    .select('id,user_id,status').eq('user_id', userId).maybeSingle();
  if (applicationError) throw applicationError;
  if (!application || application.status !== 'pending') {
    return respond(409, { error: 'This vendor application is not awaiting registration payment' }, headers);
  }

  const { data: previousPayments, error: previousPaymentsError } = await client.from('vendor_registration_payments')
    .select('id,order_id,status,payment_url,payment_provider,payment_method,created_at')
    .eq('application_id', application.id)
    .order('created_at', { ascending: false })
    .limit(1);
  if (previousPaymentsError) throw previousPaymentsError;
  const previous = previousPayments?.[0];
  if (previous?.status === 'paid') return respond(200, { status: 'paid', order_id: previous.order_id }, headers);
  if (previous?.status === 'refund_due' || previous?.status === 'refunded') {
    return respond(409, { error: 'This vendor application has a registration refund in progress' }, headers);
  }
  if (previous?.status === 'pending') {
    if (previous.payment_provider !== 'tranzak') {
      return respond(409, { error: 'Gen yon ansyen peman ki poko verifye. Verifye ansyen peman an anvan ou kreye yon nouvo.' }, headers);
    }
    if ((previous.payment_method || 'moncash') !== paymentMethod) {
      return respond(409, {
        error: `Gen yon peman ${previous.payment_method || 'moncash'} ki deja an atant. Fini oswa verifye peman sa a anvan ou chwazi lòt metòd la.`
      }, headers);
    }
    return respond(200, {
      status: 'pending',
      order_id: previous.order_id,
      redirect_url: previous.payment_url,
      payment_method: paymentMethod
    }, headers);
  }
  if (previous?.status === 'creating' && Date.now() - new Date(previous.created_at).getTime() < 2 * 60 * 1000) {
    return respond(202, { status: 'creating', order_id: previous.order_id }, headers);
  }
  try {
    getTranzakConfig();
  } catch (error) {
    return respond(503, { error: error.message }, headers);
  }
  if (previous && ['pending', 'creating'].includes(previous.status)) {
    const { error } = await client.from('vendor_registration_payments')
      .update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', previous.id);
    if (error) throw error;
  }

  const orderId = `VND-${crypto.randomUUID()}`;
  const { data: payment, error: insertError } = await client.from('vendor_registration_payments')
    .insert({
      application_id: application.id,
      user_id: userId,
      order_id: orderId,
      expected_amount: 1000,
      currency: 'HTG',
      payment_provider: 'tranzak',
      payment_method: paymentMethod,
      status: 'creating'
    })
    .select('id')
    .single();
  if (insertError) {
    if (insertError.code === '23505') return respond(202, { status: 'creating' }, headers);
    throw insertError;
  }

  try {
    const siteOrigin = String(env.SITE_ORIGIN || env.URL || 'https://boutiquepiyay.com')
      .split(',')[0].trim();
    const redirect = new URL('/vendor-registration-payment.html', siteOrigin);
    redirect.searchParams.set('userId', userId);
    redirect.searchParams.set('orderId', orderId);
    const cancel = new URL(redirect.href);
    cancel.searchParams.set('cancelled', '1');
    const providerPayment = await createTranzak({
      amount: 1000,
      orderId,
      customerName: 'Boutique Piyay vendeur',
      paymentMethod,
      metadata: { payment_type: 'vendor_registration', application_id: application.id },
      returnUrl: redirect.href,
      cancelUrl: cancel.href
    });
    const paymentUrl = providerPayment.payment_url || providerPayment.checkout_url;
    const transactionId = providerPayment.transaction_id || providerPayment.payment_id;
    if (!paymentUrl || !transactionId) {
      const error = new Error('Tranzak pa retounen yon lyen peman konplè.');
      error.publicMessage = error.message;
      error.statusCode = 502;
      throw error;
    }
    const { error: updateError } = await client.from('vendor_registration_payments')
      .update({
        status: 'pending',
        payment_url: paymentUrl,
        provider_transaction_id: transactionId,
        updated_at: new Date().toISOString()
      })
      .eq('id', payment.id).eq('status', 'creating');
    if (updateError) throw updateError;
    return respond(200, {
      status: 'pending',
      order_id: orderId,
      redirect_url: paymentUrl,
      payment_method: paymentMethod
    }, headers);
  } catch (error) {
    const { error: updateError } = await client.from('vendor_registration_payments')
      .update({ status: 'failed', updated_at: new Date().toISOString() })
      .eq('id', payment.id).eq('status', 'creating');
    if (updateError) throw updateError;
    console.error('Unable to create Tranzak vendor registration payment:', error.message);
    return respond(error.statusCode || 502, {
      error: error.response ? getTranzakErrorMessage(error) : error.message
    }, headers);
  }
}

async function verifyPayment(body, headers, {
  client = supabase,
  tranzakLookup = getTranzakPayment
} = {}) {
  let orderId = String(body.order_id || '');
  if (!orderId) {
    const userId = String(body.user_id || '');
    const accessKey = String(body.access_key || '');
    if (!userIdPattern.test(userId) || accessKey.length < 24 || accessKey.length > 200) {
      return respond(400, { error: 'Vendor registration payment details are invalid' }, headers);
    }
    const { data: userResult, error: userError } = await client.auth.admin.getUserById(userId);
    if (userError) throw userError;
    if (userResult.user?.user_metadata?.vendor_registration_payment_key !== accessKey) {
      return respond(403, { error: 'Vendor registration payment access is invalid' }, headers);
    }
    const { data: application, error: applicationError } = await client.from('vendor_applications')
      .select('id').eq('user_id', userId).maybeSingle();
    if (applicationError) throw applicationError;
    if (!application) return respond(404, { error: 'Vendor application not found' }, headers);
    const { data: payments, error: paymentsError } = await client.from('vendor_registration_payments')
      .select('order_id,status').eq('application_id', application.id)
      .order('created_at', { ascending: false }).limit(1);
    if (paymentsError) throw paymentsError;
    if (!payments?.[0]) return respond(404, { error: 'Vendor registration payment not found' }, headers);
    orderId = payments[0].order_id;
    if (payments[0].status === 'paid') return respond(200, { status: 'paid' }, headers);
  }
  if (!orderIdPattern.test(orderId)) return respond(400, { error: 'Invalid vendor payment reference' }, headers);
  const { data: payment, error: paymentError } = await client.from('vendor_registration_payments')
    .select('id,order_id,expected_amount,currency,status,payment_provider,payment_method,provider_transaction_id,user_id,application_id')
    .eq('order_id', orderId).maybeSingle();
  if (paymentError) throw paymentError;
  if (!payment) return respond(404, { error: 'Vendor registration payment not found' }, headers);
  if (payment.status === 'paid') return respond(200, { status: 'paid' }, headers);
  if (payment.status === 'failed') return respond(200, { status: 'failed' }, headers);
  if (payment.status !== 'pending') return respond(409, { error: 'Vendor registration payment is not pending' }, headers);
  if (payment.payment_provider !== 'tranzak') {
    const transaction = await retrieveMoncashTransaction(orderId);
    if (!isVerifiedMoncashPayment(transaction, orderId, Number(payment.expected_amount))) {
      return respond(200, { status: 'pending' }, headers);
    }
    const details = getTransactionDetails(transaction);
    const { error: confirmError } = await client.rpc('confirm_vendor_registration_payment', {
      p_order_id: orderId,
      p_provider_transaction_id: details.transactionId
    });
    if (confirmError) throw confirmError;
    sendVendorRegistrationPaymentEmail(client, payment).catch((error) => {
      console.error('Unable to start vendor registration payment email:', error);
    });
    return respond(200, { status: 'paid' }, headers);
  }

  const transactionId = String(payment.provider_transaction_id || '');
  if (!transactionId) return respond(409, { error: 'Tranzak payment reference is missing' }, headers);
  const transaction = await tranzakLookup(transactionId);
  if (String(transaction.transaction_id) !== transactionId) {
    return respond(502, { error: 'Tranzak returned a different payment reference' }, headers);
  }
  if (isTranzakPaymentRetryable(transaction)) {
    const { error } = await client.from('vendor_registration_payments')
      .update({ status: 'failed', updated_at: new Date().toISOString() })
      .eq('id', payment.id).eq('status', 'pending');
    if (error) throw error;
    return respond(200, { status: 'failed' }, headers);
  }
  if (!isTranzakPaymentCompleted(transaction)) {
    return respond(200, { status: 'pending' }, headers);
  }
  if (!isMatchingTranzakPayment(transaction, {
    transactionId,
    reference: orderId,
    amount: Number(payment.expected_amount),
    currency: payment.currency,
    paymentMethods: [payment.payment_method || 'moncash']
  })) {
    return respond(409, { error: 'Completed Tranzak payment does not match the registration fee' }, headers);
  }
  const { error: confirmError } = await client.rpc('confirm_vendor_registration_payment', {
    p_order_id: orderId,
    p_provider_transaction_id: transactionId
  });
  if (confirmError) throw confirmError;
  sendVendorRegistrationPaymentEmail(client, payment).catch((error) => {
    console.error('Unable to start vendor registration payment email:', error);
  });
  return respond(200, { status: 'paid' }, headers);
}

async function sendVendorRegistrationPaymentEmail(database, payment) {
  let customerEmail = '';
  let vendorName = 'Machann';
  if (payment.application_id) {
    const { data: application } = await database
      .from('vendor_applications')
      .select('email,full_name,shop_name')
      .eq('id', payment.application_id)
      .maybeSingle();
    customerEmail = application?.email || '';
    vendorName = application?.full_name || application?.shop_name || vendorName;
  }
  if (!customerEmail && payment.user_id) {
    const { data: userResult } = await database.auth.admin.getUserById(payment.user_id);
    customerEmail = userResult?.user?.email || '';
  }
  await sendTransactionalEvent({
    supabase: database,
    eventType: 'vendor_registration_payment',
    vendorEmails: [customerEmail],
    subject: 'Peman enskripsyon machann konfime',
    html: `<p>Bonjou ${String(vendorName).replace(/[&<>"']/g, '')},</p><p>Peman 1,000 HTG ou an te konfime. Ekip Boutique Piyay ap kontinye revize demann machann ou.</p>`,
  });
}

function respond(statusCode, body, headers) {
  return { statusCode, headers, body: JSON.stringify(body) };
}

exports.createPayment = createPayment;
exports.verifyPayment = verifyPayment;
