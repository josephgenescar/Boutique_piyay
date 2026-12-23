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
];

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
    stats,
    logs,
  });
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
        process.env.SITE_ORIGIN || process.env.URL || "https://boutique-piyay.netlify.app",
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

function normalizeCategories(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const categories = {};
  for (const key of CATEGORY_KEYS) {
    if (typeof value[key] !== "boolean") return null;
    categories[key] = value[key];
  }
  return categories;
}
