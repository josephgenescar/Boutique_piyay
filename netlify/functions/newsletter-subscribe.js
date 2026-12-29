const crypto = require("node:crypto");
const { normalizeNewsletterSignup } = require("./_newsletter-validation");

const supabaseUrl = process.env.SUPABASE_URL || "https://letyferfjpxmstohvgcj.supabase.co";
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const defaultSiteOrigin = "https://boutiquepiyay.com";
const configuredOrigins = parseConfiguredOrigins(
  [
    process.env.SITE_ORIGIN,
    process.env.URL,
    process.env.DEPLOY_PRIME_URL,
    defaultSiteOrigin,
    "https://www.boutiquepiyay.com",
    "https://boutique-piyay.netlify.app",
  ].filter(Boolean).join(","),
  defaultSiteOrigin,
);

exports.handler = async (event) => {
  const origin = event.headers.origin || event.headers.Origin || "";
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };
  if (origin && configuredOrigins.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" }, headers);

  const localOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (origin && !configuredOrigins.includes(origin) && !localOrigin) {
    return respond(403, { error: "Origin not allowed" }, headers);
  }

  let requestBody;
  try {
    requestBody = (event.headers["content-type"] || "").includes("application/json")
      ? JSON.parse(event.body || "{}")
      : Object.fromEntries(new URLSearchParams(event.body || ""));
    if (requestBody.consent === "on") requestBody.consent = true;
  } catch {
    return respond(400, { error: "Demann nan pa valab." }, headers);
  }

  let signup;
  try {
    signup = normalizeNewsletterSignup(requestBody);
  } catch (error) {
    return respond(400, { error: error.message }, headers);
  }
  if (signup.ignored) return respond(202, { accepted: true }, headers);

  if (!supabaseServiceRoleKey) {
    console.error("Newsletter signup is missing SUPABASE_SERVICE_ROLE_KEY.");
    return respond(503, { error: "Konfigirasyon abònman Supabase la poko konplè." }, headers);
  }

  try {
    const secret = process.env.NEWSLETTER_RATE_LIMIT_SECRET || supabaseServiceRoleKey;
    const ip = event.headers["x-nf-client-connection-ip"]
      || event.requestContext?.identity?.sourceIp
      || event.ip
      || "unknown";
    const limits = await Promise.all([
      consumeRateLimit(hashRateKey(secret, `ip:${ip}`)),
      consumeRateLimit(hashRateKey(secret, `email:${signup.email}`)),
    ]);
    if (limits.some((allowed) => !allowed)) {
      return respond(429, { error: "Twòp tantativ. Tanpri eseye ankò pita." }, headers);
    }

    await upsertNewsletterSubscription(signup.email);
    return respond(200, { subscribed: true }, headers);
  } catch (error) {
    console.error("Supabase newsletter signup failed:", error.message || error);
    return respond(500, {
      error: "Nou pa t ka anrejistre abònman an nan Supabase. Tanpri eseye ankò pita.",
    }, headers);
  }
};

async function consumeRateLimit(keyHash) {
  const response = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/rest/v1/rpc/consume_newsletter_signup_limit`, {
    method: "POST",
    headers: {
      apikey: supabaseServiceRoleKey,
      Authorization: `Bearer ${supabaseServiceRoleKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ p_key_hash: keyHash }),
  });
  if (!response.ok) {
    const details = await response.text().catch(() => "");
    throw new Error(`Supabase newsletter rate limit failed (${response.status}): ${details.slice(0, 500)}`);
  }
  const data = await response.json().catch(() => null);
  return data === true;
}

async function upsertNewsletterSubscription(email) {
  const now = new Date().toISOString();
  const response = await fetch(
    `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/newsletter_subscriptions?on_conflict=email`,
    {
      method: "POST",
      headers: {
        apikey: supabaseServiceRoleKey,
        Authorization: `Bearer ${supabaseServiceRoleKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify({
        email,
        status: "confirmed",
        confirmed_at: now,
        unsubscribed_at: null,
        updated_at: now,
      }),
    },
  );
  if (!response.ok) {
    const details = await response.text().catch(() => "");
    throw new Error(`Supabase newsletter subscription upsert failed (${response.status}): ${details.slice(0, 500)}`);
  }
}

function hashRateKey(secret, value) {
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

function parseConfiguredOrigins(value, fallback) {
  const origins = (value || fallback)
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const parsed = [];
  for (const origin of origins) {
    try {
      parsed.push(new URL(origin).origin);
    } catch {
      console.error("Ignoring invalid newsletter origin:", origin);
    }
  }
  return parsed.length ? parsed : [fallback];
}

function respond(statusCode, body, headers) {
  return { statusCode, headers, body: JSON.stringify(body) };
}
