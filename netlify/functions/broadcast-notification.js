const ws = require("ws");
const { createClient } = require("@supabase/supabase-js");
const { isPushConfigured, sendPushToSubscriptions } = require("./_push-delivery");

const supabaseUrl = process.env.SUPABASE_URL || "https://letyferfjpxmstohvgcj.supabase.co";
const supabase = process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY, { realtime: { transport: ws } })
  : null;

exports.handler = async (event) => {
  const headers = { "Content-Type": "application/json" };
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" }, headers);
  if (!supabase) return respond(500, { error: "Notification service is not configured" }, headers);

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return respond(400, { error: "Invalid JSON" }, headers);
  }

  const type = body.type;
  const productId = body.data?.product_id;
  if (type !== "new_product" || !/^[0-9a-f-]{36}$/i.test(String(productId || ""))) {
    return respond(400, { error: "A valid product notification is required" }, headers);
  }

  const token = (event.headers.authorization || event.headers.Authorization || "")
    .replace(/^Bearer\s+/i, "").trim();
  if (!token) return respond(401, { error: "Unauthorized" }, headers);
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData?.user) return respond(401, { error: "Invalid login session" }, headers);

  try {
    const { data: product, error: productError } = await supabase.from("user_products")
      .select("id,title,category,price,seller_id,is_approved")
      .eq("id", productId)
      .maybeSingle();
    if (productError) throw productError;
    if (!product || product.seller_id !== authData.user.id) {
      return respond(404, { error: "Pwodwi sa a pa jwenn." }, headers);
    }
    if (product.is_approved !== true) {
      return respond(409, { error: "Pwodwi a poko pibliye; pa gen notifikasyon ki voye." }, headers);
    }
    if (!isPushConfigured()) {
      return respond(503, { error: "VAPID poko konfigire." }, headers);
    }

    const { error: eventError } = await supabase.from("push_product_events").insert({
      product_id: product.id,
      event_type: "new_product",
      seller_id: authData.user.id,
    });
    if (eventError?.code === "23505") {
      return respond(200, { sent: 0, failed: 0, skipped: true, message: "Notifikasyon pwodwi sa a te deja voye." }, headers);
    }
    if (eventError) throw eventError;

    const subscriptions = await getAllSubscriptions();

    const result = await sendPushToSubscriptions(supabase, subscriptions, {
      ...buildNewProductPush(product),
      type,
      data: { click_url: `https://boutiquepiyay.com/pwodwi-machann.html?id=${product.id}` },
    });
    if (result.skipped) return respond(503, { ...result, message: "VAPID poko konfigire." }, headers);
    return respond(200, { ...result, recipients: subscriptions?.length || 0 }, headers);
  } catch (error) {
    console.error("Product notification failed:", error.message || error);
    return respond(500, { error: "Pa t ka voye notifikasyon pwodwi a." }, headers);
  }
};

function buildNewProductPush(product) {
  const productTitle = cleanNotificationText(product.title, 72) || "Yon nouvo pwodwi";
  const category = cleanNotificationText(product.category, 32);
  const hasPrice = product.price !== null
    && product.price !== undefined
    && String(product.price).trim() !== "";
  const numericPrice = hasPrice ? Number(product.price) : Number.NaN;
  const price = Number.isFinite(numericPrice) && numericPrice >= 0
    ? `${new Intl.NumberFormat("fr-HT", { maximumFractionDigits: 2 }).format(numericPrice)} HTG`
    : "";
  const details = [productTitle, category, price].filter(Boolean).join(" • ");

  return {
    title: "Nouvo pwodwi disponib",
    body: `${details}. Dekouvri l kounye a!`,
  };
}

function cleanNotificationText(value, maxLength) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength)
    .trim();
}

async function getAllSubscriptions() {
  const subscriptions = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from("push_subscriptions")
      .select("endpoint,p256dh,auth")
      .order("endpoint", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    subscriptions.push(...(data || []));
    if (!data || data.length < pageSize) return subscriptions;
  }
}

function respond(statusCode, body, headers) {
  return { statusCode, headers, body: JSON.stringify(body) };
}

exports.buildNewProductPush = buildNewProductPush;
