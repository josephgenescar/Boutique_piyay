import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-user-access-token",
};

type JsonObject = Record<string, unknown>;

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const brevoApiKey = Deno.env.get("BREVO_API_KEY");
  const senderEmail = Deno.env.get("BREVO_SENDER_EMAIL") ?? "";
  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return json({ error: "Supabase environment is incomplete" }, 500);
  }
  if (!brevoApiKey || !validEmail(senderEmail)) {
    return json({ error: "Brevo API key or verified sender email is not configured" }, 503);
  }

  const authorization = request.headers.get("x-user-access-token")
    ?? request.headers.get("Authorization")
    ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  const serviceRoleRequest = token === serviceRoleKey;
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  let userId: string | null = null;
  if (!serviceRoleRequest) {
    if (!token) return json({ error: "Authentication required" }, 401);
    const authClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userResult, error: authError } = await authClient.auth.getUser();
    if (authError || !userResult.user) return json({ error: "Invalid login session" }, 401);
    userId = userResult.user.id;
  }

  let payload: JsonObject;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const type = typeof payload.type === "string" ? payload.type.trim() : "";
  const subject = typeof payload.subject === "string" ? payload.subject.trim().slice(0, 200) : "";
  const data = isJsonObject(payload.data) ? payload.data : {};
  const recipients = normalizeRecipients(payload.to);
  if (!type || !subject || !recipients.length) {
    return json({ error: "A type, subject, and valid recipient are required" }, 400);
  }

  let html: string;
  let text: string;
  if (serviceRoleRequest) {
    if (typeof payload.html !== "string" || payload.html.length > 100_000) {
      return json({ error: "A valid email body is required" }, 400);
    }
    html = payload.html;
    text = typeof payload.text === "string" ? payload.text.slice(0, 20_000) : subject;
  } else {
    if (type !== "new_review" || !userId) {
      return json({ error: "This email type is only available to trusted server processes" }, 403);
    }
    const sellerId = typeof data.seller_id === "string" ? data.seller_id : "";
    const productId = typeof data.product_id === "string" ? data.product_id : "";
    if (data.user_id !== userId || !isUuid(sellerId) || !isUuid(productId)) {
      return json({ error: "Review details do not match the authenticated account" }, 400);
    }

    const { data: feedback, error: feedbackError } = await supabase
      .from("feedback")
      .select("id,rating,comment,product_id,seller_id,user_id")
      .eq("user_id", userId)
      .eq("seller_id", sellerId)
      .eq("product_id", productId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (feedbackError) {
      console.error("Could not verify review email:", feedbackError.message);
      return json({ error: "Could not verify the submitted review" }, 500);
    }
    if (!feedback) return json({ error: "No matching submitted review was found" }, 403);

    const { data: seller, error: sellerError } = await supabase
      .from("profiles")
      .select("email,full_name,shop_name")
      .eq("id", sellerId)
      .maybeSingle();
    if (sellerError || !seller?.email || recipients.some((email) => email.toLowerCase() !== seller.email.toLowerCase())) {
      return json({ error: "Recipient must be the reviewed seller" }, 403);
    }
    const review = {
      seller_name: seller.shop_name || seller.full_name || "Machann",
      rating: Number(feedback.rating) || 0,
      comment: typeof feedback.comment === "string" ? feedback.comment : "",
      product_id: feedback.product_id,
    };
    html = buildReviewEmail(review);
    text = `Nouvo avis (${review.rating}/5) sou pwodwi ${review.product_id}.`;
  }

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": brevoApiKey,
      "Content-Type": "application/json",
      "Accept": "application/json",
    },
    body: JSON.stringify({
      sender: {
        name: Deno.env.get("BREVO_SENDER_NAME")?.trim() || "Boutique Piyay",
        email: senderEmail,
      },
      to: recipients.map((email) => ({ email })),
      subject,
      htmlContent: brandEmailHtml(html),
      textContent: text,
    }),
  });

  if (!response.ok) {
    const details = (await response.text()).slice(0, 1000);
    console.error("Brevo email request failed:", response.status, details);
    return json({ error: "Brevo could not send the email" }, 502);
  }

  const result = await response.json().catch(() => ({}));
  return json({ success: true, messageId: result.messageId ?? null });
});

function brandEmailHtml(html: string): string {
  const siteUrl = (Deno.env.get("SITE_ORIGIN") ?? "https://boutique-piyay.netlify.app").replace(/\/+$/, "");
  const logoUrl = `${siteUrl}/assets/images/logo.png`;
  return `<!doctype html>
<html lang="ht"><body style="margin:0;padding:24px;background:#f8fafc;font-family:Arial,sans-serif;color:#1e293b">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden">
<tr><td style="padding:18px 24px;background:#fff7ed;text-align:center"><img src="${escapeHtml(logoUrl)}" alt="Boutique Piyay" width="180" style="display:block;width:180px;height:auto;margin:0 auto;border:0"></td></tr>
<tr><td style="padding:24px;line-height:1.65">${html}</td></tr>
<tr><td style="padding:16px 24px;background:#176a59;color:#fff;font-size:12px;text-align:center">© ${new Date().getFullYear()} Boutique Piyay</td></tr>
</table></body></html>`;
}

function normalizeRecipients(value: unknown): string[] {
  const list = (Array.isArray(value) ? value : [value])
    .filter((entry): entry is string => typeof entry === "string")
    .map((email) => email.trim())
    .filter(validEmail);
  return [...new Set(list)];
}

function validEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeHtml(value: unknown) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[character] ?? character));
}

function buildReviewEmail(review: {
  seller_name: string;
  rating: number;
  comment: string;
  product_id: string;
}) {
  const stars = "★".repeat(Math.max(0, Math.min(5, review.rating)));
  const productUrl = `https://boutique-piyay.netlify.app/pwodwi-machann.html?id=${encodeURIComponent(review.product_id)}`;
  return `<!doctype html>
  <html><body style="margin:0;padding:24px;background:#f8fafc;font-family:Arial,sans-serif;color:#0f172a">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;margin:auto;background:#fff;border-radius:16px;border:1px solid #e2e8f0">
      <tr><td style="padding:18px 24px;background:#ff4747;color:#fff;font-size:20px;font-weight:bold">Boutique Piyay</td></tr>
      <tr><td style="padding:24px">
        <h1 style="margin:0 0 10px;font-size:22px">Nouvo avi kliyan</h1>
        <p>Bonjou ${escapeHtml(review.seller_name)}, ou resevwa yon nouvo avi sou yon pwodwi.</p>
        <p style="font-size:24px;color:#f97316">${stars}</p>
        ${review.comment ? `<blockquote style="margin:16px 0;padding:14px;border-left:4px solid #ff4747;background:#f8fafc">${escapeHtml(review.comment)}</blockquote>` : ""}
        <p><a href="${productUrl}" style="display:inline-block;padding:12px 18px;border-radius:999px;background:#176a59;color:#fff;text-decoration:none;font-weight:bold">Wè pwodwi a</a></p>
        <p style="font-size:12px;color:#94a3b8">Boutique Piyay</p>
      </td></tr>
    </table>
  </body></html>`;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
