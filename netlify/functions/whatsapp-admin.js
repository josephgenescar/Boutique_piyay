const crypto = require("node:crypto");
const {
  authenticateUser,
  checkMetaConnection,
  createSupabaseClient,
  getBearerToken,
  jsonResponse,
  metaConfiguration,
  missingConfiguration,
  normalizeE164,
  sendWhatsAppTemplate,
} = require("./_whatsapp");

const CATEGORY_KEYS = [
  "order_new",
  "order_status",
  "vendor_registration",
  "account_registration",
  "product_review",
  "payment",
  "vendor_account",
  "vendor_product",
  "affiliate_account",
  "affiliate_commission",
  "affiliate_payout",
];

const RECIPIENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

exports.handler = async (event) => {
  if (!["GET", "POST"].includes(event.httpMethod)) {
    return jsonResponse(405, { error: "Method not allowed." });
  }

  try {
    const supabase = createSupabaseClient();
    const { user, profile } = await authenticateUser(supabase, getBearerToken(event.headers));
    if (!user) return jsonResponse(401, { error: "Admin login is required." });
    if (profile?.role !== "admin") return jsonResponse(403, { error: "Admin access is required." });

    if (event.httpMethod === "GET") return await getSettings(supabase);

    const body = JSON.parse(event.body || "{}");
    if (body.action === "save") return await saveSettings(supabase, user.id, body);
    if (body.action === "test") return await sendTestMessage(supabase, body);
    if (body.action === "send_manual_notice") return await sendManualNotice(supabase, user.id, body);
    if (body.action === "resend_existing_notification") return await resendExistingNotification(supabase, body);
    return jsonResponse(400, { error: "Unsupported WhatsApp admin action." });
  } catch (error) {
    console.error("WhatsApp admin operation failed:", error.message || error);
    return jsonResponse(500, { error: error.message || "WhatsApp settings request failed." });
  }
};

async function getSettings(supabase) {
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const [settingsResult, logsResult, monthStatsResult, connection] = await Promise.all([
    supabase.from("whatsapp_notification_settings").select("*").eq("id", true).maybeSingle(),
    supabase.from("whatsapp_notification_logs")
      .select("id,category,recipient_role,status,error_message,cost_estimate,cost_currency,created_at,sent_at")
      .order("created_at", { ascending: false })
      .limit(50),
    supabase.rpc("get_whatsapp_monthly_stats", { p_month_start: monthStart.toISOString() }),
    checkMetaConnection().catch((error) => ({
      configured: true,
      connected: false,
      error: error.message || "Meta connection check failed.",
    })),
  ]);
  if (settingsResult.error) throw settingsResult.error;
  if (logsResult.error) throw logsResult.error;
  if (monthStatsResult.error) throw monthStatsResult.error;

  const settings = settingsResult.data || {};
  const logs = logsResult.data || [];
  const monthRows = monthStatsResult.data || [];
  const directory = await getAdminRecipientDirectory(supabase, settings);
  const costByCurrency = {};
  let sentCount = 0;
  let failedCount = 0;
  let pendingCount = 0;
  let skippedCount = 0;
  for (const row of monthRows) {
    const count = Number(row.message_count || 0);
    if (["sent", "delivered", "read"].includes(row.status)) {
      sentCount += count;
      const currency = row.cost_currency || settings.cost_currency || "USD";
      costByCurrency[currency] = (costByCurrency[currency] || 0) + Number(row.cost_total || 0);
    } else if (row.status === "failed") {
      failedCount += count;
    } else if (["pending", "sending"].includes(row.status)) {
      pendingCount += count;
    } else if (row.status === "skipped") {
      skippedCount += count;
    }
  }
  const stats = {
    sent: sentCount,
    failed: failedCount,
    pending: pendingCount,
    skipped: skippedCount,
    costByCurrency,
    monthStart: monthStart.toISOString(),
  };

  return jsonResponse(200, {
    settings: {
      enabled: settings.enabled === true,
      adminPhone: settings.admin_phone_e164 || "",
      categories: settings.categories || {},
      unitCost: Number(settings.unit_cost || 0),
      costCurrency: settings.cost_currency || "USD",
    },
    connection,
    recipients: directory.recipients,
    recentNotifications: directory.recentNotifications,
    stats,
    logs,
  });
}

async function getAdminRecipientDirectory(supabase, globalSettings) {
  const { data: profiles, error: profilesError } = await supabase.from("profiles")
    .select("id,role,full_name,shop_name,is_active_seller,whatsapp_number")
    .in("role", ["seller", "affiliate"])
    .order("full_name", { ascending: true })
    .limit(1000);
  if (profilesError) throw profilesError;
  const profileRows = profiles || [];
  const userIds = profileRows.map((profile) => profile.id).filter(Boolean);
  if (!userIds.length) return { recipients: [], recentNotifications: [] };

  const { data: preferenceRows, error: preferencesError } = await supabase
    .from("whatsapp_vendor_notification_settings")
    .select("user_id,phone_e164,verified_at,enabled,consented_at,categories")
    .in("user_id", userIds);
  if (preferencesError) throw preferencesError;
  const preferencesByUser = new Map((preferenceRows || []).map((row) => [row.user_id, row]));

  const recipients = profileRows.map((profile) => {
    const preferences = preferencesByUser.get(profile.id) || {};
    const rawPhone = preferences.phone_e164 || profile.whatsapp_number || "";
    const phone = normalizeE164(rawPhone);
    const active = profile.role === "affiliate" || profile.is_active_seller === true;
    const manualCategory = manualCategoryForRole(profile.role);
    const canReceiveManualNotice = Boolean(
      active
      && phone
      && preferences.enabled === true
      && preferences.verified_at
      && preferences.consented_at
      && preferences.categories?.[manualCategory] === true
      && globalSettings.enabled === true
      && globalSettings.categories?.[manualCategory] === true
    );
    return {
      id: profile.id,
      role: profile.role,
      name: profile.shop_name || profile.full_name || (profile.role === "affiliate" ? "Afilye" : "Machann"),
      phone: String(rawPhone),
      active,
      verified: Boolean(preferences.verified_at),
      enabled: preferences.enabled === true,
      consented: Boolean(preferences.consented_at),
      canReceiveManualNotice,
    };
  }).filter((recipient) => recipient.phone);
  const eligibleIds = recipients.filter((recipient) => recipient.active
    && recipient.verified && recipient.enabled && recipient.consented).map((recipient) => recipient.id);
  if (!eligibleIds.length) return { recipients, recentNotifications: [] };

  const { data: notifications, error: notificationsError } = await supabase.from("notifications")
    .select("id,user_id,seller_id,recipient_role,type,title,message,action_url,order_id,product_id,metadata,created_at")
    .in("user_id", eligibleIds)
    .in("recipient_role", ["vendor", "affiliate"])
    .order("created_at", { ascending: false })
    .limit(250);
  if (notificationsError) throw notificationsError;

  const recipientById = new Map(recipients.map((recipient) => [recipient.id, recipient]));
  const preferencesById = new Map((preferenceRows || []).map((row) => [row.user_id, row]));
  const recentNotifications = (notifications || []).map((notification) => {
    const recipient = recipientById.get(notification.user_id);
    const preferences = preferencesById.get(notification.user_id);
    const category = categoryForExistingNotification(
      notification.recipient_role,
      notification.type,
      notification.metadata || {},
    );
    return {
      id: notification.id,
      userId: notification.user_id,
      recipientRole: notification.recipient_role,
      recipientName: recipient?.name || "Destinatè",
      title: notification.title,
      message: notification.message || "",
      createdAt: notification.created_at,
      canResend: Boolean(
        recipient?.active
        && recipient?.verified
        && recipient?.enabled
        && recipient?.consented
        && category
        && preferences?.categories?.[category] === true
        && globalSettings.enabled === true
        && globalSettings.categories?.[category] === true
      ),
    };
  });
  return { recipients, recentNotifications };
}

async function saveSettings(supabase, adminUserId, body) {
  if (typeof body.enabled !== "boolean") {
    return jsonResponse(400, { error: "Global enable state must be true or false." });
  }
  const adminPhone = body.adminPhone ? normalizeE164(body.adminPhone) : "";
  if (body.adminPhone && !adminPhone) {
    return jsonResponse(400, { error: "Use a valid international administrator number, such as +509XXXXXXXX." });
  }
  if (body.enabled && !adminPhone) {
    return jsonResponse(400, { error: "Set the administrator WhatsApp number before enabling notifications." });
  }
  if (body.enabled) {
    const missing = missingConfiguration(metaConfiguration(), "utility");
    if (missing.length) {
      return jsonResponse(503, { error: `Configure these server secrets before enabling WhatsApp: ${missing.join(", ")}.` });
    }
  }
  const categories = normalizeCategories(body.categories);
  if (!categories) return jsonResponse(400, { error: "Notification categories must contain boolean values." });

  const unitCost = Number(body.unitCost);
  const costCurrency = String(body.costCurrency || "").toUpperCase();
  if (!Number.isFinite(unitCost) || unitCost < 0 || unitCost > 1000
    || !/^[A-Z]{3}$/.test(costCurrency)) {
    return jsonResponse(400, { error: "Enter a valid non-negative unit cost and three-letter currency." });
  }

  const { error } = await supabase.from("whatsapp_notification_settings").upsert({
    id: true,
    enabled: body.enabled,
    admin_phone_e164: adminPhone || null,
    categories,
    unit_cost: unitCost,
    cost_currency: costCurrency,
    updated_by: adminUserId,
    updated_at: new Date().toISOString(),
  }, { onConflict: "id" });
  if (error) throw error;
  return jsonResponse(200, { saved: true });
}

async function sendTestMessage(supabase) {
  const { data: settings, error: settingsError } = await supabase
    .from("whatsapp_notification_settings")
    .select("admin_phone_e164,unit_cost,cost_currency")
    .eq("id", true)
    .maybeSingle();
  if (settingsError) throw settingsError;
  if (!settings?.admin_phone_e164) {
    return jsonResponse(400, { error: "Save an administrator WhatsApp number first." });
  }

  const id = crypto.randomUUID();
  const { data: log, error: logError } = await supabase.from("whatsapp_notification_logs")
    .insert({
      event_key: `admin-test:${id}`,
      recipient_role: "admin",
      category: "test",
      status: "sending",
      attempts: 1,
    })
    .select("id")
    .single();
  if (logError) throw logError;

  try {
    const result = await sendWhatsAppTemplate({
      to: settings.admin_phone_e164,
      templateName: process.env.WHATSAPP_UTILITY_TEMPLATE_NAME,
      language: process.env.WHATSAPP_UTILITY_TEMPLATE_LANGUAGE,
      parameters: [
        "Tès koneksyon",
        "Administratè Boutique Piyay",
        "Tès sa a konfime Meta WhatsApp Cloud API a kapab livre mesaj bay nimewo admin lan.",
        id.slice(0, 8),
        "Pa gen peman oswa kòmand ki asosye ak tès sa a.",
        process.env.SITE_ORIGIN || process.env.URL || "https://boutiquepiyay.com",
      ],
    });
    const { error: updateError } = await supabase.from("whatsapp_notification_logs")
      .update({
        status: "sent",
        provider_message_id: result.messageId,
        sent_at: new Date().toISOString(),
        cost_estimate: Number(settings.unit_cost || 0),
        cost_currency: settings.cost_currency || "USD",
        updated_at: new Date().toISOString(),
      })
      .eq("id", log.id);
    if (updateError) console.error("Could not mark WhatsApp test message as sent:", updateError.message);
    return jsonResponse(200, { sent: true, messageId: result.messageId });
  } catch (error) {
    await supabase.from("whatsapp_notification_logs").update({
      status: "failed",
      error_message: String(error.message || "Meta WhatsApp test failed.").slice(0, 500),
      updated_at: new Date().toISOString(),
    }).eq("id", log.id);
    return jsonResponse(502, { error: error.message || "Meta WhatsApp test failed." });
  }
}

async function sendManualNotice(supabase, adminUserId, body) {
  const title = normalizeNoticeText(body.title, 120);
  const message = normalizeNoticeText(body.message, 650);
  const recipientIds = Array.isArray(body.recipientIds)
    ? [...new Set(body.recipientIds.map((id) => String(id)))]
    : [];
  if (!title || !message) {
    return jsonResponse(400, { error: "Antre tit ak mesaj notifikasyon an." });
  }
  if (!recipientIds.length || recipientIds.length > 50
    || recipientIds.some((id) => !RECIPIENT_ID_PATTERN.test(id))) {
    return jsonResponse(400, { error: "Chwazi ant 1 ak 50 destinatè ki valab." });
  }

  const { data: globalSettings, error: globalError } = await supabase
    .from("whatsapp_notification_settings")
    .select("enabled,categories")
    .eq("id", true)
    .maybeSingle();
  if (globalError) throw globalError;
  const missing = missingConfiguration(metaConfiguration(), "utility");
  if (missing.length) {
    return jsonResponse(503, { error: `WhatsApp pa pare: ${missing.join(", ")}.` });
  }
  if (globalSettings?.enabled !== true) {
    return jsonResponse(409, { error: "Aktive notifikasyon WhatsApp yo nan paramèt admin yo anvan." });
  }

  const recipients = await getRecipientRecords(supabase, recipientIds);
  const recipientsById = new Map(recipients.map((recipient) => [recipient.id, recipient]));
  const unavailable = recipientIds.filter((id) => {
    const recipient = recipientsById.get(id);
    if (!recipient || !isEligibleRecipient(recipient)) return true;
    const category = manualCategoryForRole(recipient.role);
    return !category
      || globalSettings.categories?.[category] !== true
      || recipient.categories?.[category] !== true;
  });
  if (unavailable.length) {
    return jsonResponse(409, {
      error: "Gen moun ki chwazi yo ki pa aktif, ki poko dakò/verifye WhatsApp, oswa ki pa aktive kategori mesaj kont lan. Pa gen mesaj ki kreye.",
      unavailableRecipientIds: unavailable,
    });
  }

  let created = 0;
  let queued = 0;
  const results = [];
  for (const id of recipientIds) {
    const recipient = recipientsById.get(id);
    const category = manualCategoryForRole(recipient.role);
    const eventKey = `admin-manual:${crypto.randomUUID()}:${recipient.id}`;
    const { data: notificationId, error: notificationError } = await supabase.rpc(
      "create_boutique_notification",
      {
        p_user_id: recipient.id,
        p_seller_id: recipient.role === "seller" ? recipient.id : null,
        p_recipient_role: recipient.role === "seller" ? "vendor" : "affiliate",
        p_type: recipient.role === "seller" ? "vendor_account_update" : "affiliate_account_update",
        p_title: title,
        p_message: message,
        p_action_url: recipient.role === "seller" ? "/dashboard.html" : "/affiliate-dashboard.html",
        p_order_id: null,
        p_product_id: null,
        p_metadata: { source: "admin_whatsapp_notice", category, created_by: adminUserId },
        p_event_key: eventKey,
      },
    );
    if (notificationError) {
      return jsonResponse(500, {
        error: `Notifikasyon an pa t kreye nèt. ${created} deja kreye; erè: ${notificationError.message}`,
        created,
        queued,
      });
    }
    if (!notificationId) {
      return jsonResponse(409, { error: "Baz done a pa t retounen ID notifikasyon an.", created, queued });
    }
    created++;
    const { data: delivery, error: deliveryError } = await supabase.from("whatsapp_notification_logs")
      .select("id,status")
      .eq("notification_id", notificationId)
      .eq("recipient_user_id", recipient.id)
      .maybeSingle();
    if (deliveryError) throw deliveryError;
    if (delivery?.status === "pending") queued++;
    results.push({
      recipientId: recipient.id,
      recipientName: recipient.name,
      notificationId,
      whatsappQueued: delivery?.status === "pending",
      deliveryStatus: delivery?.status || null,
    });
  }
  return jsonResponse(200, {
    created,
    queued,
    results,
    message: "Notifikasyon yo parèt nan kont destinatè yo. Mesaj WhatsApp ki nan ke a ap voye otomatikman pa sèvis livrezon an.",
  });
}

async function resendExistingNotification(supabase, body) {
  const notificationId = String(body.notificationId || "");
  if (!RECIPIENT_ID_PATTERN.test(notificationId)) {
    return jsonResponse(400, { error: "Chwazi yon notifikasyon ki valab." });
  }
  const { data: notification, error: notificationError } = await supabase.from("notifications")
    .select("id,user_id,seller_id,recipient_role,type,title,message,metadata")
    .eq("id", notificationId)
    .maybeSingle();
  if (notificationError) throw notificationError;
  if (!notification || !["vendor", "affiliate"].includes(notification.recipient_role)
    || !notification.user_id
    || (notification.recipient_role === "vendor" && notification.seller_id !== notification.user_id)) {
    return jsonResponse(404, { error: "Notifikasyon sa a pa yon notifikasyon vandè/afilye ki valab." });
  }

  const category = categoryForExistingNotification(
    notification.recipient_role,
    notification.type,
    notification.metadata || {},
  );
  if (!category) {
    return jsonResponse(400, { error: "Kalite notifikasyon sa a pa ka voye sou WhatsApp." });
  }
  const missing = missingConfiguration(metaConfiguration(), "utility");
  if (missing.length) {
    return jsonResponse(503, { error: `WhatsApp pa pare: ${missing.join(", ")}.` });
  }
  const { data: globalSettings, error: globalError } = await supabase
    .from("whatsapp_notification_settings")
    .select("enabled,categories")
    .eq("id", true)
    .maybeSingle();
  if (globalError) throw globalError;
  if (globalSettings?.enabled !== true
    || globalSettings.categories?.[category] !== true) {
    return jsonResponse(409, { error: "WhatsApp oswa kategori notifikasyon sa a dezaktive nan paramèt admin yo." });
  }
  const [recipient] = await getRecipientRecords(supabase, [notification.user_id]);
  if (!recipient || !isEligibleRecipient(recipient)
    || recipient.role !== (notification.recipient_role === "vendor" ? "seller" : "affiliate")
    || recipient.categories?.[category] !== true) {
    return jsonResponse(409, { error: "Destinatè a pa gen konsantman aktif ak nimewo WhatsApp verifye pou kategori sa a." });
  }

  const { error: insertError } = await supabase.from("whatsapp_notification_logs").insert({
    notification_id: notification.id,
    event_key: `admin-resend:${notification.id}:${crypto.randomUUID()}`,
    recipient_role: notification.recipient_role,
    recipient_user_id: notification.user_id,
    category,
    status: "pending",
    attempts: 0,
  });
  if (insertError) throw insertError;
  return jsonResponse(202, {
    queued: true,
    recipientName: recipient.name,
    title: notification.title,
    message: "Menm notifikasyon an mete nan ke WhatsApp la pou menm moun ki te resevwa l nan kont li.",
  });
}

async function getRecipientRecords(supabase, userIds) {
  if (!userIds.length) return [];
  const [{ data: profiles, error: profilesError }, { data: preferences, error: preferencesError }] = await Promise.all([
    supabase.from("profiles")
      .select("id,role,full_name,shop_name,is_active_seller,whatsapp_number")
      .in("id", userIds),
    supabase.from("whatsapp_vendor_notification_settings")
      .select("user_id,phone_e164,verified_at,enabled,consented_at,categories")
      .in("user_id", userIds),
  ]);
  if (profilesError) throw profilesError;
  if (preferencesError) throw preferencesError;
  const preferenceById = new Map((preferences || []).map((row) => [row.user_id, row]));
  return (profiles || []).map((profile) => {
    const preference = preferenceById.get(profile.id) || {};
    return {
      ...profile,
      name: profile.shop_name || profile.full_name || (profile.role === "affiliate" ? "Afilye" : "Machann"),
      phone: normalizeE164(preference.phone_e164 || profile.whatsapp_number || ""),
      active: profile.role === "affiliate" || profile.is_active_seller === true,
      verifiedAt: preference.verified_at || null,
      enabled: preference.enabled === true,
      consentedAt: preference.consented_at || null,
      categories: preference.categories || {},
    };
  });
}

function isEligibleRecipient(recipient) {
  return ["seller", "affiliate"].includes(recipient.role)
    && recipient.active === true
    && Boolean(recipient.phone)
    && recipient.enabled === true
    && Boolean(recipient.verifiedAt)
    && Boolean(recipient.consentedAt);
}

function manualCategoryForRole(role) {
  if (role === "seller") return "vendor_account";
  if (role === "affiliate") return "affiliate_account";
  return null;
}

function categoryForExistingNotification(role, type, metadata = {}) {
  if (!["vendor", "affiliate"].includes(role)) return null;
  if (role === "vendor" && type === "new_order") return "order_new";
  if (type === "order_status" || type === "order_cancelled") {
    return ["paid", "refunded"].includes(String(metadata.status || "")) ? "payment" : "order_status";
  }
  if (["payment_issue", "payment_failed", "payment_confirmed", "withdrawal_request", "withdrawal_success"].includes(type)) {
    return "payment";
  }
  if (role === "vendor" && ["vendor_approved", "vendor_account_update"].includes(type)) return "vendor_account";
  if (role === "vendor" && ["product_submitted", "product_approved", "product_rejected"].includes(type)) {
    return "vendor_product";
  }
  if (role === "affiliate" && ["registration_confirmed", "affiliate_approved", "affiliate_account_update"].includes(type)) {
    return "affiliate_account";
  }
  if (role === "affiliate" && ["affiliate_commission", "affiliate_sale", "affiliate_vendor_referral"].includes(type)) {
    return "affiliate_commission";
  }
  if (role === "affiliate" && ["affiliate_payout_requested", "affiliate_payout_status", "payout_requested", "payout_status"].includes(type)) {
    return "affiliate_payout";
  }
  return null;
}

function normalizeNoticeText(value, maxLength) {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text || text.length > maxLength || /[<>]/.test(text)) return "";
  return text;
}

function normalizeCategories(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const categories = {};
  for (const key of CATEGORY_KEYS) {
    if (typeof value[key] !== "boolean") return null;
    categories[key] = value[key];
  }
  return categories;
}

exports.manualCategoryForRole = manualCategoryForRole;
exports.categoryForExistingNotification = categoryForExistingNotification;
exports.normalizeNoticeText = normalizeNoticeText;
exports.sendManualNotice = sendManualNotice;
exports.resendExistingNotification = resendExistingNotification;
