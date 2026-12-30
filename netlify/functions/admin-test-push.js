const ws = require("ws");
const { createClient } = require("@supabase/supabase-js");
const { isPushConfigured, sendPushToUserIds } = require("./_push-delivery");

const supabaseUrl = process.env.SUPABASE_URL || "https://letyferfjpxmstohvgcj.supabase.co";
const supabase = process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY, { realtime: { transport: ws } })
  : null;

exports.handler = createAdminTestPushHandler({
  supabase,
  isPushConfigured,
  sendPushToUserIds,
});

function createAdminTestPushHandler({ supabase, isPushConfigured, sendPushToUserIds }) {
  return async (event) => {
    const headers = { "Content-Type": "application/json" };
    if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" }, headers);
    if (!supabase) return respond(500, { code: "PUSH_TEST_FAILED" }, headers);

    const token = (event.headers?.authorization || event.headers?.Authorization || "")
      .replace(/^Bearer\s+/i, "").trim();
    if (!token) return respond(401, { code: "ADMIN_LOGIN_REQUIRED" }, headers);

    try {
      const { data: authData, error: authError } = await supabase.auth.getUser(token);
      if (authError || !authData?.user) return respond(401, { code: "ADMIN_LOGIN_REQUIRED" }, headers);

      const { data: profile, error: profileError } = await supabase.from("profiles")
        .select("role")
        .eq("id", authData.user.id)
        .maybeSingle();
      if (profileError) throw profileError;
      if (profile?.role !== "admin") return respond(403, { code: "ADMIN_LOGIN_REQUIRED" }, headers);
      if (!isPushConfigured()) {
        return respond(503, { code: "VAPID_NOT_CONFIGURED" }, headers);
      }

      const { data: subscriptions, error: subscriptionsError } = await supabase.from("push_subscriptions")
        .select("endpoint")
        .eq("user_id", authData.user.id);
      if (subscriptionsError) throw subscriptionsError;
      if (!subscriptions?.length) {
        return respond(409, { code: "NO_PUSH_SUBSCRIPTION" }, headers);
      }

      const result = await sendPushToUserIds(supabase, [authData.user.id], {
        title: "Boutique Piyay — notifikasyon tès",
        body: "Push sèvè a voye notifikasyon tès sa a sou aparèy admin ou.",
        type: "push_test",
        data: { click_url: "/admin-stats.html" },
      });
      if (result.sent === 0) {
        return respond(502, {
          code: "PUSH_DELIVERY_FAILED",
          ...result,
        }, headers);
      }
      return respond(200, result, headers);
    } catch (error) {
      console.error("Admin push test failed:", error.message || error);
      return respond(500, { code: "PUSH_TEST_FAILED" }, headers);
    }
  };
}

function respond(statusCode, body, headers) {
  return { statusCode, headers, body: JSON.stringify(body) };
}

exports.createAdminTestPushHandler = createAdminTestPushHandler;
