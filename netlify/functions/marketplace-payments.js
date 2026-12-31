const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');
const { getPaymentProvider } = require('./_payment-provider');
const { calculateOrderFundAllocation } = require('./_fund-allocation');
const { calculatePayoutFee } = require('./_marketplace-fees');
const { sendTransactionalEvent, getProfileEmails } = require('./_transactional-event-email');

const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceKey ? createClient(supabaseUrl, serviceKey, { realtime: { transport: ws } }) : null;
const maxProofBytes = 4 * 1024 * 1024;
const allowedOrigins = (process.env.SITE_ORIGIN || 'https://boutiquepiyay.com').split(',').map((origin) => origin.trim());

exports.handler = async (event) => {
  const requestOrigin = event.headers.origin || event.headers.Origin || '';
  const headers = {
    'Access-Control-Allow-Origin': allowedOrigins.includes(requestOrigin) ? requestOrigin : allowedOrigins[0],
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Vary': 'Origin',
    'Content-Type': 'application/json'
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers };
  if (!supabase) return respond(500, { error: 'Payment service is not configured' }, headers);

  try {
    if (event.httpMethod === 'GET') return await getRequest(event, headers);
    if (event.httpMethod !== 'POST') return respond(405, { error: 'Method not allowed' }, headers);

    const body = JSON.parse(event.body || '{}');
    const action = String(body.action || '');
    const identity = await getIdentity(getHeaderValue(event.headers, 'authorization'));

    if (action === 'submit-payment') return await submitPayment(body, headers);
    if (!identity.user) return respond(401, { error: 'Login required' }, headers);

    if (action === 'get-customer-order-contacts') {
      const orders = await fetchAllRows((offset, end) => supabase.from('orders')
        .select('id,order_group_id,seller_id,product_title,order_status')
        .eq('buyer_id', identity.user.id)
        .eq('payment_status', 'paid')
        .order('created_at', { ascending: false })
        .range(offset, end));

      const eligibleOrders = orders.filter((order) => order.order_status !== 'cancelled');
      const sellerIds = [...new Set(eligibleOrders.map((order) => order.seller_id).filter(Boolean))];
      let sellersById = new Map();
      if (sellerIds.length) {
        const { data: sellers, error: sellersError } = await supabase.from('profiles')
          .select('id,shop_name,full_name,whatsapp_number,whatsapp')
          .in('id', sellerIds);
        if (sellersError) throw sellersError;
        sellersById = new Map((sellers || []).map((seller) => [seller.id, seller]));
      }

      const contacts = eligibleOrders.map((order) => {
        const seller = sellersById.get(order.seller_id);
        return {
          order_id: order.id,
          order_group_id: order.order_group_id,
          product_title: order.product_title,
          seller_name: seller?.shop_name || seller?.full_name || 'Machann',
          whatsapp_number: normalizeWhatsAppNumber(seller?.whatsapp_number)
            || normalizeWhatsAppNumber(seller?.whatsapp)
        };
      });
      return respond(200, { contacts }, headers);
    }

    if (action === 'review-payment' || action === 'review-payout' || action === 'save-settings' || action === 'save-commission' || action === 'refund-order') {
      if (!await isAdmin(identity.user.id)) return respond(403, { error: 'Admin access required' }, headers);
    }

    if (action === 'submit-delivery-proof') {
      return await submitDeliveryProof(body, identity.user, headers);
    }

    if (action === 'review-delivery-proof') {
      if (!await isAdmin(identity.user.id)) return respond(403, { error: 'Admin access required' }, headers);
      if (!['approve', 'reject'].includes(body.decision)) return respond(400, { error: 'Invalid delivery proof decision' }, headers);
      const reason = String(body.reason || '').trim().slice(0, 500);
      if (body.decision === 'reject' && reason.length < 3) return respond(400, { error: 'A rejection reason is required' }, headers);
      const { error } = await supabase.rpc('review_marketplace_delivery_proof', {
        p_proof_id: body.proof_id,
        p_admin_id: identity.user.id,
        p_action: body.decision,
        p_reason: reason || null
      });
      if (error) throw error;
      sendProofReviewEmail(supabase, body.proof_id, body.decision).catch((emailError) => {
        console.error('Unable to start delivery-review emails:', emailError);
      });
      return respond(200, { ok: true }, headers);
    }

    if (action === 'review-payment') {
      if (!['confirm', 'reject'].includes(body.decision)) return respond(400, { error: 'Invalid payment decision' }, headers);
      const { error } = await supabase.rpc('review_marketplace_payment', {
        p_order_group_id: String(body.order_group_id || ''),
        p_admin_id: identity.user.id,
        p_action: body.decision,
        p_reason: String(body.reason || '').slice(0, 500) || null
      });
      if (error) throw error;
      return respond(200, { ok: true }, headers);
    }

    if (action === 'refund-order') {
      const { error } = await supabase.rpc('reverse_marketplace_order', {
        p_order_group_id: String(body.order_group_id || ''),
        p_admin_id: identity.user.id,
        p_reason: String(body.reason || '').trim().slice(0, 500)
      });
      if (error) throw error;
      return respond(200, { ok: true }, headers);
    }

    if (action === 'set-order-status') {
      if (body.status !== 'shipped') return respond(400, { error: 'Sellers can only mark orders as shipped' }, headers);
      const { error } = await supabase.rpc('set_marketplace_order_status', {
        p_order_id: body.order_id,
        p_supplier_id: identity.user.id,
        p_status: body.status
      });
      if (error) throw error;
      sendOrderStatusEmail(supabase, body.order_id, 'shipped').catch((emailError) => {
        console.error('Unable to start shipped-order emails:', emailError);
      });
      return respond(200, { ok: true }, headers);
    }

    if (action === 'confirm-customer-delivery') {
      const { error } = await supabase.rpc('confirm_marketplace_delivery', {
        p_order_id: body.order_id,
        p_customer_id: identity.user.id
      });
      if (error) throw error;
      sendOrderStatusEmail(supabase, body.order_id, 'delivered').catch((emailError) => {
        console.error('Unable to start delivered-order emails:', emailError);
      });
      return respond(200, { ok: true }, headers);
    }

    if (action === 'save-payout-settings') {
      const { data: profile } = await supabase.from('profiles').select('role,is_active_seller').eq('id', identity.user.id).maybeSingle();
      if (!isActiveSellerProfile(profile)) return respond(403, { error: 'Active supplier account required' }, headers);
      const method = String(body.method || '').toLowerCase();
      if (!['moncash', 'natcash', 'bank'].includes(method)) return respond(400, { error: 'Invalid payout method' }, headers);
      const values = {
        supplier_id: identity.user.id,
        method,
        account_name: String(body.account_name || '').trim().slice(0, 120),
        account_number: String(body.account_number || '').trim().slice(0, 120),
        updated_at: new Date().toISOString()
      };
      if (!values.account_name || !values.account_number) return respond(400, { error: 'Destination details are required' }, headers);
      const { error } = await supabase.from('supplier_payout_settings').upsert(values);
      if (error) throw error;
      return respond(200, { ok: true }, headers);
    }

    if (action === 'save-affiliate-payout-settings') {
      const { data: profile } = await supabase.from('profiles').select('role').eq('id', identity.user.id).maybeSingle();
      const { data: affiliate } = await supabase.from('affiliates').select('id').eq('user_id', identity.user.id).maybeSingle();
      const method = String(body.method || '').toLowerCase();
      if (profile?.role !== 'affiliate' || !affiliate || !['moncash', 'natcash', 'bank'].includes(method)) return respond(403, { error: 'Affiliate account or method is invalid' }, headers);
      const values = {
        affiliate_id: affiliate.id, method,
        account_name: String(body.account_name || '').trim().slice(0, 120),
        account_number: String(body.account_number || '').trim().slice(0, 120),
        updated_at: new Date().toISOString()
      };
      if (!values.account_name || !values.account_number) return respond(400, { error: 'Destination details are required' }, headers);
      const { error } = await supabase.from('affiliate_payout_settings').upsert(values);
      if (error) throw error;
      return respond(200, { ok: true }, headers);
    }

    if (action === 'request-payout') {
      const { data: profile } = await supabase.from('profiles').select('role,is_active_seller').eq('id', identity.user.id).maybeSingle();
      let accountType = 'supplier';
      let accountId = identity.user.id;
      let settings;
      if (isActiveSellerProfile(profile)) {
        const { data } = await supabase.from('supplier_payout_settings').select('*').eq('supplier_id', identity.user.id).maybeSingle();
        settings = data;
      } else if (profile?.role === 'affiliate') {
        accountType = 'affiliate';
        const { data: affiliate } = await supabase.from('affiliates').select('id').eq('user_id', identity.user.id).maybeSingle();
        accountId = affiliate?.id;
        if (accountId) {
          const { data } = await supabase.from('affiliate_payout_settings').select('*').eq('affiliate_id', accountId).maybeSingle();
          settings = data;
        }
      } else return respond(403, { error: 'Active supplier or affiliate account required' }, headers);
      if (!settings || !accountId) return respond(400, { error: 'Configure your payout destination first' }, headers);
      const { data, error } = await supabase.rpc('request_marketplace_payout', {
        p_account_type: accountType,
        p_account_id: accountId,
        p_amount: Number(body.amount),
        p_method: settings.method,
        p_destination: settings.account_number,
        p_actor_id: identity.user.id
      });
      if (error) throw error;
      return respond(201, { request_id: data }, headers);
    }

    if (action === 'review-payout') {
      const { error } = await supabase.rpc('review_marketplace_payout', {
        p_request_id: body.request_id,
        p_admin_id: identity.user.id,
        p_action: body.decision,
        p_payment_reference: String(body.payment_reference || '').trim() || null,
        p_note: String(body.note || '').slice(0, 500) || null
      });
      if (error) throw error;
      return respond(200, { ok: true }, headers);
    }

    if (action === 'save-settings') {
      const allowed = [
        'moncash_number', 'moncash_qr_url', 'natcash_number', 'natcash_qr_url',
        'payment_expiry_hours', 'refund_hold_days', 'minimum_payout',
        'default_commission_rate', 'default_affiliate_rate',
        'tranzak_collection_fee_rate', 'moncash_withdrawal_fee_rate', 'natcash_withdrawal_fee_rate'
      ];
      const update = {};
      for (const key of allowed) if (body.settings?.[key] !== undefined) update[key] = body.settings[key];
      for (const key of [
        'payment_expiry_hours', 'refund_hold_days', 'minimum_payout',
        'default_commission_rate', 'default_affiliate_rate',
        'tranzak_collection_fee_rate', 'moncash_withdrawal_fee_rate', 'natcash_withdrawal_fee_rate'
      ]) {
        if (update[key] !== undefined && !Number.isFinite(Number(update[key]))) return respond(400, { error: `Invalid ${key}` }, headers);
        if (update[key] !== undefined) update[key] = Number(update[key]);
      }
      if (update.payment_expiry_hours !== undefined && (update.payment_expiry_hours < 1 || update.payment_expiry_hours > 168)) return respond(400, { error: 'Expiry must be between 1 and 168 hours' }, headers);
      if (update.refund_hold_days !== undefined && (update.refund_hold_days < 0 || update.refund_hold_days > 90)) return respond(400, { error: 'Refund hold must be between 0 and 90 days' }, headers);
      if (update.minimum_payout !== undefined && update.minimum_payout < 0) return respond(400, { error: 'Minimum payout cannot be negative' }, headers);
      if (['default_commission_rate', 'default_affiliate_rate'].some((key) => update[key] !== undefined && (update[key] < 0 || update[key] > 1))) return respond(400, { error: 'Commission rates must be between 0 and 100 percent' }, headers);
      if ([
        'tranzak_collection_fee_rate', 'moncash_withdrawal_fee_rate', 'natcash_withdrawal_fee_rate'
      ].some((key) => update[key] !== undefined && (update[key] < 0 || update[key] > 1))) {
        return respond(400, { error: 'Marketplace fee rates must be between 0 and 100 percent' }, headers);
      }
      update.updated_at = new Date().toISOString();
      update.updated_by = identity.user.id;
      const { error } = await supabase.from('payment_settings').update(update).eq('id', true);
      if (error) throw error;
      return respond(200, { ok: true }, headers);
    }

    if (action === 'save-commission') {
      const scope = String(body.scope || '');
      const scopeId = String(body.scope_id || '').trim();
      const rate = Number(body.commission_rate);
      if (!['category', 'product', 'supplier'].includes(scope) || !scopeId || !Number.isFinite(rate) || rate < 0 || rate > 1) {
        return respond(400, { error: 'Invalid commission rule' }, headers);
      }
      const { error } = await supabase.from('commission_settings').upsert({
        scope, scope_id: scopeId, commission_rate: rate, updated_by: identity.user.id, updated_at: new Date().toISOString()
      }, { onConflict: 'scope,scope_id' });
      if (error) throw error;
      return respond(200, { ok: true }, headers);
    }

    return respond(400, { error: 'Unknown action' }, headers);
  } catch (error) {
    console.error('Marketplace payment request failed:', error);
    return respond(event.httpMethod === 'GET' ? 500 : 400, {
      error: error.message || 'Unable to process request'
    }, headers);
  }
};

async function getRequest(event, headers) {
  const params = event.queryStringParameters || {};
  if (params.view === 'instructions') {
    const { data, error } = await supabase.from('payment_settings')
      .select('moncash_number,moncash_qr_url,natcash_number,natcash_qr_url,payment_expiry_hours,refund_hold_days,minimum_payout,tranzak_collection_fee_rate,moncash_withdrawal_fee_rate,natcash_withdrawal_fee_rate')
      .eq('id', true).single();
    if (error) throw error;
    return respond(200, { settings: data }, headers);
  }
  const identity = await getIdentity(getHeaderValue(event.headers, 'authorization'));
  if (!identity.user) return respond(401, { error: 'Login required' }, headers);

  if (params.view === 'supplier') {
    const { data: profile } = await supabase.from('profiles').select('role,is_active_seller').eq('id', identity.user.id).maybeSingle();
    if (!isActiveSellerProfile(profile)) return respond(403, { error: 'Active supplier account required' }, headers);
    const [{ data: balance }, { data: payoutSettings }, { data: payouts }, { data: sales }, { data: paymentSettings, error: paymentSettingsError }] = await Promise.all([
      supabase.from('supplier_balances').select('*').eq('supplier_id', identity.user.id).maybeSingle(),
      supabase.from('supplier_payout_settings').select('method,account_name,account_number').eq('supplier_id', identity.user.id).maybeSingle(),
      supabase.from('payout_requests').select('*').eq('supplier_id', identity.user.id).order('requested_at', { ascending: false }).limit(50),
      supabase.from('order_items').select('id,order_id,order_group_id,product_id,quantity,unit_price,line_total,commission_amount,affiliate_amount,affiliate_rate,payment_processing_fee_rate,payment_processing_fee,supplier_net,item_status,created_at').eq('supplier_id', identity.user.id).order('created_at', { ascending: false }).limit(100),
      supabase.from('payment_settings').select('minimum_payout,tranzak_collection_fee_rate,moncash_withdrawal_fee_rate,natcash_withdrawal_fee_rate').eq('id', true).single()
    ]);
    if (paymentSettingsError) throw paymentSettingsError;
    return respond(200, {
      balance: balance || { pending_balance: 0, available_balance: 0, total_paid_out: 0 },
      payout_settings: payoutSettings,
      payouts: payouts || [],
      sales: sales || [],
      minimum_payout: Number(paymentSettings?.minimum_payout || 100),
      fee_rates: paymentSettings
    }, headers);
  }
  if (params.view === 'affiliate') {
    const account = await getAffiliateAccount(supabase, identity.user.id);
    if (account.error) return respond(account.statusCode, { error: account.error }, headers);
    const affiliate = account.affiliate;
    const [
      { data: balance, error: balanceError },
      { data: payoutSettings, error: payoutSettingsError },
      { data: payouts, error: payoutsError },
      { count: clickCount, error: clickError },
      { data: paymentSettings, error: paymentSettingsError }
    ] = await Promise.all([
      supabase.from('affiliate_balances').select('*').eq('affiliate_id', affiliate.id).maybeSingle(),
      supabase.from('affiliate_payout_settings').select('method,account_name,account_number').eq('affiliate_id', affiliate.id).maybeSingle(),
      supabase.from('payout_requests').select('*').eq('affiliate_id', affiliate.id).order('requested_at', { ascending: false }).limit(50),
      supabase.from('affiliate_click_visitors').select('affiliate_id', { count: 'exact', head: true }).eq('affiliate_id', affiliate.id),
      supabase.from('payment_settings').select('minimum_payout,tranzak_collection_fee_rate,moncash_withdrawal_fee_rate,natcash_withdrawal_fee_rate').eq('id', true).single()
    ]);
    const dashboardQueryError = [
      ['affiliate balance', balanceError],
      ['affiliate payout settings', payoutSettingsError],
      ['affiliate payouts', payoutsError],
      ['payment settings', paymentSettingsError]
    ].find(([, error]) => error);
    if (dashboardQueryError) {
      throw new Error(`Unable to load ${dashboardQueryError[0]}: ${dashboardQueryError[1].message}`);
    }
    if (clickError) console.error('Affiliate visit count unavailable:', clickError.message);
    const [transactions, referredOrders, eligibleProducts, vendorReferralsResult] = await Promise.all([
      fetchAllRows((offset, end) => supabase.from('ledger_reporting')
        .select('id,amount,entry_type,reverses_entry_type,effective_status,created_at,note')
        .eq('account_type', 'affiliate').eq('account_id', affiliate.id)
        .order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, end)),
      fetchAllRows((offset, end) => supabase.from('order_items').select('id,order_group_id')
        .eq('affiliate_id', affiliate.id).order('id', { ascending: true }).range(offset, end)),
      fetchAllRows((offset, end) => supabase.from('marketplace_public_products')
        .select('id,title,price,category,stock,image_url,seller_id,affiliate_enabled,affiliate_commission_rate')
        .eq('affiliate_enabled', true).gt('affiliate_commission_rate', 0)
        .gt('stock', 0).order('created_at', { ascending: false }).range(offset, end)),
      supabase.from('vendor_applications')
        .select('id', { count: 'exact', head: true })
        .eq('referred_by_affiliate_id', affiliate.id).eq('status', 'approved')
    ]);
    if (vendorReferralsResult.error) throw vendorReferralsResult.error;
    const activeProducts = eligibleProducts;
    const totalCommission = (transactions || []).reduce((sum, entry) => {
      if (['affiliate_commission', 'vendor_referral_commission'].includes(entry.entry_type)) return sum + Number(entry.amount);
      if (entry.entry_type === 'refund' && ['affiliate_commission', 'vendor_referral_commission'].includes(entry.reverses_entry_type)) return sum + Number(entry.amount);
      return sum;
    }, 0);
    const pendingWithdrawal = (payouts || []).filter((payout) => ['requested', 'approved'].includes(payout.status))
      .reduce((sum, payout) => sum + Number(payout.amount), 0);
    const sales = new Set(referredOrders.map((item) => item.order_group_id)).size;
    return respond(200, {
      affiliate,
      balance: balance || { pending_balance: 0, available_balance: 0, total_paid_out: 0 },
      payout_settings: payoutSettings,
      payouts: payouts || [],
      fee_rates: paymentSettings,
      transactions: transactions.slice(0, 50),
      total_commission: totalCommission,
      pending_withdrawal: pendingWithdrawal,
      sales,
      vendor_referrals: vendorReferralsResult.count || 0,
      products: activeProducts,
      clicks: clickError ? null : (clickCount || 0),
      minimum_payout: Number(paymentSettings?.minimum_payout || 100)
    }, headers);
  }

  if (!await isAdmin(identity.user.id)) return respond(403, { error: 'Admin access required' }, headers);
  if (params.view === 'order-tracking') return await getAdminOrderTracking(params, headers);
  if (params.view === 'admin') {
    const fourPochSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const [
      { data: payments, error: paymentError },
      { data: settings },
      { data: payoutHistory, error: historyError },
      ledgerEntries,
      ledgerEvents,
      paidRegistrationRows,
      allSellerProfiles,
      allAffiliateAccounts,
      { data: fourPochPayments, error: fourPochPaymentsError },
      { data: registrationPayments, error: registrationPaymentsError }
    ] = await Promise.all([
      supabase.from('marketplace_payments').select('*').or('payment_status.eq.pending_verification,and(payment_status.eq.pending_payment,payment_method.eq.cash)').order('created_at', { ascending: true }).limit(100),
      supabase.from('payment_settings').select('*').eq('id', true).single(),
      supabase.from('payout_requests').select('*').in('status', ['paid', 'rejected']).order('requested_at', { ascending: false }).limit(100),
      fetchAllRows((offset, end) => supabase.from('ledger_entries')
        .select('id,account_type,account_id,entry_type,amount,status,reversal_of,note')
        .in('account_type', ['platform', 'supplier', 'affiliate']).order('id').range(offset, end)),
      fetchAllRows((offset, end) => supabase.from('ledger_entry_events')
        .select('id,ledger_entry_id,status,created_at').order('created_at').order('id').range(offset, end)),
      fetchAllRows((offset, end) => supabase.from('vendor_registration_payments')
        .select('application_id,expected_amount,status').eq('status', 'paid')
        .order('created_at').range(offset, end)),
      fetchAllRows((offset, end) => supabase.from('profiles')
        .select('id,full_name,email,shop_name').in('role', ['seller', 'admin']).eq('is_active_seller', true)
        .order('id').range(offset, end)),
      fetchAllRows((offset, end) => supabase.from('affiliates')
        .select('id,user_id,referral_code').order('id').range(offset, end)),
      supabase.from('marketplace_payments')
        .select('order_group_id,payment_reference,payment_method,expected_amount,currency,payment_status,provider_transaction_id,provider_checkout_url,customer_name,customer_phone,paid_at,created_at')
        .not('provider_checkout_url', 'is', null).eq('payment_status', 'paid')
        .gte('paid_at', fourPochSince).order('paid_at', { ascending: false }).limit(30),
      supabase.from('vendor_registration_payments')
        .select('id,application_id,user_id,order_id,expected_amount,currency,status,provider_transaction_id,created_at,paid_at,refund_reference')
        .order('created_at', { ascending: false }).limit(30)
    ]);
    if (paymentError) throw paymentError;
    if (historyError) throw historyError;

    const approvedApplicationIds = new Set(await fetchAllRows((offset, end) => supabase.from('vendor_applications')
      .select('id').eq('status', 'approved').order('id').range(offset, end))
      .then((applications) => applications.map((application) => application.id)));
    const accountBalancesByKey = calculateLedgerAccountBalances(ledgerEntries, ledgerEvents);
    const platformCommissionTotal = sumPlatformCommission(ledgerEntries);
    const vendorSubscriptionRevenue = sumPlatformRevenueByNote(ledgerEntries, 'vendor_subscription_revenue');
    const productPromotionRevenue = sumPlatformRevenueByNote(ledgerEntries, 'product_promotion_revenue');
    const vendorRegistrationRetained = calculateVendorRegistrationRetained(
      paidRegistrationRows,
      approvedApplicationIds,
      ledgerEntries
    );

    const payouts = await fetchAllRows((offset, end) => supabase.from('payout_requests')
      .select('*').in('status', ['requested', 'approved']).order('requested_at', { ascending: true }).order('id').range(offset, end));
    const paymentGroupIds = [...new Set([
      ...(payments || []),
      ...(fourPochPayments || [])
    ].map((payment) => payment.order_group_id).filter(Boolean))];
    let attributionByGroup = new Map();
    let attributionError = null;
    try {
      attributionByGroup = await getMarketplacePaymentAttribution(supabase, paymentGroupIds);
    } catch (error) {
      attributionError = error.message || 'Pa kapab chaje detay machann/afilye yo.';
    }

    let detailedFourPochPayments = [];
    if (!fourPochPaymentsError) {
      detailedFourPochPayments = (fourPochPayments || []).map((payment) => ({
        ...payment,
        provider: String(payment.provider_transaction_id || '').startsWith('boutique-piyay-')
          ? '4Poch'
          : /^\d+$/.test(String(payment.provider_transaction_id || ''))
            ? 'Tranzak'
            : 'Gateway',
        ...(attributionByGroup.get(payment.order_group_id) || {})
      }));
    }

    let detailedRegistrationPayments = [];
    let registrationPaymentsErrorMessage = registrationPaymentsError?.message || null;
    if (!registrationPaymentsError) {
      try {
        detailedRegistrationPayments = await getVendorRegistrationPaymentDetails(supabase, registrationPayments || []);
      } catch (error) {
        registrationPaymentsErrorMessage = error.message || 'Pa kapab chaje detay nouvo machann yo.';
      }
    }
    const supplierIds = [...new Set([
      ...(allSellerProfiles || []).map((profile) => profile.id),
      ...(ledgerEntries || []).filter((entry) => entry.account_type === 'supplier').map((entry) => entry.account_id),
      ...[...payouts, ...(payoutHistory || [])].map((payout) => payout.supplier_id)
    ].filter(Boolean))];
    const sellerProfileIds = new Set((allSellerProfiles || []).map((profile) => profile.id));
    const missingSupplierProfileIds = supplierIds.filter((id) => !sellerProfileIds.has(id));
    const missingSupplierProfiles = missingSupplierProfileIds.length
      ? await fetchAllRows((offset, end) => supabase.from('profiles')
        .select('id,full_name,email,shop_name').in('id', missingSupplierProfileIds)
        .order('id').range(offset, end))
      : [];
    const supplierProfiles = [...(allSellerProfiles || []), ...missingSupplierProfiles];
    const supplierProfilesById = new Map(supplierProfiles.map((profile) => [profile.id, profile]));
    const affiliateIds = [...new Set([
      ...(allAffiliateAccounts || []).map((affiliate) => affiliate.id),
      ...(ledgerEntries || []).filter((entry) => entry.account_type === 'affiliate').map((entry) => entry.account_id),
      ...[...payouts, ...(payoutHistory || [])].map((payout) => payout.affiliate_id)
    ].filter(Boolean))];
    const affiliateAccountsById = new Map((allAffiliateAccounts || []).map((affiliate) => [affiliate.id, affiliate]));
    const missingAffiliateIds = affiliateIds.filter((id) => !affiliateAccountsById.has(id));
    const missingAffiliateAccounts = missingAffiliateIds.length
      ? await fetchAllRows((offset, end) => supabase.from('affiliates')
        .select('id,user_id,referral_code').in('id', missingAffiliateIds)
        .order('id').range(offset, end))
      : [];
    missingAffiliateAccounts.forEach((affiliate) => affiliateAccountsById.set(affiliate.id, affiliate));
    const affiliateAccounts = [...affiliateAccountsById.values()];
    const affiliateUserIds = [...new Set(affiliateAccounts.map((affiliate) => affiliate.user_id).filter(Boolean))];
    const affiliateProfilesResult = affiliateUserIds.length
      ? await supabase.from('profiles').select('id,full_name,email').in('id', affiliateUserIds)
      : { data: [], error: null };
    if (affiliateProfilesResult.error) throw affiliateProfilesResult.error;

    const affiliateProfilesById = new Map((affiliateProfilesResult.data || []).map((profile) => [profile.id, profile]));
    const getAccountBalance = (accountType, accountId) => accountBalancesByKey.get(`${accountType}:${accountId}`)
      || { pending_balance: 0, available_balance: 0, total_paid_out: 0 };
    const payoutTotals = {
      supplier: { pending_balance: 0, available_balance: 0, total_paid_out: 0, requested_payouts: 0, approved_payouts: 0, open_payouts: 0, total_owed: 0 },
      affiliate: { pending_balance: 0, available_balance: 0, total_paid_out: 0, requested_payouts: 0, approved_payouts: 0, open_payouts: 0, total_owed: 0 }
    };
    for (const [key, balance] of accountBalancesByKey) {
      const accountType = key.slice(0, key.indexOf(':'));
      const totals = payoutTotals[accountType];
      if (!totals) continue;
      totals.pending_balance += balance.pending_balance;
      totals.available_balance += balance.available_balance;
      totals.total_paid_out += balance.total_paid_out;
    }
    const enrichPayout = (payout, estimateMissingFee = false) => {
      const isAffiliate = payout.account_type === 'affiliate';
      const affiliate = isAffiliate ? affiliateAccountsById.get(payout.affiliate_id) : null;
      const profile = isAffiliate
        ? affiliateProfilesById.get(affiliate?.user_id)
        : supplierProfilesById.get(payout.supplier_id);
      const balance = getAccountBalance(isAffiliate ? 'affiliate' : 'supplier', isAffiliate ? payout.affiliate_id : payout.supplier_id);
      const hasFeeSnapshot = payout.withdrawal_fee_amount !== null
        && payout.withdrawal_fee_amount !== undefined
        && payout.net_amount !== null
        && payout.net_amount !== undefined;
      const payoutFee = hasFeeSnapshot
        ? {
          rate: payout.withdrawal_fee_rate === null ? null : Number(payout.withdrawal_fee_rate),
          fee: Number(payout.withdrawal_fee_amount),
          net: Number(payout.net_amount)
        }
        : estimateMissingFee && ['requested', 'approved'].includes(payout.status)
          ? calculatePayoutFee(payout.amount, payout.method, settings)
          : { rate: null, fee: null, net: null };
      return {
        ...payout,
        withdrawal_fee_rate: payoutFee.rate,
        withdrawal_fee_amount: payoutFee.fee,
        net_amount: payoutFee.net,
        withdrawal_fee_is_estimate: !hasFeeSnapshot && payoutFee.fee !== null,
        owner_name: profile?.full_name || profile?.shop_name || profile?.email || null,
        owner_email: profile?.email || null,
        shop_name: profile?.shop_name || null,
        pending_balance: Number(balance?.pending_balance || 0),
        available_balance: Number(balance?.available_balance || 0),
        total_paid_out: Number(balance?.total_paid_out || 0)
      };
    };
    const detailedPayouts = payouts.map((payout) => enrichPayout(payout, true));
    const detailedPayoutHistory = (payoutHistory || []).map((payout) => enrichPayout(payout));
    for (const payout of detailedPayouts) {
      const totals = payoutTotals[payout.account_type];
      if (!totals) continue;
      const amount = Number(payout.amount || 0);
      totals.open_payouts += amount;
      if (payout.status === 'requested') totals.requested_payouts += amount;
      if (payout.status === 'approved') totals.approved_payouts += amount;
    }
    for (const totals of Object.values(payoutTotals)) {
      totals.total_owed = totals.pending_balance + totals.available_balance + totals.open_payouts;
    }
    const supplierAccounts = supplierProfiles.map((profile) => ({
      supplier_id: profile.id,
      shop_name: profile.shop_name || profile.full_name || 'Boutik san non',
      email: profile.email || '',
      ...calculateAccountBalance(
        getAccountBalance('supplier', profile.id),
        detailedPayouts.filter((payout) => payout.account_type === 'supplier' && payout.supplier_id === profile.id)
      )
    })).sort((a, b) => b.total_owed - a.total_owed || a.shop_name.localeCompare(b.shop_name));
    const affiliateAccountsWithBalances = affiliateAccounts.map((affiliate) => {
      const profile = affiliateProfilesById.get(affiliate.user_id);
      return {
        affiliate_id: affiliate.id,
        referral_code: affiliate.referral_code || '',
        owner_name: profile?.full_name || profile?.email || 'Afilye san non',
        email: profile?.email || '',
        ...calculateAccountBalance(
          getAccountBalance('affiliate', affiliate.id),
          detailedPayouts.filter((payout) => payout.account_type === 'affiliate' && payout.affiliate_id === affiliate.id)
        )
      };
    }).sort((a, b) => b.total_owed - a.total_owed || a.owner_name.localeCompare(b.owner_name));

    const rows = await Promise.all((payments || []).map(async (payment) => {
      if (!payment.payment_proof_path) return { ...payment, ...(attributionByGroup.get(payment.order_group_id) || {}), proof_url: null };
      const { data } = await supabase.storage.from('payment-proofs').createSignedUrl(payment.payment_proof_path, 300);
      return { ...payment, ...(attributionByGroup.get(payment.order_group_id) || {}), proof_url: data?.signedUrl || null };
    }));
    return respond(200, {
      payments: rows,
      fourpoch_payments: detailedFourPochPayments,
      fourpoch_payments_error: fourPochPaymentsError?.message || null,
      payment_attribution_error: attributionError,
      vendor_registration_payments: detailedRegistrationPayments,
      vendor_registration_payments_error: registrationPaymentsErrorMessage,
      payouts: detailedPayouts,
      payout_history: detailedPayoutHistory,
      payout_totals: payoutTotals,
      supplier_accounts: supplierAccounts,
      affiliate_accounts: affiliateAccountsWithBalances,
      platform_money: {
        marketplace_commission: platformCommissionTotal,
        vendor_registration_retained: vendorRegistrationRetained,
        vendor_subscription_revenue: vendorSubscriptionRevenue,
        product_promotion_revenue: productPromotionRevenue,
        total_earned: platformCommissionTotal + vendorRegistrationRetained
          + vendorSubscriptionRevenue + productPromotionRevenue
      },
      settings
    }, headers);
  }
  if (params.view === 'report') return await getReport(params, headers);
  return respond(400, { error: 'Unknown view' }, headers);
}

async function submitDeliveryProof(body, user, headers) {
  const orderId = String(body.order_id || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
    return respond(400, { error: 'Invalid order ID' }, headers);
  }
  const proof = readProof(body.proof?.data);
  if (proof.error) return respond(400, { error: proof.error }, headers);

  const { data: profile, error: profileError } = await supabase.from('profiles')
    .select('role,is_active_seller').eq('id', user.id).maybeSingle();
  if (profileError) throw profileError;
  if (!isActiveSellerProfile(profile)) {
    return respond(403, { error: 'Active supplier account required' }, headers);
  }

  const { data: order, error: orderError } = await supabase.from('orders')
    .select('id,seller_id,order_status,payment_status,payment_method,delivery_proof_status')
    .eq('id', orderId).maybeSingle();
  if (orderError) throw orderError;
  if (!order || order.seller_id !== user.id) return respond(404, { error: 'Order not found' }, headers);
  if (order.order_status !== 'shipped'
    || !(['paid'].includes(order.payment_status)
      || (order.payment_method === 'cash' && order.payment_status === 'pending_payment'))
    || ['pending', 'approved', 'customer_confirmed'].includes(order.delivery_proof_status)) {
    return respond(409, { error: 'This order is not eligible for a delivery proof' }, headers);
  }

  const proofPath = `${orderId}/${require('crypto').randomUUID()}.${proof.extension}`;
  const { error: uploadError } = await supabase.storage.from('delivery-proofs').upload(proofPath, proof.buffer, {
    contentType: proof.mime,
    upsert: false
  });
  if (uploadError) throw uploadError;

  const { error: saveError } = await supabase.rpc('submit_marketplace_delivery_proof', {
    p_order_id: orderId,
    p_supplier_id: user.id,
    p_storage_path: proofPath,
    p_mime_type: proof.mime
  });
  if (saveError) {
    const { error: cleanupError } = await supabase.storage.from('delivery-proofs').remove([proofPath]);
    if (cleanupError) console.error('Unable to remove unlinked delivery proof:', cleanupError.message);
    throw saveError;
  }
  return respond(201, { ok: true }, headers);
}

async function getAdminOrderTracking(params, headers) {
  const pageSize = 25;
  const requestedPage = Number.parseInt(params.page || '1', 10);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const from = (page - 1) * pageSize;
  const allowedStatuses = ['pending', 'pending_verification', 'paid', 'shipped', 'delivered', 'cancelled', 'expired', 'failed', 'refunded'];
  let orderQuery = supabase.from('orders')
    .select('id,order_group_id,seller_id,buyer_id,product_title,customer_name,customer_email,customer_phone,amount,total_amount,total_price,payment_method,payment_status,order_status,status,created_at,updated_at,shipped_at,delivered_at,delivery_proof_status,delivery_proof_submitted_at,delivery_proof_rejection_reason', { count: 'exact' })
    .order('created_at', { ascending: false }).order('id', { ascending: false })
    .range(from, from + pageSize - 1);
  if (allowedStatuses.includes(params.status)) {
    const statusColumn = ['pending_verification', 'failed', 'refunded'].includes(params.status)
      ? 'payment_status'
      : 'order_status';
    orderQuery = orderQuery.eq(statusColumn, params.status);
  }
  const { data: orders, error: ordersError, count } = await orderQuery;
  if (ordersError) throw ordersError;
  if (!orders?.length) return respond(200, { orders: [], page, page_size: pageSize, total: count || 0 }, headers);

  const orderIds = orders.map((order) => order.id);
  const groupIds = [...new Set(orders.map((order) => order.order_group_id).filter(Boolean))];
  const [{ data: payments, error: paymentsError }, { data: proofs, error: proofsError },
    { data: items, error: itemsError }, { data: audits, error: auditsError },
    { data: ledger, error: ledgerError }] = await Promise.all([
    groupIds.length ? supabase.from('marketplace_payments')
      .select('order_group_id,payment_method,expected_amount,currency,payment_status,provider_transaction_id,payment_proof_path,created_at,paid_at,rejection_reason')
      .in('order_group_id', groupIds) : Promise.resolve({ data: [], error: null }),
    supabase.from('order_delivery_proofs')
      .select('id,order_id,supplier_id,storage_path,mime_type,status,submitted_at,resolved_by,resolved_at,rejection_reason')
      .in('order_id', orderIds).order('submitted_at', { ascending: false }),
    supabase.from('order_items')
      .select('id,order_id,product_id,quantity,unit_price,line_total,commission_amount,commission_allocation_model,supplier_net,affiliate_amount,payment_processing_fee_rate,payment_processing_fee')
      .in('order_id', orderIds),
    supabase.from('audit_log')
      .select('actor_id,action,entity_type,entity_id,details,created_at')
      .in('entity_id', [...orderIds, ...groupIds]).order('created_at', { ascending: true }).limit(1000),
    supabase.from('ledger_entries')
      .select('id,order_id,order_item_id,account_type,amount,status,created_at')
      .in('order_id', orderIds)
  ]);
  if (paymentsError) throw paymentsError;
  if (proofsError) throw proofsError;
  if (itemsError) throw itemsError;
  if (auditsError) throw auditsError;
  if (ledgerError) throw ledgerError;

  const productIds = [...new Set((items || []).map((item) => item.product_id).filter(Boolean))];
  const ledgerIds = (ledger || []).map((entry) => entry.id);
  const [productsResult, ledgerEventsResult] = await Promise.all([
    productIds.length
      ? supabase.from('user_products').select('id,title').in('id', productIds)
      : Promise.resolve({ data: [], error: null }),
    ledgerIds.length
      ? supabase.from('ledger_entry_events').select('ledger_entry_id,status,note,created_at')
        .in('ledger_entry_id', ledgerIds).order('created_at', { ascending: true })
      : Promise.resolve({ data: [], error: null })
  ]);
  if (productsResult.error) throw productsResult.error;
  if (ledgerEventsResult.error) throw ledgerEventsResult.error;

  const paymentByGroup = new Map((payments || []).map((payment) => [payment.order_group_id, payment]));
  const productById = new Map((productsResult.data || []).map((product) => [product.id, product]));
  const latestProofByOrder = new Map();
  for (const proof of proofs || []) if (!latestProofByOrder.has(proof.order_id)) latestProofByOrder.set(proof.order_id, proof);
  const auditsByEntity = new Map();
  for (const entry of audits || []) {
    if (!auditsByEntity.has(entry.entity_id)) auditsByEntity.set(entry.entity_id, []);
    auditsByEntity.get(entry.entity_id).push(entry);
  }
  const ledgerItemsByOrder = new Map();
  for (const entry of ledger || []) {
    if (!ledgerItemsByOrder.has(entry.order_id)) ledgerItemsByOrder.set(entry.order_id, []);
    ledgerItemsByOrder.get(entry.order_id).push(entry);
  }
  const latestLedgerEvent = new Map();
  for (const entry of ledgerEventsResult.data || []) latestLedgerEvent.set(entry.ledger_entry_id, entry);

  const actorIds = [...new Set([
    ...orders.flatMap((order) => [order.seller_id, order.buyer_id]),
    ...(audits || []).map((entry) => entry.actor_id),
    ...(proofs || []).flatMap((proof) => [proof.supplier_id, proof.resolved_by])
  ].filter(Boolean))];
  const { data: profiles, error: profilesError } = actorIds.length
    ? await supabase.from('profiles').select('id,full_name,email,shop_name').in('id', actorIds)
    : { data: [], error: null };
  if (profilesError) throw profilesError;
  const profileById = new Map((profiles || []).map((profile) => [profile.id, profile]));

  const signedProofs = await Promise.all((proofs || []).map(async (proof) => {
    const { data, error } = await supabase.storage.from('delivery-proofs').createSignedUrl(proof.storage_path, 300);
    if (error) throw error;
    return [proof.id, data?.signedUrl || null];
  }));
  const signedProofById = new Map(signedProofs);
  const signedPaymentProofs = await Promise.all((payments || []).filter((payment) => payment.payment_proof_path)
    .map(async (payment) => {
      const { data, error } = await supabase.storage.from('payment-proofs')
        .createSignedUrl(payment.payment_proof_path, 300);
      if (error) throw error;
      return [payment.order_group_id, data?.signedUrl || null];
    }));
  const signedPaymentProofByGroup = new Map(signedPaymentProofs);

  const actionLabels = {
    payment_submitted: 'Kliyan soumèt tranzaksyon pou verifikasyon',
    payment_confirmed: 'Admin verifye peman an',
    payment_rejected: 'Admin rejte peman an',
    seller_order_shipped: 'Machann make kòmand lan anbake',
    seller_delivery_proof_submitted: 'Machann voye prèv livrezon',
    delivery_proof_approve: 'Admin apwouve livrezon',
    delivery_proof_reject: 'Admin rejte prèv la',
    delivery_confirmed: 'Kliyan konfime livrezon',
    order_refunded: 'Kòmand lan ranbouse'
  };
  const result = await Promise.all(orders.map(async (order) => {
    const seller = profileById.get(order.seller_id);
    const proof = latestProofByOrder.get(order.id);
    const payment = paymentByGroup.get(order.order_group_id);
    const orderItems = (items || []).filter((item) => item.order_id === order.id);
    const entries = ledgerItemsByOrder.get(order.id) || [];
    const allocation = calculateOrderFundAllocation(orderItems);
    const paymentStatus = payment?.payment_status || order.payment_status;
    const ledgerStatus = entries.length ? 'posted'
      : paymentStatus === 'paid' ? 'missing' : 'awaiting_payment';
    const fundsFor = (accountType) => {
      const accountEntries = entries.filter((entry) => entry.account_type === accountType);
      const amount = accountEntries.reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
      const statuses = accountEntries.map((entry) => latestLedgerEvent.get(entry.id)?.status || entry.status);
      const status = !accountEntries.length ? 'not_created'
        : statuses.every((value) => value === 'available') ? 'available'
          : statuses.every((value) => value === 'paid') ? 'paid'
            : statuses.some((value) => value === 'reversed') ? 'reversed' : 'pending';
      return { amount, status };
    };
    const timeline = [
      { action: 'order_created', label: 'Kòmand lan kreye', created_at: order.created_at, actor_name: order.customer_name || 'Kliyan' },
      ...(auditsByEntity.get(order.id) || []).map((entry) => ({
        action: entry.action,
        label: actionLabels[entry.action] || entry.action,
        created_at: entry.created_at,
        actor_name: profileById.get(entry.actor_id)?.full_name || profileById.get(entry.actor_id)?.shop_name || (entry.actor_id ? 'Itilizatè' : 'Sistèm'),
        details: entry.details
      })),
      ...(auditsByEntity.get(order.order_group_id) || []).map((entry) => ({
        action: entry.action,
        label: actionLabels[entry.action] || entry.action,
        created_at: entry.created_at,
        actor_name: profileById.get(entry.actor_id)?.full_name || 'Admin',
        details: entry.details
      })),
      ...(ledgerEventsResult.data || []).filter((event) => entries.some((entry) => entry.id === event.ledger_entry_id))
        .map((event) => ({ action: `ledger_${event.status}`, label: `Lajan machann: ${event.status}`, created_at: event.created_at, actor_name: 'Sistèm', details: { note: event.note } }))
    ].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    return {
      ...order,
      seller_name: seller?.shop_name || seller?.full_name || order.seller_name || 'Machann',
      products: orderItems.map((item) => ({
        title: productById.get(item.product_id)?.title || order.product_title || 'Pwodwi',
        quantity: item.quantity,
        amount: Number(item.line_total || Number(item.unit_price || 0) * Number(item.quantity || 0))
      })),
      fund_allocation: {
        ...allocation,
        available: orderItems.length > 0,
        ledger_status: ledgerStatus,
        items: allocation.items.map((item) => ({
          ...item,
          title: productById.get(item.product_id)?.title || order.product_title || 'Pwodwi'
        }))
      },
      payment: payment ? { ...payment, proof_url: signedPaymentProofByGroup.get(payment.order_group_id) || null } : null,
      delivery_proof: proof ? { ...proof, proof_url: signedProofById.get(proof.id) || null } : null,
      merchant_funds: fundsFor('supplier'),
      affiliate_funds: fundsFor('affiliate'),
      timeline
    };
  }));
  return respond(200, { orders: result, page, page_size: pageSize, total: count || 0 }, headers);
}

async function submitPayment(body, headers) {
  const groupId = String(body.order_group_id || '').trim();
  const phone = String(body.customer_phone || '').trim();
  const transactionId = String(body.provider_transaction_id || '').trim();
  if (!/^BP-[A-F0-9]{10}$/i.test(groupId) || !phone || !transactionId || transactionId.length > 120) {
    return respond(400, { error: 'Order reference, phone, and transaction ID are required' }, headers);
  }
  let proofPath = null;
  if (body.proof?.data) {
    const proof = readProof(body.proof.data);
    if (proof.error) return respond(400, { error: proof.error }, headers);
    proofPath = `${groupId}/${require('crypto').randomUUID()}.${proof.extension}`;
    const { error: uploadError } = await supabase.storage.from('payment-proofs').upload(proofPath, proof.buffer, {
      contentType: proof.mime, upsert: false
    });
    if (uploadError) throw uploadError;
  }
  const { error } = await supabase.rpc('submit_manual_payment', {
    p_order_group_id: groupId,
    p_customer_phone: phone,
    p_provider_transaction_id: transactionId,
    p_payment_proof_path: proofPath
  });
  if (error) {
    if (proofPath) await supabase.storage.from('payment-proofs').remove([proofPath]);
    throw error;
  }
  if (proofPath) {
    const { data: savedPayment } = await supabase.from('marketplace_payments').select('payment_proof_path')
      .eq('order_group_id', groupId).maybeSingle();
    if (savedPayment?.payment_proof_path !== proofPath) await supabase.storage.from('payment-proofs').remove([proofPath]);
  }
  return respond(200, { ok: true, payment_status: 'pending_verification' }, headers);
}

function readProof(data) {
  if (!data || typeof data !== 'string') return { error: 'Choose a delivery photo or receipt' };
  const encoded = String(data).replace(/^data:[^;]+;base64,/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length > Math.ceil(maxProofBytes * 4 / 3)) {
    return { error: 'Payment image is too large or malformed' };
  }
  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length || buffer.length > maxProofBytes) return { error: 'Payment image must be 4 MB or smaller' };
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { buffer, mime: 'image/png', extension: 'png' };
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { buffer, mime: 'image/jpeg', extension: 'jpg' };
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return { buffer, mime: 'image/webp', extension: 'webp' };
  return { error: 'Only valid PNG, JPG, or WEBP images are accepted' };
}

async function getReport(params, headers) {
  const from = params.from ? new Date(params.from).toISOString() : '1970-01-01T00:00:00.000Z';
  const to = params.to ? new Date(params.to).toISOString() : new Date().toISOString();
  const data = [];
  for (let offset = 0; ; offset += 1000) {
    let query = supabase.from('ledger_reporting').select('id,entry_type,reverses_entry_type,account_type,account_id,amount,effective_status,method,note,created_at')
      .gte('created_at', from).lte('created_at', to).order('created_at', { ascending: true }).order('id', { ascending: true }).range(offset, offset + 999);
    if (['moncash', 'natcash', 'cash', 'bank'].includes(params.method)) query = query.eq('method', params.method);
    const { data: page, error } = await query;
    if (error) throw error;
    data.push(...(page || []));
    if (!page || page.length < 1000) break;
  }
  const totals = (data || []).reduce((result, entry) => {
    const amount = Number(entry.amount);
    if (entry.entry_type === 'sale') result.total_sales -= amount;
    if (entry.entry_type === 'refund' && entry.reverses_entry_type === 'sale') result.total_sales -= amount;
    if (entry.entry_type === 'commission') result.platform_commission += amount;
    if (entry.entry_type === 'refund' && entry.reverses_entry_type === 'commission') result.platform_commission += amount;
    if (['affiliate_commission', 'vendor_referral_commission'].includes(entry.entry_type)) result.affiliate_commission += amount;
    if (entry.entry_type === 'refund' && ['affiliate_commission', 'vendor_referral_commission'].includes(entry.reverses_entry_type)) result.affiliate_commission += amount;
    if (entry.entry_type === 'adjustment'
      && String(entry.note || '').toLocaleLowerCase().includes('vendor_subscription_revenue')) {
      result.vendor_subscription_revenue += amount;
    }
    if (entry.entry_type === 'adjustment'
      && String(entry.note || '').toLocaleLowerCase().includes('product_promotion_revenue')) {
      result.product_promotion_revenue += amount;
    }
    if (entry.entry_type === 'affiliate_commission'
      && String(entry.note || '').toLocaleLowerCase().includes('vendor subscription')) {
      result.vendor_subscription_commission += amount;
    }
    if (entry.account_type === 'supplier' && ['pending', 'available'].includes(entry.effective_status)) result.supplier_due += amount;
    if (entry.entry_type === 'payout' && entry.account_type !== 'platform' && entry.effective_status === 'paid') result.paid_out += Math.abs(amount);
    return result;
  }, {
    total_sales: 0,
    platform_commission: 0,
    affiliate_commission: 0,
    vendor_subscription_commission: 0,
    vendor_subscription_revenue: 0,
    product_promotion_revenue: 0,
    supplier_due: 0,
    paid_out: 0
  });
  if (params.format === 'csv') {
    headers['Content-Type'] = 'text/csv; charset=utf-8';
    headers['Content-Disposition'] = 'attachment; filename="boutique-piyay-ledger.csv"';
    const escape = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const lines = ['created_at,entry_type,account_type,account_id,amount,status,method,note'];
    for (const row of data || []) lines.push([row.created_at, row.entry_type, row.account_type, row.account_id || '', row.amount, row.effective_status, row.method, row.note].map(escape).join(','));
    return { statusCode: 200, headers, body: lines.join('\n') };
  }
  return respond(200, { from, to, totals, entries: data || [] }, headers);
}

async function getIdentity(authorization = '') {
  const token = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!token) return { user: null };
  const { data, error } = await supabase.auth.getUser(token);
  return { user: error ? null : data?.user || null };
}

async function isAdmin(userId) {
  const { data } = await supabase.from('profiles').select('role').eq('id', userId).maybeSingle();
  return data?.role === 'admin';
}

function isActiveSellerProfile(profile) {
  return profile?.is_active_seller === true
    && (profile.role === 'seller' || profile.role === 'admin');
}

function respond(statusCode, payload, headers) {
  return { statusCode, headers, body: JSON.stringify(payload) };
}

function getHeaderValue(headers, name) {
  const header = Object.entries(headers || {})
    .find(([headerName]) => headerName.toLowerCase() === name.toLowerCase());
  return header?.[1] || '';
}

function normalizeWhatsAppNumber(value) {
  const digits = String(value || '').replace(/\D/g, '');
  const normalized = digits.startsWith('00') ? digits.slice(2) : digits;
  if (normalized.length === 8) return `509${normalized}`;
  return /^\d{10,15}$/.test(normalized) ? normalized : null;
}

async function getMarketplacePaymentAttribution(database, orderGroupIds) {
  if (!orderGroupIds.length) return new Map();
  const [{ data: orders, error: ordersError }, { data: items, error: itemsError }] = await Promise.all([
    database.from('orders').select('id,order_group_id,seller_id,customer_name,customer_phone').in('order_group_id', orderGroupIds),
    database.from('order_items')
      .select('id,order_id,order_group_id,product_id,supplier_id,quantity,line_total,supplier_net,affiliate_id,affiliate_amount,payment_processing_fee_rate,payment_processing_fee')
      .in('order_group_id', orderGroupIds)
  ]);
  if (ordersError) throw new Error(`Pa kapab idantifye machann kòmand yo: ${ordersError.message}`);
  if (itemsError) throw new Error(`Pa kapab idantifye pwodwi ak afilyasyon kòmand yo: ${itemsError.message}`);

  const sellerIds = [...new Set([
    ...(orders || []).map((order) => order.seller_id),
    ...(items || []).map((item) => item.supplier_id)
  ].filter(Boolean))];
  const affiliateIds = [...new Set((items || []).map((item) => item.affiliate_id).filter(Boolean))];
  const productIds = [...new Set((items || []).map((item) => item.product_id).filter(Boolean))];
  const [sellerProfilesResult, affiliateAccountsResult, productsResult] = await Promise.all([
    sellerIds.length
      ? database.from('profiles').select('id,full_name,shop_name').in('id', sellerIds)
      : Promise.resolve({ data: [], error: null }),
    affiliateIds.length
      ? database.from('affiliates').select('id,user_id,referral_code').in('id', affiliateIds)
      : Promise.resolve({ data: [], error: null }),
    productIds.length
      ? database.from('user_products').select('id,title').in('id', productIds)
      : Promise.resolve({ data: [], error: null })
  ]);
  if (sellerProfilesResult.error) throw new Error(`Pa kapab chaje non boutik yo: ${sellerProfilesResult.error.message}`);
  if (affiliateAccountsResult.error) throw new Error(`Pa kapab chaje kòd afilye yo: ${affiliateAccountsResult.error.message}`);
  if (productsResult.error) throw new Error(`Pa kapab chaje non pwodwi yo: ${productsResult.error.message}`);

  const affiliateAccounts = affiliateAccountsResult.data || [];
  const affiliateUserIds = [...new Set(affiliateAccounts.map((affiliate) => affiliate.user_id).filter(Boolean))];
  const affiliateProfilesResult = affiliateUserIds.length
    ? await database.from('profiles').select('id,full_name,email').in('id', affiliateUserIds)
    : { data: [], error: null };
  if (affiliateProfilesResult.error) {
    throw new Error(`Pa kapab chaje non afilye yo: ${affiliateProfilesResult.error.message}`);
  }

  const orderById = new Map((orders || []).map((order) => [order.id, order]));
  const sellerById = new Map((sellerProfilesResult.data || []).map((profile) => [profile.id, profile]));
  const affiliateById = new Map(affiliateAccounts.map((affiliate) => [affiliate.id, affiliate]));
  const affiliateProfileById = new Map((affiliateProfilesResult.data || []).map((profile) => [profile.id, profile]));
  const productById = new Map((productsResult.data || []).map((product) => [product.id, product]));
  const grouped = new Map(orderGroupIds.map((id) => [id, {
    customer_name: null,
    customer_phone: null,
    sellers: new Map(),
    affiliates: new Map()
  }]));
  for (const order of orders || []) {
    const group = grouped.get(order.order_group_id);
    if (group && !group.customer_name) {
      group.customer_name = order.customer_name || null;
      group.customer_phone = order.customer_phone || null;
    }
  }

  for (const item of items || []) {
    const sellerId = item.supplier_id || orderById.get(item.order_id)?.seller_id;
    const seller = sellerById.get(sellerId);
    const product = productById.get(item.product_id);
    const title = product?.title || 'Pwodwi san non';
    const group = grouped.get(item.order_group_id);
    if (!group) continue;

    if (sellerId) {
      if (!group.sellers.has(sellerId)) {
        group.sellers.set(sellerId, {
          name: seller?.shop_name || seller?.full_name || 'Boutik san non',
          supplier_net: 0,
          payment_processing_fee_rate: 0,
          payment_processing_fee: 0,
          products: []
        });
      }
      const sellerDetail = group.sellers.get(sellerId);
      sellerDetail.supplier_net += Number(item.supplier_net || 0);
      sellerDetail.payment_processing_fee_rate = Number(item.payment_processing_fee_rate || 0);
      sellerDetail.payment_processing_fee += Number(item.payment_processing_fee || 0);
      sellerDetail.products.push({
        title,
        quantity: Number(item.quantity || 0),
        gross: Number(item.line_total || 0),
        supplier_net: Number(item.supplier_net || 0),
        payment_processing_fee_rate: Number(item.payment_processing_fee_rate || 0),
        payment_processing_fee: Number(item.payment_processing_fee || 0)
      });
    }

    if (item.affiliate_id) {
      const affiliate = affiliateById.get(item.affiliate_id);
      const affiliateProfile = affiliateProfileById.get(affiliate?.user_id);
      if (!group.affiliates.has(item.affiliate_id)) {
        group.affiliates.set(item.affiliate_id, {
          name: affiliateProfile?.full_name || affiliateProfile?.email || 'Afilye san non',
          referral_code: affiliate?.referral_code || null,
          commission: 0,
          products: []
        });
      }
      const affiliateDetail = group.affiliates.get(item.affiliate_id);
      affiliateDetail.commission += Number(item.affiliate_amount || 0);
      affiliateDetail.products.push({
        title,
        product_id: item.product_id,
        quantity: Number(item.quantity || 0),
        commission: Number(item.affiliate_amount || 0)
      });
    }
  }

  return new Map([...grouped].map(([groupId, details]) => [groupId, {
    customer_name: details.customer_name,
    customer_phone: details.customer_phone,
    sellers: [...details.sellers.values()],
    affiliates: [...details.affiliates.values()]
  }]));
}

async function getVendorRegistrationPaymentDetails(database, payments) {
  if (!payments.length) return [];
  const applicationIds = [...new Set(payments.map((payment) => payment.application_id).filter(Boolean))];
  const { data: applications, error: applicationsError } = await database.from('vendor_applications')
    .select('id,user_id,full_name,shop_name,email,whatsapp_number,status,referred_by_affiliate_id')
    .in('id', applicationIds);
  if (applicationsError) {
    throw new Error(`Pa kapab asosye peman ak aplikasyon machann yo: ${applicationsError.message}`);
  }

  const applicationById = new Map((applications || []).map((application) => [application.id, application]));
  const affiliateIds = [...new Set((applications || []).map((application) => application.referred_by_affiliate_id).filter(Boolean))];
  const { data: affiliates, error: affiliatesError } = affiliateIds.length
    ? await database.from('affiliates').select('id,user_id,referral_code').in('id', affiliateIds)
    : { data: [], error: null };
  if (affiliatesError) throw new Error(`Pa kapab idantifye afilye ki refere machann yo: ${affiliatesError.message}`);

  const affiliateAccounts = affiliates || [];
  const userIds = [...new Set([
    ...affiliateAccounts.map((affiliate) => affiliate.user_id),
    ...(applications || []).map((application) => application.user_id)
  ].filter(Boolean))];
  const { data: profiles, error: profilesError } = userIds.length
    ? await database.from('profiles').select('id,full_name,email,shop_name').in('id', userIds)
    : { data: [], error: null };
  if (profilesError) throw new Error(`Pa kapab chaje pwofil afilye/machann yo: ${profilesError.message}`);

  const affiliateById = new Map(affiliateAccounts.map((affiliate) => [affiliate.id, affiliate]));
  const profileById = new Map((profiles || []).map((profile) => [profile.id, profile]));
  return payments.map((payment) => {
    const application = applicationById.get(payment.application_id);
    const affiliate = affiliateById.get(application?.referred_by_affiliate_id);
    const affiliateProfile = profileById.get(affiliate?.user_id);
    const applicantProfile = profileById.get(application?.user_id);
    return {
      ...payment,
      applicant_name: application?.full_name || applicantProfile?.full_name || 'Non pa jwenn',
      shop_name: application?.shop_name || applicantProfile?.shop_name || 'Boutik poko gen non',
      applicant_email: application?.email || applicantProfile?.email || null,
      applicant_phone: application?.whatsapp_number || null,
      application_status: application?.status || 'application_missing',
      referrer_name: affiliateProfile?.full_name || affiliateProfile?.email || null,
      referral_code: affiliate?.referral_code || null,
      application_found: Boolean(application)
    };
  });
}

async function fetchAllRows(buildQuery) {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await buildQuery(offset, offset + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

function moneyToCents(value, field) {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) throw new TypeError(`Invalid financial amount: ${field}`);
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents)) throw new RangeError(`Financial amount is out of range: ${field}`);
  return cents;
}

function calculateLedgerAccountBalances(entries = [], events = []) {
  const latestStatusByEntryId = new Map();
  for (const event of events) {
    const current = latestStatusByEntryId.get(event.ledger_entry_id);
    const eventTime = Date.parse(event.created_at);
    const currentTime = current ? Date.parse(current.created_at) : -Infinity;
    if (!current || eventTime > currentTime || (eventTime === currentTime && event.id.localeCompare(current.id) > 0)) {
      latestStatusByEntryId.set(event.ledger_entry_id, event);
    }
  }

  const balances = new Map();
  for (const entry of entries) {
    if (!['supplier', 'affiliate'].includes(entry.account_type) || !entry.account_id) continue;
    const status = latestStatusByEntryId.get(entry.id)?.status || entry.status;
    const key = `${entry.account_type}:${entry.account_id}`;
    const balance = balances.get(key) || { pendingCents: 0, availableCents: 0, paidOutCents: 0 };
    const amount = moneyToCents(entry.amount, 'ledger_entry');
    if (status === 'pending') balance.pendingCents += amount;
    if (status === 'available' || (entry.entry_type === 'payout' && status === 'paid')) {
      balance.availableCents += amount;
    }
    if (entry.entry_type === 'payout' && status === 'paid') balance.paidOutCents -= amount;
    balances.set(key, balance);
  }

  return new Map([...balances].map(([key, balance]) => [key, {
    pending_balance: balance.pendingCents / 100,
    available_balance: balance.availableCents / 100,
    total_paid_out: balance.paidOutCents / 100
  }]));
}

function calculateAccountBalance(balance, openPayouts = []) {
  const pending = moneyToCents(balance?.pending_balance, 'pending_balance');
  const available = moneyToCents(balance?.available_balance, 'available_balance');
  const paidOut = moneyToCents(balance?.total_paid_out, 'total_paid_out');
  const requested = openPayouts
    .filter((payout) => payout.status === 'requested')
    .reduce((sum, payout) => sum + moneyToCents(payout.amount, 'requested_payout'), 0);
  const approved = openPayouts
    .filter((payout) => payout.status === 'approved')
    .reduce((sum, payout) => sum + moneyToCents(payout.amount, 'approved_payout'), 0);
  const open = requested + approved;
  const owed = pending + available + open;

  return {
    pending_balance: pending / 100,
    available_balance: available / 100,
    requested_payouts: requested / 100,
    approved_payouts: approved / 100,
    open_payouts: open / 100,
    total_owed: owed / 100,
    total_paid_out: paidOut / 100,
    total_earned: (owed + paidOut) / 100
  };
}

function sumPlatformCommission(entries = []) {
  const entryTypesById = new Map(entries.map((entry) => [entry.id, entry.entry_type]));
  const cents = entries.reduce((sum, entry) => {
    if (entry.entry_type === 'commission') return sum + moneyToCents(entry.amount, 'platform_commission');
    if (entry.entry_type === 'refund'
      && (entry.reverses_entry_type || entryTypesById.get(entry.reversal_of)) === 'commission') {
      return sum + moneyToCents(entry.amount, 'platform_commission_refund');
    }
    return sum;
  }, 0);
  return cents / 100;
}

function sumPlatformRevenueByNote(entries = [], revenueMarker) {
  const marker = String(revenueMarker || '').toLocaleLowerCase();
  if (!marker) return 0;
  const revenueEntryIds = new Set(entries
    .filter((entry) => entry.account_type === 'platform' && entry.entry_type === 'adjustment'
      && String(entry.note || '').toLocaleLowerCase().includes(marker))
    .map((entry) => entry.id));
  const cents = entries.reduce((sum, entry) => {
    if (entry.account_type !== 'platform') return sum;
    if (entry.entry_type === 'adjustment' && revenueEntryIds.has(entry.id)) {
      return sum + moneyToCents(entry.amount, marker);
    }
    if (entry.entry_type === 'refund' && revenueEntryIds.has(entry.reversal_of)) {
      return sum + moneyToCents(entry.amount, `${marker}_refund`);
    }
    return sum;
  }, 0);
  return cents / 100;
}

function calculateVendorRegistrationRetained(payments = [], approvedApplicationIds = new Set(), affiliateEntries = []) {
  const registrationGross = payments.reduce((sum, payment) => {
    if (payment.status !== 'paid' || !approvedApplicationIds.has(payment.application_id)) return sum;
    return sum + moneyToCents(payment.expected_amount, 'vendor_registration_payment');
  }, 0);
  const affiliateEntryTypesById = new Map(affiliateEntries.map((entry) => [entry.id, entry.entry_type]));
  const affiliateReferralCents = affiliateEntries.reduce((sum, entry) => {
    if (entry.account_type && entry.account_type !== 'affiliate') return sum;
    if (entry.entry_type === 'vendor_referral_commission') {
      return sum + moneyToCents(entry.amount, 'vendor_referral_commission');
    }
    if (entry.entry_type === 'refund'
      && (entry.reverses_entry_type || affiliateEntryTypesById.get(entry.reversal_of)) === 'vendor_referral_commission') {
      return sum + moneyToCents(entry.amount, 'vendor_referral_refund');
    }
    return sum;
  }, 0);
  return (registrationGross - affiliateReferralCents) / 100;
}

async function getAffiliateAccount(database, userId) {
  const { data: profile, error: profileError } = await database.from('profiles')
    .select('role').eq('id', userId).maybeSingle();
  if (profileError) throw new Error(`Unable to verify affiliate profile: ${profileError.message}`);
  if (!profile) {
    return { statusCode: 404, error: 'No profile was found for the signed-in account.' };
  }
  if (profile.role !== 'affiliate') {
    return { statusCode: 403, error: 'The signed-in profile is not an affiliate account.' };
  }

  const { data: affiliate, error: affiliateError } = await database.from('affiliates')
    .select('id,referral_code').eq('user_id', userId).maybeSingle();
  if (affiliateError) throw new Error(`Unable to load affiliate referral record: ${affiliateError.message}`);
  if (!affiliate) {
    return {
      statusCode: 409,
      error: 'Your affiliate referral record is missing. Run the affiliate dashboard provisioning migration in Supabase.'
    };
  }
  return { affiliate };
}

async function sendOrderStatusEmail(database, orderId, status) {
  const { data: order, error } = await database
    .from('orders')
    .select('id,order_group_id,seller_id,customer_email,product_title')
    .eq('id', orderId)
    .maybeSingle();
  if (error) throw error;
  if (!order) return;
  const vendorEmails = await getProfileEmails(database, [order.seller_id]);
  await sendTransactionalEvent({
    supabase: database,
    eventType: `order_${status}`,
    customerEmails: [order.customer_email],
    vendorEmails,
    subject: `Estati kòmand ${order.order_group_id || order.id}: ${status}`,
    html: `<p>Kòmand <strong>${String(order.order_group_id || order.id).replace(/[&<>"']/g, '')}</strong> — <strong>${String(status).replace(/[&<>"']/g, '')}</strong>.</p><p>Pwodwi: ${String(order.product_title || 'Pwodwi').replace(/[&<>"']/g, '')}</p>`,
  });
}

async function sendProofReviewEmail(database, proofId, decision) {
  const { data: proof, error: proofError } = await database
    .from('order_delivery_proofs')
    .select('order_id,supplier_id')
    .eq('id', proofId)
    .maybeSingle();
  if (proofError) throw proofError;
  if (!proof) return;
  await sendOrderStatusEmail(database, proof.order_id, decision === 'approve' ? 'delivery_approved' : 'delivery_rejected');
}

exports.normalizeWhatsAppNumber = normalizeWhatsAppNumber;
exports.getHeaderValue = getHeaderValue;
exports.readProof = readProof;
exports.getAffiliateAccount = getAffiliateAccount;
exports.calculateLedgerAccountBalances = calculateLedgerAccountBalances;
exports.calculateAccountBalance = calculateAccountBalance;
exports.sumPlatformCommission = sumPlatformCommission;
exports.sumPlatformRevenueByNote = sumPlatformRevenueByNote;
exports.calculateVendorRegistrationRetained = calculateVendorRegistrationRetained;