const { createClient } = require("@supabase/supabase-js");
const {
  metaConfiguration,
  missingConfiguration,
  normalizeE164,
  sendWhatsAppTemplate,
} = require("./_whatsapp");

const CATEGORY_LABELS = {
  order_new: "Nouvo kòmand",
  order_status: "Mizajou kòmand",
  vendor_registration: "Nouvo aplikasyon vandè",
  account_registration: "Nouvo kont",
  product_review: "Pwodwi pou revize",
  payment: "Alèt peman",
  vendor_account: "Mizajou kont vandè",
  vendor_product: "Mizajou pwodwi vandè",
  affiliate_account: "Kont afilye",
  affiliate_commission: "Komisyon afilye",
  affiliate_payout: "Peman afilye",
};

exports.handler = async () => {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  }
  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const staleBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { error: recoveryError } = await supabase.from("whatsapp_notification_logs")
    .update({
      status: "failed",
      error_message: "The previous single delivery attempt was interrupted; automatic retry is disabled.",
      updated_at: new Date().toISOString(),
    })
    .eq("status", "sending")
    .lt("updated_at", staleBefore);
  if (recoveryError) throw recoveryError;

  const { data: settings, error: settingsError } = await supabase
    .from("whatsapp_notification_settings")
    .select("enabled,admin_phone_e164,categories,unit_cost,cost_currency")
    .eq("id", true)
    .maybeSingle();
  if (settingsError) throw settingsError;
  if (!settings) return { processed: 0, sent: 0, failed: 0, skipped: 0 };

  const { data: logs, error: claimError } = await supabase.rpc("claim_whatsapp_notification_batch", {
    p_limit: 100,
  });
  if (claimError) throw claimError;

  const counters = { processed: (logs || []).length, sent: 0, failed: 0, skipped: 0 };
  const missing = missingConfiguration(metaConfiguration(), "utility");

  for (const log of logs || []) {
    if (settings.enabled !== true) {
      await markSkipped(supabase, log.id, "WhatsApp notifications are disabled by the administrator.");
      counters.skipped++;
      continue;
    }
    if (missing.length) {
      await markFailed(supabase, log.id, `WhatsApp configuration is incomplete: ${missing.join(", ")}.`);
      counters.failed++;
      continue;
    }

    const { data: notification, error: notificationError } = await supabase
      .from("notifications")
      .select("id,user_id,seller_id,recipient_role,type,title,message,action_url,order_id,product_id,metadata,created_at")
      .eq("id", log.notification_id)
      .maybeSingle();
    if (notificationError || !notification) {
      await markFailed(supabase, log.id, "Notification record could not be loaded.");
      counters.failed++;
      continue;
    }

    const recipient = await resolveRecipient(supabase, settings, log, notification);
    if (recipient.skipReason) {
      await markSkipped(supabase, log.id, recipient.skipReason);
      counters.skipped++;
      continue;
    }

    try {
      const details = await getNotificationDetails(supabase, log, notification);
      const result = await sendWhatsAppTemplate({
        to: recipient.phone,
        templateName: process.env.WHATSAPP_UTILITY_TEMPLATE_NAME,
        language: process.env.WHATSAPP_UTILITY_TEMPLATE_LANGUAGE,
        parameters: buildTemplateParameters(log, notification, recipient, details),
      });
      const { error: updateError } = await supabase.from("whatsapp_notification_logs")
        .update({
          status: "sent",
          provider_message_id: result.messageId,
          sent_at: new Date().toISOString(),
          cost_estimate: Number(settings.unit_cost || 0),
          cost_currency: settings.cost_currency || "USD",
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", log.id);
      if (updateError) throw updateError;
      counters.sent++;
    } catch (error) {
      await markFailed(supabase, log.id, error.message || "Meta WhatsApp delivery failed.");
      counters.failed++;
    }
  }

  console.info("WhatsApp delivery run:", counters);
  return counters;
};

async function resolveRecipient(supabase, globalSettings, log, notification) {
  const recipientRole = notification.recipient_role;
  if (recipientRole !== log.recipient_role || !["admin", "vendor", "affiliate"].includes(recipientRole)) {
    return { skipReason: "WhatsApp recipients must be administrators or vendors only." };
  }
  if (globalSettings.categories?.[log.category] !== true) {
    return { skipReason: "This notification category is disabled globally." };
  }

  if (recipientRole === "admin") {
    if (log.recipient_user_id !== null) return { skipReason: "Invalid administrator notification target." };
    const phone = normalizeE164(globalSettings.admin_phone_e164 || "");
    return phone ? { phone, displayName: "Administratè Boutique Piyay" } : {
      skipReason: "Administrator WhatsApp number is not configured.",
    };
  }

  if (recipientRole === "affiliate") {
    const userId = log.recipient_user_id;
    if (!userId || notification.user_id !== userId) {
      return { skipReason: "Affiliate notification recipient does not match its account." };
    }
    const [{ data: profile, error: profileError }, { data: preferences, error: preferencesError }] = await Promise.all([
      supabase.from("profiles").select("id,role,full_name").eq("id", userId).maybeSingle(),
      supabase.from("whatsapp_vendor_notification_settings").select("phone_e164,verified_at,enabled,categories")
        .eq("user_id", userId).maybeSingle(),
    ]);
    if (profileError || preferencesError) {
      return { skipReason: "Affiliate WhatsApp settings could not be verified." };
    }
    if (profile?.role !== "affiliate") {
      return { skipReason: "Recipient is not an active affiliate." };
    }
    if (!preferences?.enabled || !preferences.verified_at) {
      return { skipReason: "Affiliate WhatsApp notifications are disabled or the number is unverified." };
    }
    if (preferences.categories?.[log.category] !== true) {
      return { skipReason: "Affiliate disabled this notification category." };
    }
    const phone = normalizeE164(preferences.phone_e164 || "");
    return phone ? {
      phone,
      displayName: profile.full_name || "Afilye",
      profile,
    } : { skipReason: "Affiliate WhatsApp number is invalid." };
  }

  const userId = log.recipient_user_id;
  if (!userId || notification.user_id !== userId || notification.seller_id !== userId) {
    return { skipReason: "Vendor notification recipient does not match its store owner." };
  }
  const [{ data: profile, error: profileError }, { data: preferences, error: preferencesError }] = await Promise.all([
    supabase.from("profiles").select("id,role,is_active_seller,full_name,shop_name").eq("id", userId).maybeSingle(),
    supabase.from("whatsapp_vendor_notification_settings").select("phone_e164,verified_at,enabled,categories")
      .eq("user_id", userId).maybeSingle(),
  ]);
  if (profileError || preferencesError) {
    return { skipReason: "Vendor WhatsApp settings could not be verified." };
  }
  if (!["seller", "admin"].includes(profile?.role) || profile.is_active_seller !== true) {
    return { skipReason: "Recipient is not an active vendor." };
  }
  if (!preferences?.enabled || !preferences.verified_at) {
    return { skipReason: "Vendor WhatsApp notifications are disabled or the number is unverified." };
  }
  if (preferences.categories?.[log.category] !== true) {
    return { skipReason: "Vendor disabled this notification category." };
  }
  const phone = normalizeE164(preferences.phone_e164 || "");
  return phone ? {
    phone,
    displayName: profile.shop_name || profile.full_name || "Machann",
    profile,
  } : { skipReason: "Vendor WhatsApp number is invalid." };
}

async function getNotificationDetails(supabase, log, notification) {
  const metadata = notification.metadata && typeof notification.metadata === "object"
    ? notification.metadata
    : {};
  let order = null;
  let orders = [];
  if (notification.order_id) {
    const columns = "id,order_group_id,seller_id,product_title,customer_name,amount,currency,quantity,payment_status,status,order_status,created_at";
    if (log.recipient_role === "admin"
      && ["order_new", "payment"].includes(log.category)
      && metadata.order_group_id) {
      const { data, error } = await supabase.from("orders")
        .select(columns)
        .eq("order_group_id", metadata.order_group_id)
        .order("created_at", { ascending: true })
        .limit(50);
      if (error) throw error;
      orders = data || [];
      order = orders[0] || null;
    } else {
      let query = supabase.from("orders").select(columns).eq("id", notification.order_id);
      if (log.recipient_role === "vendor") query = query.eq("seller_id", log.recipient_user_id);
      const { data, error } = await query.maybeSingle();
      if (error) throw error;
      order = data;
      orders = order ? [order] : [];
    }
    if (log.recipient_role === "vendor" && !order) {
      throw new Error("Vendor order scope did not match the notification recipient.");
    }
  }

  let sellersById = new Map();
  const sellerIds = [...new Set(orders.map((entry) => entry.seller_id).filter(Boolean))];
  if (log.recipient_role === "admin" && sellerIds.length) {
    const { data, error } = await supabase.from("profiles")
      .select("id,shop_name,full_name")
      .in("id", sellerIds);
    if (error) throw error;
    sellersById = new Map((data || []).map((entry) => [entry.id, entry]));
  }

  return { metadata, order, orders, sellersById };
}

function buildTemplateParameters(log, notification, recipient, details) {
  const { metadata, order, orders, sellersById } = details;
  const category = CATEGORY_LABELS[log.category] || "Avi enpòtan";
  const eventTitle = String(notification.title || category).slice(0, 180);
  const summary = [notification.message || ""];
  if (log.recipient_role === "admin" && orders.length > 1) {
    const orderSummary = orders.map((entry) => {
      const vendor = sellersById.get(entry.seller_id);
      const vendorName = vendor?.shop_name || vendor?.full_name || "Machann";
      return `${entry.product_title || "Pwodwi"} (${entry.quantity || 1}) — ${vendorName}`;
    });
    summary.push(`Boutik: ${orderSummary.join("; ")}`);
  } else if (order?.product_title) {
    summary.push(`Pwodwi: ${order.product_title}`);
  }
  if (log.recipient_role === "admin") {
    if (order?.customer_name) summary.push(`Kliyan: ${order.customer_name}`);
    const seller = sellersById.get(order?.seller_id);
    const vendorName = seller?.shop_name || seller?.full_name;
    if (vendorName) summary.push(`Machann: ${vendorName}`);
  } else if (order?.quantity) {
    summary.push(`Kantite: ${order.quantity}`);
  }

  const reference = order?.order_group_id
    || metadata.order_group_id
    || order?.id
    || notification.product_id
    || notification.id;
  const groupAmount = log.recipient_role === "admin" && orders.length > 1
    ? orders.reduce((total, entry) => total + Number(entry.amount || 0), 0)
    : null;
  const amount = groupAmount ?? order?.amount ?? metadata.amount ?? "";
  const currency = order?.currency || metadata.currency || "HTG";
  const paymentStatus = order?.payment_status || metadata.payment_status || metadata.status || "";
  const financialDetails = [
    amount !== "" ? `Montan: ${amount} ${currency}` : "",
    paymentStatus ? `Peman/estati: ${paymentStatus}` : "",
  ].filter(Boolean).join(" · ") || "Pa gen detay peman.";
  const timestamp = notification.created_at
    ? new Date(notification.created_at).toLocaleString("fr-HT")
    : new Date().toLocaleString("fr-HT");
  const link = safeDashboardUrl(notification.action_url);

  return [
    category,
    recipient.displayName,
    `${eventTitle} — ${summary.filter(Boolean).join(" · ")} — ${timestamp}`.slice(0, 900),
    String(reference).slice(0, 120),
    `${financialDetails}${order?.quantity ? ` · Kantite: ${order.quantity}` : ""}`.slice(0, 500),
    link,
  ];
}

function safeDashboardUrl(path) {
  const configuredOrigin = process.env.SITE_ORIGIN || process.env.URL || "https://boutiquepiyay.com";
  const siteOrigin = new URL(configuredOrigin.split(",")[0].trim()).origin;
  try {
    const result = new URL(path || "/admin-stats.html", siteOrigin);
    return result.origin === siteOrigin ? result.href : `${siteOrigin}/admin-stats.html`;
  } catch {
    return `${siteOrigin}/admin-stats.html`;
  }
}

async function markSkipped(supabase, id, message) {
  const { error } = await supabase.from("whatsapp_notification_logs")
    .update({ status: "skipped", error_message: message, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) console.error("Could not mark WhatsApp notification skipped:", error.message);
}

async function markFailed(supabase, id, message) {
  const { error } = await supabase.from("whatsapp_notification_logs")
    .update({
      status: "failed",
      error_message: String(message).slice(0, 500),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) console.error("Could not record WhatsApp notification failure:", error.message);
}

exports.resolveRecipient = resolveRecipient;
exports.buildTemplateParameters = buildTemplateParameters;
exports.safeDashboardUrl = safeDashboardUrl;
