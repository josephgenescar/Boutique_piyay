const crypto = require("node:crypto");
const { normalizeNewsletterSignup } = require("./_newsletter-validation");

const supabaseUrl = process.env.SUPABASE_URL || "https://letyferfjpxmstohvgcj.supabase.co";
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const configuredOrigins = parseConfiguredOrigins(
  process.env.SITE_ORIGIN,
  "https://boutique-piyay.netlify.app",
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

  const apiKey = process.env.BREVO_API_KEY;
  const listId = Number(process.env.BREVO_NEWSLETTER_LIST_ID);
  const templateId = Number(process.env.BREVO_DOI_TEMPLATE_ID);
  if (!supabaseServiceRoleKey || !apiKey || !Number.isSafeInteger(listId) || listId < 1
    || !Number.isSafeInteger(templateId) || templateId < 1) {
    const missing = [];
    if (!supabaseServiceRoleKey) missing.push("SUPABASE_SERVICE_ROLE_KEY");
    if (!apiKey) missing.push("BREVO_API_KEY");
    if (!Number.isSafeInteger(listId) || listId < 1) missing.push("BREVO_NEWSLETTER_LIST_ID");
    if (!Number.isSafeInteger(templateId) || templateId < 1) missing.push("BREVO_DOI_TEMPLATE_ID");
    console.error("Newsletter signup is missing server configuration:", missing.join(", "));
    return respond(503, {
      error: `Konfigirasyon abònman an poko konplè. Manke: ${missing.join(", ")}.`,
    }, headers);
  }

  try {
    const secret = process.env.NEWSLETTER_RATE_LIMIT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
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

    const siteOrigin = configuredOrigins[0] || "https://boutique-piyay.netlify.app";
    const redirectUrl = process.env.BREVO_DOI_REDIRECT_URL
      ? new URL(process.env.BREVO_DOI_REDIRECT_URL)
      : new URL("/newsletter-confirmed.html", siteOrigin);
    if (redirectUrl.protocol !== "https:" && !localOrigin) {
      return respond(500, { error: "Lyen konfimasyon an pa konfigire kòrèkteman." }, headers);
    }
    if (!configuredOrigins.includes(redirectUrl.origin) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(redirectUrl.origin)) {
      return respond(500, { error: "Lyen konfimasyon an dwe sou sit Boutique Piyay la." }, headers);
    }

    const response = await fetch("https://api.brevo.com/v3/contacts/doubleOptinConfirmation", {
      method: "POST",
      headers: {
        "api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        email: signup.email,
        includeListIds: [listId],
        templateId,
        redirectionUrl: redirectUrl.href,
        contactPixelTrackingConsent: false,
      }),
    });

    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      const code = errorBody.code || "";
      const message = String(errorBody.message || "").toLowerCase();
      if (response.status === 409
        || ["duplicate_request", "duplicate_parameter", "contact_already_exists"].includes(code)
        || /already (exists|in the list|pending)/.test(message)) {
        return respond(202, { accepted: true }, headers);
      }
      console.error("Brevo double-opt-in request failed:", {
        status: response.status,
        code,
        message: errorBody.message || "",
      });
      if (response.status === 401 || response.status === 403) {
        return respond(502, {
          error: "Brevo API key la pa otorize. Tcheke BREVO_API_KEY.",
        }, headers);
      }
      if (response.status === 400) {
        return respond(502, {
          error: "Brevo rejte lis oswa template DOI a. Tcheke BREVO_NEWSLETTER_LIST_ID ak BREVO_DOI_TEMPLATE_ID.",
        }, headers);
      }
      return respond(502, {
        error: `Brevo pa t ka voye imel konfimasyon an (HTTP ${response.status}).`,
      }, headers);
    }

    return respond(202, { accepted: true }, headers);
  } catch (error) {
    console.error("Newsletter signup service failed:", error.message || error);
    return respond(500, { error: "Nou pa t ka kòmanse abònman an. Tanpri eseye ankò pita." }, headers);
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
    } catch (error) {
      console.error("Ignoring invalid newsletter origin:", origin);
    }
  }
  return parsed.length ? parsed : [fallback];
}

function respond(statusCode, body, headers) {
  return { statusCode, headers, body: JSON.stringify(body) };
}
