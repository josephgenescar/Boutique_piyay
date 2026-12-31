const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');
const {
  getTranzakCredentials,
  createTranzakPayment,
  getTranzakPayment,
  isTranzakPaymentCompleted,
  isTranzakPaymentRetryable,
  getTranzakErrorMessage
} = require('./_tranzak-client');
const { confirmTranzakMarketplacePayment } = require('./_tranzak-marketplace');
const { confirmFourPochMarketplacePayment } = require('./_fourpoch-marketplace');
const {
  getFourPochPayment,
  isFourPochPaymentCompleted,
  isFourPochPaymentRetryable
} = require('./_fourpoch-client');
const { sendTransactionalEvent, getProfileEmails } = require('./_transactional-event-email');

const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceKey ? createClient(supabaseUrl, serviceKey, { realtime: { transport: ws } }) : null;
const quoteSupabaseUrl = process.env.SUPABASE_PUBLIC_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const quoteSupabaseKey = process.env.SUPABASE_PUBLIC_ANON_KEY
  || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxldHlmZXJmanB4bXN0b2h2Z2NqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQyMjcwMDIsImV4cCI6MjA4OTgwMzAwMn0.Y5BVX8ewoEyiVfyy5AZRNXdn-phbhBWqwfYuWmSBjKg';
const quoteSupabase = createClient(quoteSupabaseUrl, quoteSupabaseKey, { realtime: { transport: ws } });
const allowedOrigins = (process.env.SITE_ORIGIN || 'https://boutiquepiyay.com').split(',').map((origin) => origin.trim());

exports.handler = async (event) => {
  const requestOrigin = event.headers.origin || event.headers.Origin || '';
  const headers = {
    'Access-Control-Allow-Origin': allowedOrigins.includes(requestOrigin) ? requestOrigin : allowedOrigins[0],
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
    'Content-Type': 'application/json'
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers };
  if (event.httpMethod !== 'POST') return respond(405, { error: 'Method not allowed' }, headers);
  let body;
  try {
    body = JSON.parse(event.body || '{}');
    const items = normalizeItems(body.items);
    if (body.action === 'quote') {
      const quote = await getOrderQuote(items);
      return respond(200, { quote }, headers);
    }
    if (!supabase) return respond(500, { error: 'Payment service is not configured' }, headers);
    const paymentMethod = String(body.payment_method || '').toLowerCase();
    if (!['moncash', 'natcash'].includes(paymentMethod)) {
      return respond(400, { error: 'Only Tranzak MonCash or NatCash HTG is available at checkout.' }, headers);
    }
    try {
      getTranzakCredentials();
    } catch (error) {
      return respond(503, { error: error.message }, headers);
    }

    const idempotencyKey = String(body.idempotency_key || '');
    if (!/^[0-9a-f-]{36}$/i.test(idempotencyKey)) return respond(400, { error: 'A valid request ID is required' }, headers);

    const auth = await getIdentity(event.headers.authorization);
    if (auth.error) return respond(401, { error: 'Invalid login session' }, headers);
    const { data, error } = await supabase.rpc('create_marketplace_order', {
      p_items: items,
      p_customer_name: String(body.customer?.name || '').trim(),
      p_customer_phone: String(body.customer?.phone || '').trim(),
      p_customer_email: auth.user?.email || null,
      p_delivery_zone: String(body.customer?.zone || '').trim(),
      p_delivery_address: String(body.customer?.address || '').trim(),
      p_payment_method: paymentMethod,
      p_referral_code: typeof body.referral_code === 'string' ? body.referral_code.trim() : null,
      p_customer_id: auth.user?.id || null,
      p_idempotency_key: idempotencyKey
    });
    if (error) return respond(400, { error: error.message }, headers);
    sendNewOrderEmails({
      supabase,
      orderGroupId: data.order_group_id,
      customerEmail: auth.user?.email || String(body.customer?.email || '').trim(),
      customerName: String(body.customer?.name || '').trim(),
    }).catch((emailError) => {
      console.error('Unable to start order email notifications:', emailError);
    });
    const payment = await getOrCreateTranzakPayment({
      order: data,
      checkoutReference: idempotencyKey,
      customerName: String(body.customer?.name || '').trim(),
      customerPhone: String(body.customer?.phone || '').trim(),
      customerEmail: auth.user?.email,
      paymentMethod
    });
    return respond(201, { data, payment }, headers);
  } catch (error) {
    console.error('Create marketplace order failed:', error.message);
    if (error.publicMessage) {
      return respond(502, { error: error.message }, headers);
    }
    if (error.response) {
      console.error('Tranzak response body:', JSON.stringify(error.response.data));
      return respond(502, {
        error: getTranzakErrorMessage(error)
      }, headers);
    }
    return respond(400, {
      error: body?.action === 'quote' && error.message
        ? error.message
        : 'Unable to create order'
    }, headers);
  }
};

async function sendNewOrderEmails({ supabase, orderGroupId, customerEmail, customerName }) {
  const { data: orders, error } = await supabase
    .from('orders')
    .select('id,seller_id,product_title,amount,quantity,order_items')
    .eq('order_group_id', orderGroupId);
  if (error) throw error;

  const sellerIds = [...new Set((orders || []).map((order) => order.seller_id).filter(Boolean))];
  const sellerEmails = await getProfileEmails(supabase, sellerIds);
  const customerHtml = `<p>Bonjou ${escapeEmailHtml(customerName || 'kliyan')},</p><p>Kòmand <strong>${escapeEmailHtml(orderGroupId)}</strong> te soumèt. Sistèm nan ap tann konfimation peman an.</p>`;
  await sendTransactionalEvent({
    supabase,
    eventType: 'order_created',
    customerEmails: [customerEmail],
    vendorEmails: sellerEmails,
    subject: `Boutique Piyay - Kòmand ${orderGroupId}`,
    html: customerHtml,
  });

  for (const sellerId of sellerIds) {
    const sellerOrders = (orders || []).filter((order) => order.seller_id === sellerId);
    const sellerItems = sellerOrders.flatMap((order) =>
      Array.isArray(order.order_items)
        ? order.order_items
        : [{ title: order.product_title, quantity: order.quantity, line_total: order.amount }]
    );
    const itemHtml = sellerItems.map((item) =>
      `<li>${escapeEmailHtml(item.title || item.product_title || 'Pwodwi')} — ${escapeEmailHtml(item.quantity || 1)} × ${escapeEmailHtml(item.price || item.unit_price || '')}</li>`
    ).join('');
    const sellerEmail = await getProfileEmails(supabase, [sellerId]);
    await sendTransactionalEvent({
      supabase,
      eventType: 'vendor_new_order',
      vendorEmails: sellerEmail,
      subject: `Nouvo kòmand pou boutik ou - ${orderGroupId}`,
      html: `<p>Nouvo kòmand:</p><strong>${escapeEmailHtml(orderGroupId)}</strong><ul>${itemHtml}</ul><p>Kliyan: ${escapeEmailHtml(customerName || 'Pa bay')}</p>`,
      includeAdmin: false,
    });
  }
}

function escapeEmailHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

async function getOrCreateTranzakPayment({ order, checkoutReference, customerName, customerPhone, customerEmail, paymentMethod = 'moncash' }) {
  const { data: existing, error: lookupError } = await supabase.from('marketplace_payments')
    .select('provider_transaction_id,provider_checkout_url,payment_status')
    .eq('order_group_id', order.order_group_id)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (!existing) throw new Error('Order payment record was not found.');
  if (existing.payment_status === 'paid') {
    return { provider: 'tranzak', payment_status: 'paid', payment_id: existing.provider_transaction_id };
  }
  if (existing.payment_status !== 'pending_payment') {
    throw new Error('Kòmand sa a deja soumèt oswa li pa disponib pou peman ankò.');
  }

  const previousPaymentId = existing.provider_transaction_id;
  let previousPayment;
  if (previousPaymentId) {
    const isLegacyFourPoch = String(previousPaymentId).startsWith('boutique-piyay-')
      || String(previousPaymentId).startsWith('4poch');
    if (isLegacyFourPoch) {
      previousPayment = await getFourPochPayment(previousPaymentId);
      if (isFourPochPaymentCompleted(previousPayment)) {
        const verified = await confirmFourPochMarketplacePayment(
          supabase,
          order.order_group_id,
          previousPaymentId
        );
        if (verified.payment_status === 'paid') {
          return {
            provider: '4poch',
            payment_status: 'paid',
            payment_id: previousPaymentId
          };
        }
      }
      if (!isFourPochPaymentRetryable(previousPayment)) {
        throw publicPaymentError(
          'Gen yon ansyen peman 4Poch ki poko fini pou kòmand sa a. Verifye estati peman sa a anvan ou eseye peye ankò.'
        );
      }
    } else {
      previousPayment = await getTranzakPayment(previousPaymentId);
      if (isTranzakPaymentCompleted(previousPayment)) {
        const verified = await confirmTranzakMarketplacePayment(
          supabase,
          order.order_group_id,
          previousPaymentId
        );
        if (verified.payment_status === 'paid') {
          return {
            provider: 'tranzak',
            payment_status: 'paid',
            payment_id: previousPaymentId
          };
        }
      }
      const isOldSimulatedPayment = getTranzakCredentials().mode === 'live'
        && (previousPayment.test_mode === true || previousPayment.simulated === true);
      if (!isOldSimulatedPayment && !isTranzakPaymentRetryable(previousPayment)) {
        const checkoutUrl = existing.provider_checkout_url || previousPayment.payment_url;
        if (!checkoutUrl) throw new Error('Tranzak pa retounen lyen checkout pou peman sa a.');
        return {
          provider: 'tranzak',
          payment_id: previousPaymentId,
          checkout_url: checkoutUrl
        };
      }
    }
  }

  const newPayment = await createTranzakPayment({
    amount: order.total_amount,
    orderId: order.order_group_id,
    customerName,
    customerPhone,
    customerEmail,
    paymentMethod: paymentMethod,
    metadata: { checkout_reference: checkoutReference }
  });
  let updateQuery = supabase.from('marketplace_payments')
    .update({
      provider_transaction_id: newPayment.payment_id,
      provider_checkout_url: newPayment.checkout_url,
      updated_at: new Date().toISOString()
    })
    .eq('order_group_id', order.order_group_id)
    .eq('payment_status', 'pending_payment');
  updateQuery = previousPaymentId
    ? updateQuery.eq('provider_transaction_id', previousPaymentId)
    : updateQuery.is('provider_transaction_id', null);
  const { data: updated, error: updateError } = await updateQuery
    .select('provider_transaction_id')
    .maybeSingle();
  if (updateError) throw updateError;

  if (updated?.provider_transaction_id === newPayment.payment_id) {
    const verified = await confirmTranzakMarketplacePayment(
      supabase,
      order.order_group_id,
      newPayment.payment_id
    );
    if (verified.payment_status === 'paid') {
      return {
        provider: 'tranzak',
        payment_status: 'paid',
        payment_id: newPayment.payment_id
      };
    }
    return { ...newPayment, provider: 'tranzak' };
  }

  const { data: saved, error: savedError } = await supabase.from('marketplace_payments')
    .select('provider_transaction_id,provider_checkout_url')
    .eq('order_group_id', order.order_group_id)
    .maybeSingle();
  if (savedError) throw savedError;
  if (saved?.provider_transaction_id && saved.provider_checkout_url) {
    return {
      provider: 'tranzak',
      payment_id: saved.provider_transaction_id,
      checkout_url: saved.provider_checkout_url
    };
  }
  throw new Error('Tranzak peman an te kreye, men referans li pa t ka sove.');
}

async function getIdentity(authorization = '') {
  const token = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!token) return { user: null, error: false };
  const { data, error } = await supabase.auth.getUser(token);
  return { user: data?.user || null, error: Boolean(error || !data?.user) };
}

function respond(statusCode, payload, headers) {
  return { statusCode, headers, body: JSON.stringify(payload) };
}

function publicPaymentError(message) {
  const error = new Error(message);
  error.publicMessage = true;
  return error;
}

function normalizeItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
    throw new Error('At least one valid order item is required');
  }
  const normalized = items.map((item) => ({
    product_id: String(item?.product_id || ''),
    quantity: Number(item?.quantity)
  }));
  if (normalized.some((item) => !/^[0-9a-f-]{36}$/i.test(item.product_id)
    || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99)) {
    throw new Error('Only product IDs and valid quantities are accepted');
  }
  const aggregated = new Map();
  normalized.forEach((item) => {
    aggregated.set(item.product_id, (aggregated.get(item.product_id) || 0) + item.quantity);
  });
  const result = [...aggregated].map(([product_id, quantity]) => ({ product_id, quantity }));
  if (result.some((item) => item.quantity > 99)) throw new Error('Quantity exceeds the per-product limit');
  return result;
}

async function getOrderQuote(items) {
  const productIds = items.map((item) => item.product_id);
  const { data: products, error } = await quoteSupabase.from('marketplace_public_products')
    .select('id,title,price,image_url,is_approved,seller_id,stock')
    .in('id', productIds);
  if (error) throw error;

  const productsById = new Map((products || []).map((product) => [product.id, product]));
  if (productIds.some((id) => !productsById.has(id))) throw new Error('One or more products are unavailable');

  const lines = items.map((item) => {
    const product = productsById.get(item.product_id);
    const price = getQuotedProductPrice(product, item);
    const unitPriceCents = Math.round(price * 100);
    return {
      product_id: product.id,
      seller_id: product.seller_id,
      title: String(product.title || 'Produit'),
      image_url: safeQuoteImage(product.image_url),
      quantity: item.quantity,
      unit_price: (unitPriceCents / 100).toFixed(2),
      line_total: (unitPriceCents * item.quantity / 100).toFixed(2)
    };
  });

  const sellerIds = [...new Set(lines.map((line) => line.seller_id).filter(Boolean))];
  let sellersById = {};
  if (sellerIds.length) {
    const { data: sellers, error: sellerError } = await quoteSupabase.from('profiles')
      .select('id,shop_name,full_name').in('id', sellerIds);
    if (sellerError) throw sellerError;
    sellersById = Object.fromEntries((sellers || []).map((seller) => [seller.id, seller]));
  }
  lines.forEach((line) => {
    const seller = sellersById[line.seller_id];
    line.seller_name = seller?.shop_name || 'Boutique Piyay';
  });

  return {
    currency: 'HTG',
    items: lines,
    total_amount: (lines.reduce((total, line) => total + Math.round(Number(line.line_total) * 100), 0) / 100).toFixed(2)
  };
}

function getQuotedProductPrice(product, item) {
  const price = Number(product.price);
  const stock = Number(product.stock);
  if (product.is_approved !== true || !product.seller_id || !Number.isFinite(price) || price < 0
    || !Number.isFinite(stock) || stock < item.quantity) {
    throw new Error(`Product unavailable or insufficient stock: ${item.product_id}`);
  }
  return price;
}

function safeQuoteImage(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const imageUrl = value.trim();
  if (imageUrl.startsWith('/assets/') && !imageUrl.startsWith('//')) return imageUrl;
  try {
    const parsed = new URL(imageUrl);
    return parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

exports.normalizeItems = normalizeItems;
exports.getOrderQuote = getOrderQuote;
exports.getQuotedProductPrice = getQuotedProductPrice;
