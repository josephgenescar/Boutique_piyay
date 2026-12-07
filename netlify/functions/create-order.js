const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');
const {
  getFourPochCredentials,
  createFourPochPayment,
  getFourPochPayment,
  isFourPochPaymentCompleted,
  isFourPochPaymentRetryable,
  getFourPochErrorMessage
} = require('./_fourpoch-client');
const { confirmFourPochMarketplacePayment } = require('./_fourpoch-marketplace');
const { sendPushToUserIds } = require('./_push-delivery');
const { sendTransactionalEmail } = require('./_transactional-email');

const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceKey ? createClient(supabaseUrl, serviceKey, { realtime: { transport: ws } }) : null;
const quoteSupabaseUrl = process.env.SUPABASE_PUBLIC_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const quoteSupabaseKey = process.env.SUPABASE_PUBLIC_ANON_KEY
  || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxldHlmZXJmanB4bXN0b2h2Z2NqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQyMjcwMDIsImV4cCI6MjA4OTgwMzAwMn0.Y5BVX8ewoEyiVfyy5AZRNXdn-phbhBWqwfYuWmSBjKg';
const quoteSupabase = createClient(quoteSupabaseUrl, quoteSupabaseKey, { realtime: { transport: ws } });
const allowedOrigins = (process.env.SITE_ORIGIN || 'https://boutique-piyay.netlify.app').split(',').map((origin) => origin.trim());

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
    if (paymentMethod !== 'moncash') return respond(400, { error: 'Only 4Poch HTG is available at checkout.' }, headers);
    try {
      getFourPochCredentials();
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
    const payment = await getOrCreateFourPochPayment({
      order: data,
      checkoutReference: idempotencyKey,
      customerName: String(body.customer?.name || '').trim(),
      customerPhone: String(body.customer?.phone || '').trim(),
      customerEmail: auth.user?.email
    });
    try {
      await notifyOrderSellers(data.order_group_id);
    } catch (notificationError) {
      console.error('Seller order notification failed:', notificationError.message || notificationError);
    }
    return respond(201, { data, payment }, headers);
  } catch (error) {
    console.error('Create marketplace order failed:', error.message);
    if (error.response) {
      console.error('4Poch response body:', JSON.stringify(error.response.data));
      return respond(502, {
        error: getFourPochErrorMessage(error)
      }, headers);
    }
    return respond(400, {
      error: body?.action === 'quote' && error.message
        ? error.message
        : 'Unable to create order'
    }, headers);
  }
};

async function notifyOrderSellers(orderGroupId) {
  const { data: orders, error: ordersError } = await supabase.from('orders')
    .select('id,seller_id,amount,customer_name,customer_phone,delivery_zone,shipping_address,payment_method,order_items')
    .eq('order_group_id', orderGroupId);
  if (ordersError) throw ordersError;
  const sellerIds = [...new Set((orders || []).map((order) => order.seller_id).filter(Boolean))];
  const [{ data: sellers, error: sellersError }, { data: admins, error: adminsError }] = await Promise.all([
    sellerIds.length
      ? supabase.from('profiles').select('id,email,shop_name').in('id', sellerIds)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('profiles').select('id,email,shop_name').eq('role', 'admin'),
  ]);
  if (sellersError) throw sellersError;
  if (adminsError) throw adminsError;
  const sellersById = new Map((sellers || []).map((seller) => [seller.id, seller]));
  const orderTotal = (orders || []).reduce((total, order) => total + Number(order.amount || 0), 0);
  const adminUserIds = (admins || []).map((admin) => admin.id).filter(Boolean);

  try {
    await saveSellerOrderNotifications(supabase, orders, orderGroupId);
  } catch (notificationError) {
    console.error('Seller dashboard notification failed:', notificationError.message || notificationError);
  }

  const pushJobs = (orders || []).map((order) => sendPushToUserIds(supabase, [order.seller_id], {
    title: 'Nouvo kòmand sou boutik ou',
    body: 'Ou resevwa yon nouvo kòmand. Konekte pou verifye detay yo.',
    type: 'new_order',
    data: { click_url: 'https://boutique-piyay.netlify.app/dashboard.html' },
  }));
  if (adminUserIds.length) {
    pushJobs.push(sendPushToUserIds(supabase, adminUserIds, {
      title: 'Nouvo kòmand sou Boutique Piyay',
      body: `Kòmand ${orderGroupId} rive — total ${orderTotal.toLocaleString()} HTG.`,
      type: 'new_order',
      data: { click_url: 'https://boutique-piyay.netlify.app/admin-stats.html' },
    }));
  }

  const pushResults = await Promise.allSettled(pushJobs);
  pushResults.forEach((result) => {
    if (result.status === 'rejected') console.error('Order push notification failed:', result.reason?.message || result.reason);
    else if (result.value.skipped) console.warn('Order push skipped: VAPID is not configured.');
  });

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);

  const emailJobs = (orders || []).map(async (order) => {
    const seller = sellersById.get(order.seller_id);
    if (!seller?.email) {
      console.warn(`Order email skipped: seller ${order.seller_id} has no profile email.`);
      return;
    }
    const items = Array.isArray(order.order_items) ? order.order_items : [];
    const itemList = items.map((item) =>
      `<li>${escapeHtml(item.title || 'Pwodwi')} · ${Number(item.quantity || 1)} × ${Number(item.price || 0).toLocaleString()} HTG</li>`
    ).join('');
    const html = `<h2>Nouvo kòmand ${escapeHtml(orderGroupId)}</h2>
      <p>Machann: ${escapeHtml(seller.shop_name || 'Boutique Piyay')}</p>
      <p>Kliyan: ${escapeHtml(order.customer_name || 'Kliyan')} · ${escapeHtml(order.customer_phone || '')}</p>
      <p>Zòn: ${escapeHtml(order.delivery_zone || '')} · Adrès: ${escapeHtml(order.shipping_address || '')}</p>
      <p>Metòd peman: ${escapeHtml(order.payment_method || '')} · Total: ${Number(order.amount || 0).toLocaleString()} HTG</p>
      <ul>${itemList}</ul>
      <p>Konekte sou dashboard ou pou swiv peman ak livrezon.</p>`;
    return sendTransactionalEmail({
      to: seller.email,
      subject: `Nouvo kòmand ${orderGroupId}`,
      html,
      text: `Nouvo kòmand ${orderGroupId}. Konekte sou dashboard ou pou swiv peman ak livrezon.`,
    });
  });

  const configuredAdminEmails = [
    ...(process.env.ADMIN_NOTIFICATION_EMAILS || '').split(','),
    process.env.ADMIN_EMAIL || '',
  ].map((email) => email.trim()).filter(Boolean);
  const adminEmails = configuredAdminEmails.length
    ? configuredAdminEmails
    : (admins || []).map((admin) => admin.email).filter(Boolean);
  if (adminEmails.length) {
    const adminHtml = `<h2>Nouvo kòmand ${escapeHtml(orderGroupId)}</h2>
      <p>Gen ${(orders || []).length} pati kòmand pou machann yo.</p>
      <p>Total kòmand lan: ${orderTotal.toLocaleString()} HTG.</p>
      <p><a href="https://boutique-piyay.netlify.app/admin-stats.html">Louvri sant kontwòl admin</a></p>`;
    emailJobs.push(sendTransactionalEmail({
      to: adminEmails,
      subject: `Nouvo kòmand ${orderGroupId} — ${orderTotal.toLocaleString()} HTG`,
      html: adminHtml,
      text: `Nouvo kòmand ${orderGroupId}; total ${orderTotal.toLocaleString()} HTG.`,
    }));
  }

  const emailResults = await Promise.allSettled(emailJobs);
  emailResults.forEach((result) => {
    if (result.status === 'rejected') console.error('Order email notification failed:', result.reason?.message || result.reason);
    else if (result.value?.skipped) console.warn('Order email skipped:', result.value.reason);
    else if (result.value?.provider) console.info(`Order email accepted by ${result.value.provider}.`);
  });
}

async function saveSellerOrderNotifications(database, orders, orderGroupId) {
  const notifications = (orders || [])
    .filter((order) => order.seller_id)
    .map((order) => ({
      seller_id: order.seller_id,
      user_id: order.seller_id,
      type: 'new_order',
      title: 'Nouvo kòmand sou boutik ou',
      message: `Ou resevwa kòmand ${orderGroupId} — total ${Number(order.amount || 0).toLocaleString()} HTG.`,
      data: {
        order_id: order.id,
        order_group_id: orderGroupId,
        amount: Number(order.amount || 0),
        payment_method: order.payment_method || null
      },
      is_read: false
    }));
  if (!notifications.length) return 0;

  const { error } = await database.from('notifications').insert(notifications);
  if (error) throw error;
  return notifications.length;
}

async function getOrCreateFourPochPayment({ order, checkoutReference, customerName, customerPhone, customerEmail }) {
  const { data: existing, error: lookupError } = await supabase.from('marketplace_payments')
    .select('provider_transaction_id,provider_checkout_url,payment_status')
    .eq('order_group_id', order.order_group_id)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (!existing) throw new Error('Order payment record was not found.');
  if (existing.payment_status === 'paid') {
    return { provider: '4poch', payment_status: 'paid', payment_id: existing.provider_transaction_id };
  }
  if (existing.payment_status !== 'pending_payment') {
    throw new Error('Kòmand sa a deja soumèt oswa li pa disponib pou peman ankò.');
  }

  let previousPaymentId = existing.provider_transaction_id;
  if (previousPaymentId) {
    const previousPayment = await getFourPochPayment(previousPaymentId);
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
      const checkoutUrl = existing.provider_checkout_url || previousPayment.checkout_url;
      if (!checkoutUrl) throw new Error('4Poch pa retounen lyen checkout pou peman sa a.');
      return {
        provider: '4poch',
        payment_id: previousPaymentId,
        checkout_url: checkoutUrl
      };
    }
  }

  const newPayment = await createFourPochPayment({
    amount: order.total_amount,
    orderId: order.order_group_id,
    checkoutReference,
    customerName,
    customerPhone,
    customerEmail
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
    const verified = await confirmFourPochMarketplacePayment(
      supabase,
      order.order_group_id,
      newPayment.payment_id
    );
    if (verified.payment_status === 'paid') {
      return {
        provider: '4poch',
        payment_status: 'paid',
        payment_id: newPayment.payment_id
      };
    }
    return { ...newPayment, provider: '4poch' };
  }

  const { data: saved, error: savedError } = await supabase.from('marketplace_payments')
    .select('provider_transaction_id,provider_checkout_url')
    .eq('order_group_id', order.order_group_id)
    .maybeSingle();
  if (savedError) throw savedError;
  if (saved?.provider_transaction_id && saved.provider_checkout_url) {
    return {
      provider: '4poch',
      payment_id: saved.provider_transaction_id,
      checkout_url: saved.provider_checkout_url
    };
  }
  throw new Error('4Poch peman an te kreye, men referans li pa t ka sove.');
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
  const { data: products, error } = await quoteSupabase.from('user_products')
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
exports.saveSellerOrderNotifications = saveSellerOrderNotifications;
