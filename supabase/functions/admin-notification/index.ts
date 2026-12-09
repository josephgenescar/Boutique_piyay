import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-internal-secret",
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
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: "Supabase environment is incomplete" }, 500);
  }

  const serviceSecret = Deno.env.get("INTERNAL_NOTIFICATION_SECRET")
    ?? Deno.env.get("INTERNAL_SECRET")
    ?? "";
  const authorization = request.headers.get("Authorization") ?? "";
  const suppliedSecret = request.headers.get("x-internal-secret") ?? "";
  const isServiceRoleRequest = authorization === `Bearer ${serviceRoleKey}`;
  const isInternalRequest = Boolean(serviceSecret && suppliedSecret === serviceSecret);
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  if (!isServiceRoleRequest && !isInternalRequest) {
    const token = authorization.replace(/^Bearer\s+/i, "").trim();
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!token || !anonKey) {
      return json({ error: "Admin authentication required" }, 401);
    }

    const authClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userResult, error: authError } = await authClient.auth.getUser();
    if (authError || !userResult.user) {
      return json({ error: "Invalid login session" }, 401);
    }
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", userResult.user.id)
      .maybeSingle();
    if (profileError) {
      console.error("Could not verify admin role:", profileError.message);
      return json({ error: "Could not verify account permissions" }, 500);
    }
    if (profile?.role !== "admin") {
      return json({ error: "Administrator access required" }, 403);
    }
  }

  let payload: JsonObject;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const type = typeof payload.type === "string" ? payload.type.trim().slice(0, 80) : "";
  const data = isJsonObject(payload.data) ? payload.data : null;
  if (!type || !data) {
    return json({ error: "A notification type and data object are required" }, 400);
  }

  const { title, message } = createCopy(type, data);
  const eventId = firstString(data.event_id, data.order_id, data.product_id, data.user_id, data.id)
    ?? crypto.randomUUID();
  const eventKey = `admin-notification:${type}:${eventId}`;

  const { data: admins, error: adminsError } = await supabase
    .from("profiles")
    .select("id")
    .eq("role", "admin");
  if (adminsError) {
    console.error("Could not load admin recipients:", adminsError.message);
    return json({ error: "Could not find administrator recipients" }, 500);
  }
  if (!admins?.length) {
    return json({ error: "No administrator accounts are configured" }, 503);
  }

  const { error: historyError } = await supabase.from("admin_notifications").insert({
    type,
    title,
    message,
    data: { ...data, event_key: eventKey },
    event_key: eventKey,
    is_read: false,
  });
  const duplicate = historyError?.code === "23505";
  if (historyError && historyError.code !== "23505") {
    console.error("Could not save admin notification history:", historyError.message);
    return json({ error: "Could not save admin notification" }, 500);
  }

  let created = 0;
  for (const admin of admins) {
    const { data: row, error: notificationError } = await supabase
      .from("notifications")
      .insert({
        user_id: admin.id,
        recipient_role: "admin",
        type,
        title,
        message,
        action_url: "/admin-stats.html",
        order_id: asUuid(data.order_id),
        product_id: asUuid(data.product_id),
        metadata: data,
        data,
        is_read: false,
        read: false,
        event_key: `${eventKey}:${admin.id}`,
      })
      .select("id")
      .maybeSingle();

    if (notificationError?.code === "23505") continue;
    if (notificationError || !row) {
      console.error("Could not save admin in-app notification:", notificationError?.message);
      return json({ error: "Admin history saved, but an in-app notification could not be created" }, 500);
    }

    const { error: deliveryError } = await supabase.from("notification_delivery_logs").insert([
      {
        notification_id: row.id,
        event_key: `${eventKey}:${admin.id}:in_app`,
        channel: "in_app",
        status: "sent",
      },
      {
        notification_id: row.id,
        event_key: `${eventKey}:${admin.id}:email`,
        channel: "email",
        status: "pending",
      },
      {
        notification_id: row.id,
        event_key: `${eventKey}:${admin.id}:push`,
        channel: "push",
        status: "pending",
      },
    ]);
    if (deliveryError) {
      console.error("Could not queue admin notification delivery:", deliveryError.message);
      return json({ error: "In-app notification saved, but delivery could not be queued" }, 500);
    }
    created++;
  }

  return json({ success: true, duplicate, recipients: admins.length, created });
});

function createCopy(type: string, data: JsonObject) {
  const subject = firstString(data.shop_name, data.customer_name, data.full_name, data.title, data.seller_name);
  const titles: Record<string, string> = {
    new_order: "Nouvo kòmand",
    new_seller: "Nouvo vandè",
    new_vendor_registration: "Nouvo enskripsyon machann",
    new_customer_registration: "Nouvo enskripsyon kliyan",
    new_product: "Nouvo pwodwi",
    product_approval_request: "Pwodwi bezwen apwobasyon",
    product_rejected: "Pwodwi rejte",
    order_cancelled: "Kòmand anile",
    withdrawal_request: "Demann retrè",
    subscription_payment: "Peman abònman",
  };
  const title = titles[type] ?? "Nouvo notifikasyon administratè";
  const identifiers = [
    firstString(data.order_group_id, data.order_id) ? `Kòmand ${firstString(data.order_group_id, data.order_id)}` : "",
    firstString(data.product_id) ? `Pwodwi ${firstString(data.product_id)}` : "",
    subject ?? "",
  ].filter(Boolean);
  const message = identifiers.length
    ? `${title}: ${identifiers.join(" — ")}`
    : `${title} sou Boutique Piyay.`;
  return { title, message };
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 500);
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asUuid(value: unknown) {
  if (typeof value !== "string") return null;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
