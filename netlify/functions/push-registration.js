const ws = require("ws");
const { createClient } = require("@supabase/supabase-js");

const supabaseUrl = process.env.SUPABASE_URL || "https://letyferfjpxmstohvgcj.supabase.co";
const supabase = process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY, { realtime: { transport: ws } })
  : null;
const allowedOrigins = (process.env.SITE_ORIGIN || "https://boutique-piyay.netlify.app")
  .split(",").map((origin) => origin.trim()).filter(Boolean);

exports.handler = async (event) => {
  const origin = event.headers.origin || event.headers.Origin || "";
  const allowedOrigin = allowedOrigins.includes(origin)
    || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const headers = {
    ...(allowedOrigin ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin" } : {}),
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "POST, DELETE, OPTIONS",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers };
  if (!["POST", "DELETE"].includes(event.httpMethod)) {
    return respond(405, { error: "Method not allowed" }, headers);
  }
  if (origin && !allowedOrigin) return respond(403, { error: "Origin not allowed" }, headers);
  if (!supabase) return respond(500, { error: "Push registration is not configured" }, headers);

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return respond(400, { error: "Invalid JSON" }, headers);
  }

  const subscription = body.subscription;
  const endpoint = typeof subscription?.endpoint === "string" ? subscription.endpoint : "";
  const keys = subscription?.keys;
  let parsedEndpoint;
  try {
    parsedEndpoint = new URL(endpoint);
  } catch {
    return respond(400, { error: "A valid push endpoint is required" }, headers);
  }
  if (parsedEndpoint.protocol !== "https:"
    || typeof keys?.p256dh !== "string"
    || typeof keys?.auth !== "string"
    || !keys.p256dh
    || !keys.auth) {
    return respond(400, { error: "Invalid push subscription" }, headers);
  }
  if (endpoint.length > 2048 || keys.p256dh.length > 200 || keys.auth.length > 200) {
    return respond(400, { error: "Push subscription is too large" }, headers);
  }

  if (event.httpMethod === "DELETE") {
    const token = (event.headers.authorization || event.headers.Authorization || "")
      .replace(/^Bearer\s+/i, "").trim();
    if (!token) return respond(401, { error: "Login required" }, headers);
    const { data: userData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !userData?.user) return respond(401, { error: "Invalid login session" }, headers);
    const { error } = await supabase.from("push_subscriptions")
      .delete()
      .eq("user_id", userData.user.id)
      .eq("endpoint", endpoint)
      .eq("p256dh", keys.p256dh)
      .eq("auth", keys.auth);
    if (error) {
      console.error("Could not remove push subscription:", error.message);
      return respond(500, { error: "Could not disable this notification subscription" }, headers);
    }
    return respond(200, { removed: true }, headers);
  }

  const token = (event.headers.authorization || event.headers.Authorization || "")
    .replace(/^Bearer\s+/i, "").trim();
  if (!token) return respond(401, { error: "Login required" }, headers);
  const { data, error: authError } = await supabase.auth.getUser(token);
  if (authError || !data?.user) return respond(401, { error: "Invalid login session" }, headers);
  const userId = data.user.id;

  const { error } = await supabase.from("push_subscriptions").upsert({
    endpoint,
    p256dh: keys.p256dh,
    auth: keys.auth,
    user_id: userId,
    platform: typeof body.platform === "string" ? body.platform.slice(0, 20) : "web",
    updated_at: new Date().toISOString(),
  }, { onConflict: "endpoint" });
  if (error) {
    console.error("Push registration error:", error.message);
    return respond(500, { error: "Could not save this notification subscription" }, headers);
  }
  return respond(200, { saved: true }, headers);
};

function respond(statusCode, body, headers) {
  return { statusCode, headers, body: JSON.stringify(body) };
}
