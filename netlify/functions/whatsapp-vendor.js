const crypto = require("node:crypto");
const {
  authenticateUser,
  createSupabaseClient,
  getBearerToken,
  jsonResponse,
  metaConfiguration,
  missingConfiguration,
  normalizeE164,
  sendWhatsAppTemplate,
} = require("./_whatsapp");

const VENDOR_CATEGORY_KEYS = [
  "order_new",
  "order_status",
  "payment",
  "vendor_account",
  "vendor_product",
];
const AFFILIATE_CATEGORY_KEYS = [
  "affiliate_account",
  "affiliate_commission",
  "affiliate_payout",
];

exports.handler = async (event) => {
  if (!["GET", "POST"].includes(event.httpMethod)) {
    return jsonResponse(405, { error: "Method not allowed." });
  }

  try {
    const supabase = createSupabaseClient();
    const { user, profile } = await authenticateUser(supabase, getBearerToken(event.headers));
    if (!user) return jsonResponse(401, { error: "Login is required." });
    const accountRole = profile?.role;
    if (!["seller", "affiliate", "admin"].includes(accountRole)
      || (accountRole !== "affiliate" && profile.is_active_seller !== true)) {
      return jsonResponse(403, { error: "Only active vendors and affiliates can configure WhatsApp notifications." });
    }

    if (event.httpMethod === "GET") return await getVendorSettings(supabase, user.id, profile);
    const body = JSON.parse(event.body || "{}");
    if (body.action === "save") return await saveVendorSettings(supabase, user.id, body);
    if (body.action === "request_verification") {
      return await requestPhoneVerification(supabase, user.id, body);
    }
    if (body.action === "verify") return await verifyPhone(supabase, user.id, body);
    return jsonResponse(400, { error: "Unsupported vendor WhatsApp action." });
  } catch (error) {
    console.error("Vendor WhatsApp settings request failed:", error.message || error);
    return jsonResponse(500, { error: error.message || "Vendor WhatsApp settings request failed." });
  }
};

async function getVendorSettings(supabase, userId, profile) {
  const [vendorResult, globalResult] = await Promise.all([
    supabase.from("whatsapp_vendor_notification_settings").select("*").eq("user_id", userId).maybeSingle(),
    supabase.from("whatsapp_notification_settings").select("enabled").eq("id", true).maybeSingle(),
  ]);
  if (vendorResult.error) throw vendorResult.error;
  if (globalResult.error) throw globalResult.error;

  const settings = vendorResult.data || {};
  return jsonResponse(200, {
    settings: {
      phone: settings.phone_e164 || normalizeE164(profile.whatsapp_number) || "",
      verified: Boolean(settings.verified_at),
      verifiedAt: settings.verified_at || null,
      enabled: settings.enabled === true,
      categories: settings.categories || Object.fromEntries(
        (profile.role === "affiliate" ? AFFILIATE_CATEGORY_KEYS : VENDOR_CATEGORY_KEYS).map((key) => [key, true])
      ),
    },
    globalEnabled: globalResult.data?.enabled === true,
  });
}

async function saveVendorSettings(supabase, userId, body) {
  const phone = body.phone ? normalizeE164(body.phone) : "";
  if (body.phone && !phone) {
    return jsonResponse(400, { error: "Use a valid international WhatsApp number, such as +509XXXXXXXX." });
  }
  if (typeof body.enabled !== "boolean") {
    return jsonResponse(400, { error: "Notification enable state must be true or false." });
  }
  const categories = normalizeVendorCategories(body.categories);
  if (!categories) return jsonResponse(400, { error: "Vendor notification categories must be boolean values." });

  const { data: existing, error: existingError } = await supabase
    .from("whatsapp_vendor_notification_settings")
    .select("phone_e164,verified_at,enabled,consented_at,disabled_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (existingError) throw existingError;

  const phoneChanged = (existing?.phone_e164 || "") !== phone;
  if (body.enabled && body.consent !== true) {
    return jsonResponse(400, { error: "Explicit consent is required to enable WhatsApp notifications." });
  }
  if (body.enabled && (!phone || phoneChanged || !existing?.verified_at)) {
    return jsonResponse(400, { error: "Verify this WhatsApp number before enabling notifications." });
  }

  const { error } = await supabase.from("whatsapp_vendor_notification_settings").upsert({
    user_id: userId,
    phone_e164: phone || null,
    verified_at: phoneChanged ? null : existing?.verified_at || null,
    enabled: body.enabled,
    consented_at: phoneChanged ? (body.enabled ? new Date().toISOString() : null)
      : body.consent === true ? new Date().toISOString() : existing?.consented_at || null,
    disabled_at: body.enabled ? null
      : existing?.enabled ? new Date().toISOString() : existing?.disabled_at || null,
    categories,
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id" });
  if (error) throw error;
  return jsonResponse(200, { saved: true });
}

async function requestPhoneVerification(supabase, userId, body) {
  if (body.consent !== true) {
    return jsonResponse(400, { error: "You must consent before receiving a WhatsApp verification code." });
  }
  const phone = normalizeE164(body.phone);
  if (!phone) {
    return jsonResponse(400, { error: "Use a valid international WhatsApp number, such as +509XXXXXXXX." });
  }
  const { data: settings, error: settingsError } = await supabase
    .from("whatsapp_notification_settings")
    .select("enabled,unit_cost,cost_currency")
    .eq("id", true)
    .maybeSingle();
  if (settingsError) throw settingsError;
  if (settings?.enabled !== true) {
    return jsonResponse(409, { error: "WhatsApp notifications are currently disabled by the administrator." });
  }
  const missing = missingConfiguration(metaConfiguration(), "otp");
  if (missing.length) {
    return jsonResponse(503, { error: `WhatsApp verification is not configured: ${missing.join(", ")}.` });
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const codeHash = hashVerificationCode(userId, phone, code);
  const { data: allowed, error: limitError } = await supabase.rpc("begin_whatsapp_verification", {
    p_user_id: userId,
    p_phone_e164: phone,
    p_code_hash: codeHash,
  });
  if (limitError) throw limitError;
  if (allowed !== true) {
    return jsonResponse(429, { error: "Wait one minute before requesting another code. Limit: three codes per hour." });
  }

  const { data: log, error: logError } = await supabase.from("whatsapp_notification_logs")
    .insert({
      event_key: `vendor-verification:${userId}:${crypto.randomUUID()}`,
      recipient_role: "vendor",
      recipient_user_id: userId,
      category: "vendor_verification",
      status: "sending",
      attempts: 1,
    })
    .select("id")
    .single();
  if (logError) throw logError;

  try {
    const result = await sendWhatsAppTemplate({
      to: phone,
      templateName: process.env.WHATSAPP_OTP_TEMPLATE_NAME,
      language: process.env.WHATSAPP_OTP_TEMPLATE_LANGUAGE,
      parameters: [code],
      purpose: "otp",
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
    if (updateError) console.error("Could not mark WhatsApp verification message as sent:", updateError.message);
    return jsonResponse(200, { sent: true, expiresInSeconds: 600 });
  } catch (error) {
    await supabase.from("whatsapp_notification_logs").update({
      status: "failed",
      error_message: String(error.message || "WhatsApp verification delivery failed.").slice(0, 500),
      updated_at: new Date().toISOString(),
    }).eq("id", log.id);
    return jsonResponse(502, { error: error.message || "WhatsApp verification delivery failed." });
  }
}

async function verifyPhone(supabase, userId, body) {
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!/^\d{6}$/.test(code)) return jsonResponse(400, { error: "Enter the six-digit verification code." });

  const { data: challenge, error: challengeError } = await supabase
    .from("whatsapp_verification_challenges")
    .select("phone_e164")
    .eq("user_id", userId)
    .maybeSingle();
  if (challengeError) throw challengeError;
  if (!challenge) return jsonResponse(400, { error: "Request a new verification code first." });

  const { data: valid, error: verifyError } = await supabase.rpc("consume_whatsapp_verification_attempt", {
    p_user_id: userId,
    p_code_hash: hashVerificationCode(userId, challenge.phone_e164, code),
  });
  if (verifyError) throw verifyError;
  if (valid !== true) return jsonResponse(400, { error: "The code is invalid or expired. Request a new code." });

  const { data: previous, error: previousError } = await supabase
    .from("whatsapp_vendor_notification_settings")
    .select("categories,consented_at,disabled_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (previousError) throw previousError;

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .maybeSingle();
  if (profileError) throw profileError;
  const defaultCategories = Object.fromEntries(
    (profile?.role === "affiliate" ? AFFILIATE_CATEGORY_KEYS : VENDOR_CATEGORY_KEYS)
      .map((key) => [key, true])
  );

  const { error } = await supabase.from("whatsapp_vendor_notification_settings").upsert({
    user_id: userId,
    phone_e164: challenge.phone_e164,
    verified_at: new Date().toISOString(),
    enabled: false,
    consented_at: null,
    disabled_at: new Date().toISOString(),
    categories: previous?.categories || defaultCategories,
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id" });
  if (error) throw error;

  const { error: deleteError } = await supabase
    .from("whatsapp_verification_challenges")
    .delete()
    .eq("user_id", userId);
  if (deleteError) console.error("Could not remove consumed WhatsApp verification challenge:", deleteError.message);
  return jsonResponse(200, { verified: true, phone: challenge.phone_e164 });
}

function normalizeVendorCategories(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = value.affiliate_account !== undefined
    || value.affiliate_commission !== undefined
    || value.affiliate_payout !== undefined
    ? AFFILIATE_CATEGORY_KEYS
    : VENDOR_CATEGORY_KEYS;
  const result = {};
  for (const key of keys) {
    if (typeof value[key] !== "boolean") return null;
    result[key] = value[key];
  }
  return result;
}

function hashVerificationCode(userId, phone, code) {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  return crypto.createHmac("sha256", secret)
    .update(`${userId}:${phone}:${code}`)
    .digest("hex");
}
