const ws = require("ws");
const { createClient } = require("@supabase/supabase-js");
const { sendPushToSubscriptions, sendPushToUserIds } = require("./_push-delivery");

const supabaseUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = supabaseUrl && serviceKey
  ? createClient(supabaseUrl, serviceKey, { realtime: { transport: ws } })
  : null;

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" });
  const secret = event.headers["x-internal-secret"] || event.headers["X-Internal-Secret"];
  if (!process.env.INTERNAL_SECRET || secret !== process.env.INTERNAL_SECRET) {
    return respond(401, { error: "Unauthorized" });
  }
  if (!supabase) return respond(500, { error: "Supabase is not configured" });

  const { data: logs, error } = await supabase
    .from("notification_delivery_logs")
    .select("id,notification_id,event_key,channel,status,attempts,next_attempt_at")
    .in("status", ["pending", "failed"])
    .or("next_attempt_at.is.null,next_attempt_at.lte." + new Date().toISOString())
    .eq("channel", "push")
    .limit(100);

  if (error) return respond(500, { error: "Could not load delivery queue" });

  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const log of logs || []) {
    const attempts = Number(log.attempts || 0) + 1;
    const { data: notification, error: notificationError } = await supabase
      .from("notifications")
      .select("id,user_id,seller_id,recipient_role,type,title,message,action_url,order_id,product_id,metadata")
      .eq("id", log.notification_id)
      .maybeSingle();
    if (notificationError || !notification) {
      failed += 1;
      await markFailed(log.id, attempts, "Notification record was not found.");
      continue;
    }

    const publicSubscribers = notification.recipient_role === "public_subscribers";
    const userId = notification.user_id || notification.seller_id;
    if (!publicSubscribers && !userId) {
      skipped += 1;
      await markSkipped(log.id, attempts, "Notification has no recipient.");
      continue;
    }

    if (log.channel !== "push") {
      skipped += 1;
      await markSkipped(log.id, attempts, "This function only delivers push notifications.");
      continue;
    }

    try {
      const payload = {
        title: notification.title,
        body: notification.message || "",
        type: notification.type,
        data: {
          notification_id: notification.id,
          click_url: absoluteUrl(notification.action_url)
        }
      };
      if (publicSubscribers) {
        const subscriptions = await getPublicPushSubscriptions(supabase);
        if (!subscriptions.length) {
          skipped += 1;
          await markSkipped(log.id, attempts, "There are no active public push subscriptions.");
          continue;
        }
        const result = await sendPushToSubscriptions(supabase, subscriptions, payload);
        if (result.skipped) {
          skipped += 1;
          await markSkipped(log.id, attempts, "VAPID is not configured.");
        } else if (result.failed > 0) {
          failed += 1;
          await markFailed(log.id, attempts, "Some public push subscriptions could not be reached.");
        } else if (result.sent > 0) {
          sent += 1;
          await markSent(log.id, attempts);
        } else {
          failed += 1;
          await markFailed(log.id, attempts, "No public push subscription accepted the notification.");
        }
        continue;
      }

      const { data: preference } = await supabase
        .from("notification_preferences")
        .select("push_enabled")
        .eq("user_id", userId)
        .maybeSingle();

      if (preference?.push_enabled === false) {
        skipped += 1;
        await markSkipped(log.id, attempts, "User disabled push notifications.");
        continue;
      }

      const result = await sendPushToUserIds(supabase, [userId], payload);
      if (result.sent > 0) {
        sent += 1;
        await markSent(log.id, attempts);
      } else if (result.noSubscriptions) {
        skipped += 1;
        await markSkipped(log.id, attempts, "User has no active push subscription.");
      } else if (result.skipped) {
        skipped += 1;
        await markSkipped(log.id, attempts, "VAPID is not configured.");
      } else {
        failed += 1;
        await markFailed(log.id, attempts, "No active push subscription or delivery failed.");
      }
    } catch (error) {
      failed += 1;
      await markFailed(log.id, attempts, error.message || "Push delivery failed.");
    }
  }

  return respond(200, { processed: (logs || []).length, sent, failed, skipped });

  async function markSent(id, attempts, providerMessageId = null) {
    await supabase.from("notification_delivery_logs").update({
      status: "sent",
      attempts,
      provider_message_id: providerMessageId,
      error_message: null,
      next_attempt_at: null,
      updated_at: new Date().toISOString()
    }).eq("id", id);
  }

  async function markSkipped(id, attempts, message) {
    await supabase.from("notification_delivery_logs").update({
      status: "skipped",
      attempts,
      error_message: message,
      next_attempt_at: null,
      updated_at: new Date().toISOString()
    }).eq("id", id);
  }

  async function markFailed(id, attempts, message) {
    const retryDelayMinutes = Math.min(60, Math.pow(2, Math.min(attempts, 6)));
    await supabase.from("notification_delivery_logs").update({
      status: "failed",
      attempts,
      error_message: String(message || "Delivery failed").slice(0, 2000),
      next_attempt_at: new Date(Date.now() + retryDelayMinutes * 60000).toISOString(),
      updated_at: new Date().toISOString()
    }).eq("id", id);
  }
};

function absoluteUrl(path) {
  const siteUrl = (process.env.URL || "https://boutiquepiyay.com").replace(/\/+$/, "");
  if (!path) return siteUrl + "/dashboard.html";
  return /^https?:\/\//i.test(path) ? path : siteUrl + "/" + path.replace(/^\/+/, "");
}

function respond(statusCode, body) {
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

async function getPublicPushSubscriptions(client) {
  const pageSize = 500;
  const subscriptions = [];

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client
      .from("push_subscriptions")
      .select("user_id,endpoint,p256dh,auth")
      .order("endpoint", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    subscriptions.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }

  const userIds = [...new Set(subscriptions.map((subscription) => subscription.user_id).filter(Boolean))];
  const disabledUserIds = new Set();
  for (let offset = 0; offset < userIds.length; offset += pageSize) {
    const userIdBatch = userIds.slice(offset, offset + pageSize);
    const { data, error } = await client
      .from("notification_preferences")
      .select("user_id,push_enabled")
      .in("user_id", userIdBatch);
    if (error) throw error;
    for (const preference of data || []) {
      if (preference.push_enabled === false) disabledUserIds.add(preference.user_id);
    }
  }

  return subscriptions.filter((subscription) =>
    !subscription.user_id || !disabledUserIds.has(subscription.user_id)
  );
}

exports.getPublicPushSubscriptions = getPublicPushSubscriptions;
