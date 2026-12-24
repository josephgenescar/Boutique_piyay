const { createClient } = require("@supabase/supabase-js");
const ws = require("ws");

function createSupabaseClient() {
  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) throw new Error("Supabase server configuration is incomplete.");
  return createClient(url, serviceRoleKey, { realtime: { transport: ws } });
}

function getBearerToken(headers = {}) {
  const authorization = headers.authorization || headers.Authorization || "";
  return authorization.replace(/^Bearer\s+/i, "").trim();
}

async function authenticateUser(supabase, token) {
  if (!token) return { user: null, profile: null };
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) return { user: null, profile: null };
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id,role,is_active_seller,full_name,shop_name,whatsapp_number")
    .eq("id", data.user.id)
    .maybeSingle();
  if (profileError) throw new Error("Could not verify the account profile.");
  return { user: data.user, profile };
}

function normalizeE164(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!/^[+0-9\s().-]+$/.test(trimmed)) return "";
  const withoutIntlPrefix = trimmed.startsWith("00") ? trimmed.slice(2) : trimmed;
  if (trimmed.startsWith("+") || trimmed.startsWith("00")) {
    const digits = withoutIntlPrefix.replace(/\D/g, "");
    return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : "";
  }
  return "";
}

function metaConfiguration() {
  return {
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN || "",
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || "",
    businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || "",
    apiVersion: process.env.WHATSAPP_GRAPH_API_VERSION || "",
    utilityTemplate: process.env.WHATSAPP_UTILITY_TEMPLATE_NAME || "",
    utilityLanguage: process.env.WHATSAPP_UTILITY_TEMPLATE_LANGUAGE || "",
    otpTemplate: process.env.WHATSAPP_OTP_TEMPLATE_NAME || "",
    otpLanguage: process.env.WHATSAPP_OTP_TEMPLATE_LANGUAGE || "",
    webhookVerifyToken: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || "",
    appSecret: process.env.WHATSAPP_APP_SECRET || "",
  };
}

function missingConfiguration(config, purpose = "utility") {
  const required = [
    ["WHATSAPP_ACCESS_TOKEN", config.accessToken],
    ["WHATSAPP_PHONE_NUMBER_ID", config.phoneNumberId],
    ["WHATSAPP_BUSINESS_ACCOUNT_ID", config.businessAccountId],
    ["WHATSAPP_GRAPH_API_VERSION", config.apiVersion],
  ];
  if (purpose === "utility" || purpose === "test") {
    required.push(
      ["WHATSAPP_UTILITY_TEMPLATE_NAME", config.utilityTemplate],
      ["WHATSAPP_UTILITY_TEMPLATE_LANGUAGE", config.utilityLanguage],
    );
  }
  if (purpose === "otp") {
    required.push(
      ["WHATSAPP_OTP_TEMPLATE_NAME", config.otpTemplate],
      ["WHATSAPP_OTP_TEMPLATE_LANGUAGE", config.otpLanguage],
    );
  }
  if (purpose === "webhook") {
    required.push(
      ["WHATSAPP_WEBHOOK_VERIFY_TOKEN", config.webhookVerifyToken],
      ["WHATSAPP_APP_SECRET", config.appSecret],
    );
  }
  return required.filter(([, value]) => !value).map(([name]) => name);
}

async function sendWhatsAppTemplate({ to, templateName, language, parameters, purpose = "utility" }) {
  const config = metaConfiguration();
  const missing = missingConfiguration(config, purpose);
  if (missing.length) throw new Error(`WhatsApp configuration is incomplete: ${missing.join(", ")}.`);
  const phone = normalizeE164(to);
  if (!phone) throw new Error("WhatsApp recipient must be a valid international number.");
  if (!Array.isArray(parameters) || (purpose === "otp"
    && (parameters.length !== 1 || !/^\d{6}$/.test(String(parameters[0]))))) {
    throw new Error("WhatsApp verification requires one six-digit code.");
  }

  const bodyParameters = parameters.map((text) => ({
    type: "text",
    text: String(text || "—").slice(0, 900),
  }));
  const components = [{ type: "body", parameters: bodyParameters }];
  if (purpose === "otp") {
    components.push({
      type: "button",
      sub_type: "url",
      index: "0",
      parameters: [{ type: "text", text: String(parameters[0]) }],
    });
  }

  const response = await fetch(
    `https://graph.facebook.com/${encodeURIComponent(config.apiVersion)}/${encodeURIComponent(config.phoneNumberId)}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: phone.slice(1),
        type: "template",
        template: {
          name: templateName,
          language: { code: language },
          components,
        },
      }),
    },
  );
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = result?.error?.code ? ` (${result.error.code})` : "";
    throw new Error(`Meta WhatsApp API rejected the message with HTTP ${response.status}${code}.`);
  }
  const messageId = result?.messages?.[0]?.id;
  if (typeof messageId !== "string" || !messageId) {
    throw new Error("Meta accepted no WhatsApp message ID.");
  }
  return { messageId };
}

async function checkMetaConnection() {
  const config = metaConfiguration();
  const missing = missingConfiguration(config, "connection");
  const missingUtilityTemplate = missingConfiguration(config, "utility")
    .filter((name) => !missing.includes(name));
  const missingWebhook = missingConfiguration(config, "webhook")
    .filter((name) => !missing.includes(name));
  if (missing.length) {
    return {
      configured: false,
      connected: false,
      missing,
      webhookConfigured: missingWebhook.length === 0,
      missingWebhook,
    };
  }

  const phoneResponse = await fetch(
    `https://graph.facebook.com/${encodeURIComponent(config.apiVersion)}/${encodeURIComponent(config.phoneNumberId)}?fields=id,display_phone_number,verified_name`,
    { headers: { Authorization: `Bearer ${config.accessToken}`, Accept: "application/json" } },
  );
  const phoneResult = await phoneResponse.json().catch(() => ({}));
  if (!phoneResponse.ok) {
    return {
      configured: true,
      connected: false,
      templatesConfigured: missingUtilityTemplate.length === 0,
      missingTemplates: missingUtilityTemplate,
      webhookConfigured: missingWebhook.length === 0,
      missingWebhook,
      error: `Meta phone-number check failed (HTTP ${phoneResponse.status}).`,
    };
  }

  const businessResponse = await fetch(
    `https://graph.facebook.com/${encodeURIComponent(config.apiVersion)}/${encodeURIComponent(config.businessAccountId)}?fields=id,name`,
    { headers: { Authorization: `Bearer ${config.accessToken}`, Accept: "application/json" } },
  );
  const businessResult = await businessResponse.json().catch(() => ({}));
  if (!businessResponse.ok) {
    return {
      configured: true,
      connected: false,
      templatesConfigured: missingUtilityTemplate.length === 0,
      missingTemplates: missingUtilityTemplate,
      webhookConfigured: missingWebhook.length === 0,
      missingWebhook,
      displayPhoneNumber: phoneResult.display_phone_number || null,
      verifiedName: phoneResult.verified_name || null,
      error: `Meta business-account check failed (HTTP ${businessResponse.status}).`,
    };
  }

  return {
    configured: true,
    connected: true,
    templatesConfigured: missingUtilityTemplate.length === 0,
    missingTemplates: missingUtilityTemplate,
    webhookConfigured: missingWebhook.length === 0,
    missingWebhook,
    displayPhoneNumber: phoneResult.display_phone_number || null,
    verifiedName: phoneResult.verified_name || null,
    businessName: businessResult.name || null,
  };
}

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify(body),
  };
}

module.exports = {
  authenticateUser,
  checkMetaConnection,
  createSupabaseClient,
  getBearerToken,
  jsonResponse,
  metaConfiguration,
  missingConfiguration,
  normalizeE164,
  sendWhatsAppTemplate,
};
