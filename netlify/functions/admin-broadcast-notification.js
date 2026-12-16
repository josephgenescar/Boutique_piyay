const ws = require("ws");
const { createClient } = require("@supabase/supabase-js");
const { sendPushToSubscriptions } = require("./_push-delivery");
const { normalizeBroadcast } = require("./_push-validation");

const supabaseUrl = process.env.SUPABASE_URL || "https://letyferfjpxmstohvgcj.supabase.co";
const supabase = process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY, { realtime: { transport: ws } })
  : null;
const configuredSiteOrigin = (process.env.SITE_ORIGIN || "https://boutique-piyay.netlify.app").split(",")[0].trim();
const siteOrigin = new URL(configuredSiteOrigin).origin;
const profileRoles = { clients: "client", sellers: "seller", affiliates: "affiliate", admins: "admin" };

exports.handler = async (event) => {
  const headers = { "Content-Type": "application/json" };
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" }, headers);
  if (!supabase) return respond(500, { error: "Notification service is not configured" }, headers);

  const token = (event.headers.authorization || event.headers.Authorization || "")
    .replace(/^Bearer\s+/i, "").trim();
  if (!token) return respond(401, { error: "Ou dwe konekte kòm admin." }, headers);

  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData?.user) return respond(401, { error: "Sesyon an pa valab." }, headers);
  const { data: profile, error: profileError } = await supabase.from("profiles")
    .select("role").eq("id", authData.user.id).maybeSingle();
  if (profileError) {
    console.error("Could not verify notification administrator:", profileError.message);
    return respond(500, { error: "Pa t ka verifye pèmisyon admin lan." }, headers);
  }
  if (profile?.role !== "admin") return respond(403, { error: "Se admin sèlman ki ka voye mesaj sa a." }, headers);

  let request;
  try {
    request = normalizeBroadcast(JSON.parse(event.body || "{}"), siteOrigin);
  } catch (error) {
    return respond(400, { error: error.message || "Kontni notifikasyon an pa valab." }, headers);
  }

  try {
    const subscriptions = await getAudienceSubscriptions(request.audience);
    const result = await sendPushToSubscriptions(supabase, subscriptions, {
      title: request.title,
      body: request.message,
      type: "admin_broadcast",
      data: { click_url: `${siteOrigin}${request.url}` },
    });

    const { error: logError } = await supabase.from("push_broadcasts").insert({
      created_by: authData.user.id,
      audience: request.audience,
      title: request.title,
      message: request.message,
      click_url: request.url,
      sent_count: result.sent,
      failed_count: result.failed,
    });
    if (logError) console.error("Could not record push broadcast:", logError.message);

    return respond(200, {
      ...result,
      recipients: subscriptions.length,
      message: result.skipped
        ? "VAPID poko konfigire; pa gen notifikasyon ki voye."
        : "Kanpay notifikasyon an fini.",
    }, headers);
  } catch (error) {
    console.error("Admin notification broadcast failed:", error.message || error);
    return respond(500, { error: "Pa t ka voye notifikasyon an. Tanpri eseye ankò." }, headers);
  }
};

async function getAudienceSubscriptions(audience) {
  if (audience === "all") return selectAllRows("push_subscriptions", "endpoint,p256dh,auth", "endpoint");

  const role = profileRoles[audience];
  if (!role) throw new Error("Gwoup moun yo pa valab.");
  const profiles = await selectAllRows("profiles", "id", "id", (query) => query.eq("role", role));
  const ids = profiles.map((profile) => profile.id).filter(Boolean);
  const subscriptions = [];
  for (let offset = 0; offset < ids.length; offset += 500) {
    const userIds = ids.slice(offset, offset + 500);
    for (let pageOffset = 0; ; pageOffset += 1000) {
      const { data, error } = await supabase.from("push_subscriptions")
        .select("endpoint,p256dh,auth")
        .in("user_id", userIds)
        .order("endpoint", { ascending: true })
        .range(pageOffset, pageOffset + 999);
      if (error) throw error;
      subscriptions.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
  }
  return subscriptions;
}

async function selectAllRows(table, columns, orderColumn, applyFilter = (query) => query) {
  const rows = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await applyFilter(
      supabase.from(table).select(columns).order(orderColumn, { ascending: true })
    ).range(offset, offset + pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) return rows;
  }
}

function respond(statusCode, body, headers) {
  return { statusCode, headers, body: JSON.stringify(body) };
}

exports.normalizeBroadcast = normalizeBroadcast;
