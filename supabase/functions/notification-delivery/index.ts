import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-internal-secret",
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const internalSecret = Deno.env.get("INTERNAL_NOTIFICATION_SECRET")
    ?? Deno.env.get("INTERNAL_SECRET")
    ?? "";
  const authorization = request.headers.get("Authorization") ?? "";
  const suppliedSecret = request.headers.get("x-internal-secret") ?? "";
  const isAuthorized =
    (serviceRoleKey && authorization === `Bearer ${serviceRoleKey}`)
    || (internalSecret && suppliedSecret === internalSecret);

  if (!isAuthorized) {
    return json({ error: "Unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: "Supabase environment is incomplete" }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const now = new Date();
  const { data: logs, error: logsError } = await supabase
    .from("notification_delivery_logs")
    .select("id,notification_id,event_key,channel,status,attempts,next_attempt_at")
    .eq("channel", "email")
    .in("status", ["pending", "failed"])
    .or(`next_attempt_at.is.null,next_attempt_at.lte.${now.toISOString()}`)
    .limit(100);

  if (logsError) {
    console.error("Delivery queue query failed", logsError.message);
    return json({ error: "Could not load delivery queue" }, 500);
  }

  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const log of logs ?? []) {
    const attempts = Number(log.attempts ?? 0) + 1;
    const { data: notification, error: notificationError } = await supabase
      .from("notifications")
      .select("id,user_id,seller_id,recipient_role,type,title,message,action_url,metadata")
      .eq("id", log.notification_id)
      .maybeSingle();

    if (notificationError || !notification) {
      failed++;
      await markFailed(supabase, log.id, attempts, "Notification record was not found.");
      continue;
    }

    const recipientRole = typeof notification.recipient_role === "string"
      ? notification.recipient_role
      : "";
    let recipients: string[] = [];

    if (recipientRole === "admin") {
      recipients = await getAdminRecipients(supabase);
    } else {
      const userId = notification.user_id ?? notification.seller_id;
      if (!userId) {
        const metadataEmail = typeof notification.metadata === "object"
          && notification.metadata !== null
          ? String((notification.metadata as Record<string, unknown>).customer_email ?? "").trim()
          : "";
        if (validEmail(metadataEmail)) recipients = [metadataEmail];
      } else {
        const { data: preference } = await supabase
          .from("notification_preferences")
          .select("email_enabled")
          .eq("user_id", userId)
          .maybeSingle();

        if (preference?.email_enabled === false) {
          skipped++;
          await markSkipped(supabase, log.id, attempts, "User disabled email notifications.");
          continue;
        }

        const { data: profile } = await supabase
          .from("profiles")
          .select("email")
          .eq("id", userId)
          .maybeSingle();
        let recipient = profile?.email?.trim() ?? "";

        if (!recipient) {
          const { data: authUser } = await supabase.auth.admin.getUserById(userId);
          recipient = authUser?.user?.email?.trim() ?? "";
        }
        if (validEmail(recipient)) recipients = [recipient];
      }
    }

    if (!recipients.length) {
      skipped++;
      await markSkipped(supabase, log.id, attempts, "Notification has no valid recipient.");
      continue;
    }

    const brevoApiKey = Deno.env.get("BREVO_API_KEY");
    const senderEmail = Deno.env.get("BREVO_SENDER_EMAIL") ?? "";
    if (!brevoApiKey || !validEmail(senderEmail)) {
      failed++;
      await markFailed(supabase, log.id, attempts, "Brevo API key or verified sender email is not configured.");
      continue;
    }

    let recipientSuccessCount = 0;
    let lastError = "";
    let lastProviderMessageId: string | null = null;
    for (const recipient of recipients) {
      try {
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
            to: [{ email: recipient }],
            subject: notification.title,
            htmlContent: buildEmail(notification),
            textContent: notification.message ?? notification.title,
          }),
        });

        if (!response.ok) {
          lastError = `Brevo rejected the email: ${(await response.text()).slice(0, 1000)}`;
          failed++;
          continue;
        }

        const providerResult = await response.json().catch(() => ({}));
        sent++;
        recipientSuccessCount++;
        lastProviderMessageId = providerResult.messageId ?? providerResult.message_id ?? null;
      } catch (error) {
        lastError = error instanceof Error ? error.message : "Email delivery failed.";
        failed++;
      }
    }
    if (recipientSuccessCount === recipients.length) {
      await markSent(supabase, log.id, attempts, lastProviderMessageId);
    } else {
      await markFailed(supabase, log.id, attempts, lastError || "Email delivery failed.");
    }
  }

  // Existing Netlify delivery keeps Web Push support and expired subscription cleanup.
  const netlifyDeliveryUrl = Deno.env.get("NOTIFICATION_DELIVERY_URL");
  let pushResult: unknown = null;
  if (!netlifyDeliveryUrl || !internalSecret) {
    pushResult = {
      error: !netlifyDeliveryUrl
        ? "NOTIFICATION_DELIVERY_URL is not configured."
        : "INTERNAL_NOTIFICATION_SECRET is not configured.",
    };
  } else {
    try {
      const pushResponse = await fetch(netlifyDeliveryUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-internal-secret": internalSecret,
        },
      });
      const pushResponseBody = await pushResponse.text();
      let parsedPushResponse: unknown;
      try {
        parsedPushResponse = JSON.parse(pushResponseBody);
      } catch {
        parsedPushResponse = { response: pushResponseBody.slice(0, 1000) };
      }
      pushResult = pushResponse.ok
        ? parsedPushResponse
        : { status: pushResponse.status, error: parsedPushResponse };
    } catch (error) {
      pushResult = { error: error instanceof Error ? error.message : "Push delivery bridge failed." };
    }
  }

  const pushFailed = typeof pushResult === "object"
    && pushResult !== null
    && ("error" in pushResult || Number("failed" in pushResult ? pushResult.failed : 0) > 0);

  return json({
    processed: logs?.length ?? 0,
    email: { sent, failed, skipped },
    push: pushResult,
  }, pushFailed ? 502 : 200);
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function getAdminRecipients(supabase: any): Promise<string[]> {
  const configured = [
    ...(Deno.env.get("ADMIN_NOTIFICATION_EMAILS") ?? "").split(","),
    Deno.env.get("ADMIN_EMAIL") ?? "",
  ].map((email) => email.trim()).filter(validEmail);

  if (configured.length) return [...new Set(configured)];

  const { data: admins, error } = await supabase
    .from("profiles")
    .select("email")
    .eq("role", "admin");
  if (error) {
    console.error("Could not load admin email recipients:", error.message);
    return [];
  }
  return [...new Set((admins ?? [])
    .map((admin: Record<string, unknown>) => String(admin.email ?? "").trim())
    .filter(validEmail))];
}

function validEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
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

function absoluteUrl(path: string | null) {
  const siteUrl = (Deno.env.get("SITE_ORIGIN")
    ?? "https://boutique-piyay.netlify.app").replace(/\/+$/, "");
  if (!path) return `${siteUrl}/dashboard.html`;
  return /^https?:\/\//i.test(path) ? path : `${siteUrl}/${path.replace(/^\/+/, "")}`;
}

function buildEmail(notification: Record<string, unknown>) {
  const actionUrl = absoluteUrl(typeof notification.action_url === "string"
    ? notification.action_url
    : null);
  const logoUrl = `${(Deno.env.get("SITE_ORIGIN")
    ?? "https://boutique-piyay.netlify.app").replace(/\/+$/, "")}/assets/images/logo.png`;
  return `<!doctype html>
  <html><body style="margin:0;padding:24px;background:#f8fafc;font-family:Arial,sans-serif;color:#0f172a">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;margin:auto;background:#fff;border-radius:16px;border:1px solid #e2e8f0">
      <tr><td style="padding:18px 24px;background:#fff7ed;text-align:center"><img src="${escapeHtml(logoUrl)}" alt="Boutique Piyay" width="180" style="display:block;width:180px;height:auto;margin:0 auto;border:0"></td></tr>
      <tr><td style="padding:24px">
        <h1 style="margin:0 0 10px;font-size:22px">${escapeHtml(notification.title)}</h1>
        <p style="line-height:1.6;color:#475569">${escapeHtml(notification.message)}</p>
        <p style="margin:20px 0"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:12px 18px;border-radius:999px;background:#176a59;color:#fff;text-decoration:none;font-weight:bold">Louvri sou Boutique Piyay</a></p>
        <p style="font-size:12px;color:#94a3b8">${escapeHtml(new Date().toLocaleString("fr-FR"))}</p>
      </td></tr>
    </table>
  </body></html>`;
}

async function markSent(supabase: any, id: string, attempts: number, providerMessageId: string | null) {
  await supabase.from("notification_delivery_logs").update({
    status: "sent",
    attempts,
    provider_message_id: providerMessageId,
    error_message: null,
    next_attempt_at: null,
    updated_at: new Date().toISOString(),
  }).eq("id", id);
}

async function markSkipped(supabase: any, id: string, attempts: number, message: string) {
  await supabase.from("notification_delivery_logs").update({
    status: "skipped",
    attempts,
    error_message: message,
    next_attempt_at: null,
    updated_at: new Date().toISOString(),
  }).eq("id", id);
}

async function markFailed(supabase: any, id: string, attempts: number, message: string) {
  const retryMinutes = Math.min(60, Math.pow(2, Math.min(attempts, 6)));
  await supabase.from("notification_delivery_logs").update({
    status: "failed",
    attempts,
    error_message: String(message).slice(0, 2000),
    next_attempt_at: new Date(Date.now() + retryMinutes * 60_000).toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("id", id);
}
