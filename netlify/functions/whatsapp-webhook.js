const crypto = require("node:crypto");
const { createSupabaseClient, metaConfiguration } = require("./_whatsapp");

exports.handler = async (event) => {
  const config = metaConfiguration();
  if (event.httpMethod === "GET") {
    const query = event.queryStringParameters || {};
    if (query["hub.mode"] !== "subscribe"
      || !config.webhookVerifyToken
      || !constantTimeEqual(query["hub.verify_token"] || "", config.webhookVerifyToken)
      || !query["hub.challenge"]) {
      return response(403, "Webhook verification failed.", "text/plain");
    }
    return response(200, query["hub.challenge"], "text/plain");
  }

  if (event.httpMethod !== "POST") return response(405, "Method not allowed.", "text/plain");
  if (!config.appSecret) return response(503, "Webhook signature validation is not configured.", "text/plain");
  const rawBody = event.isBase64Encoded
    ? Buffer.from(event.body || "", "base64")
    : Buffer.from(event.body || "", "utf8");
  const suppliedSignature = event.headers?.["x-hub-signature-256"]
    || event.headers?.["X-Hub-Signature-256"]
    || "";
  const expectedSignature = `sha256=${crypto.createHmac("sha256", config.appSecret).update(rawBody).digest("hex")}`;
  if (!constantTimeEqual(suppliedSignature, expectedSignature)) {
    return response(401, "Invalid webhook signature.", "text/plain");
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return response(400, "Invalid JSON payload.", "text/plain");
  }

  try {
    const supabase = createSupabaseClient();
    let updated = 0;
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        for (const status of change.value?.statuses || []) {
          if (!status.id || !["sent", "delivered", "read", "failed"].includes(status.status)) continue;
          const errors = Array.isArray(status.errors) ? status.errors : [];
          const errorMessage = status.status === "failed"
            ? errors.map((error) => `${error.code || ""} ${error.title || error.message || ""}`.trim()).join("; ").slice(0, 500)
              || "Meta reported a WhatsApp delivery failure."
            : null;
          const { data, error } = await supabase.from("whatsapp_notification_logs")
            .update({
              status: status.status,
              error_message: errorMessage,
              updated_at: new Date().toISOString(),
            })
            .eq("provider_message_id", status.id)
            .select("id");
          if (error) throw error;
          updated += data?.length || 0;
        }
      }
    }
    return response(200, JSON.stringify({ received: true, updated }), "application/json");
  } catch (error) {
    console.error("WhatsApp status webhook processing failed:", error.message || error);
    return response(500, "Webhook status processing failed.", "text/plain");
  }
};

function constantTimeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function response(statusCode, body, contentType) {
  return {
    statusCode,
    headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
    body,
  };
}
