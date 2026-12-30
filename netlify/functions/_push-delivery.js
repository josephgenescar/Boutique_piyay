const webpush = require("web-push");

function isPushConfigured() {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

function configureWebPush() {
  if (!isPushConfigured()) return false;
  webpush.setVapidDetails(
    process.env.VAPID_CONTACT || "mailto:genescarmike@gmail.com",
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
  return true;
}

async function sendPushToSubscriptions(supabase, subscriptions, payload) {
  if (!configureWebPush()) return { sent: 0, failed: 0, skipped: true };
  const activeSubscriptions = [...new Map(
    (subscriptions || []).filter((subscription) =>
      subscription.endpoint && subscription.p256dh && subscription.auth
    ).map((subscription) => [subscription.endpoint, subscription])
  ).values()];
  const expiredEndpoints = [];
  let sent = 0;
  let failed = 0;
  const serializedPayload = JSON.stringify(payload);

  for (let offset = 0; offset < activeSubscriptions.length; offset += 50) {
    const batch = activeSubscriptions.slice(offset, offset + 50);
    const results = await Promise.allSettled(batch.map((subscription) =>
      webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        },
        serializedPayload,
        { TTL: 86400 }
      )
    ));

    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        sent += 1;
        return;
      }
      failed += 1;
      const status = result.reason?.statusCode;
      if (status === 404 || status === 410) expiredEndpoints.push(batch[index].endpoint);
      else console.error("Web Push delivery failed:", status || result.reason?.message);
    });
  }

  if (expiredEndpoints.length) {
    const { error } = await supabase.from("push_subscriptions")
      .delete().in("endpoint", expiredEndpoints);
    if (error) console.error("Could not remove expired push subscriptions:", error.message);
  }

  return { sent, failed, skipped: false };
}

async function sendPushToUserIds(supabase, userIds, payload) {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length) return { sent: 0, failed: 0, skipped: false };
  const { data: subscriptions, error } = await supabase
    .from("push_subscriptions")
    .select("endpoint,p256dh,auth")
    .in("user_id", ids);
  if (error) throw error;
  if (!subscriptions?.length) {
    return { sent: 0, failed: 0, skipped: false, noSubscriptions: true };
  }
  return sendPushToSubscriptions(supabase, subscriptions, payload);
}

module.exports = { isPushConfigured, sendPushToSubscriptions, sendPushToUserIds };
