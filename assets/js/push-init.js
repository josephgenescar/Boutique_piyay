const PUSH_REGISTRATION_URL = "/.netlify/functions/push-registration";
const VAPID_KEY_URL = "/.netlify/functions/vapid-public";
const PUSH_TEST_URL = "/.netlify/functions/admin-test-push";
const PUSH_SUPABASE_URL = "https://letyferfjpxmstohvgcj.supabase.co";
const PUSH_SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJsZXR5ZmVyZmpweG1zdG9odmdjaiIsInJvbGUiOiJhbm9uIiwiaWF0IjoxNzc0MjI3MDAyLCJleHAiOjIwODk4MDMwMDJ9.Y5BVX8ewoEyiVfyy5AZRNXdn-phbhBWqwfYuWmSBjKg";
let fallbackPushClient = null;
const pushText = (key, fallback, values = {}) => {
  const message = window.t ? window.t(`notifications_center.${key}`, fallback) : fallback;
  return Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    message
  );
};

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  return new Uint8Array([...rawData].map((char) => char.charCodeAt(0)));
}

function getPushClient() {
  if (window.supabaseMain?.auth) return window.supabaseMain;
  if (window.supabaseAuth?.auth) return window.supabaseAuth;
  if (!fallbackPushClient && window.supabase?.createClient) {
    fallbackPushClient = window.supabase.createClient(PUSH_SUPABASE_URL, PUSH_SUPABASE_ANON_KEY);
  }
  return fallbackPushClient;
}

function setPushStatus(message) {
  for (const id of ["push-status", "notification-push-status"]) {
    const status = document.getElementById(id);
    if (status) status.textContent = message;
  }
}

async function savePushSubscription(subscription, method = "POST") {
  const client = getPushClient();
  const { data, error } = client?.auth ? await client.auth.getSession() : { data: null, error: null };
  if (error) throw error;

  const token = data?.session?.access_token;
  const response = await fetch(PUSH_REGISTRATION_URL, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ subscription: subscription.toJSON() }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || pushText("registration_error", "Notification registration failed ({status}).", { status: response.status }));
  }
}

async function getPushRegistration() {
  const registration = await navigator.serviceWorker.register("/sw.js", {
    scope: "/",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;
  return registration;
}

async function syncPushSubscription() {
  const registration = await getPushRegistration();
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) await savePushSubscription(subscription);
}

async function refreshPushButton() {
  const button = document.getElementById("notif-bell-btn");
  const icon = document.getElementById("bell-icon");
  if (!button || !icon) return;
  icon.textContent = "🔔";

  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    button.hidden = false;
    button.title = pushText("open", "Open notifications");
    button.setAttribute("aria-label", button.title);
    const pushToggle = document.getElementById("notification-push-toggle");
    if (pushToggle) pushToggle.hidden = true;
    setPushStatus(pushText("push_unsupported", "This browser does not support push notifications."));
    return;
  }

  button.hidden = false;
  const pushToggle = document.getElementById("notification-push-toggle");
  if (pushToggle) pushToggle.hidden = false;
  try {
    const registration = await getPushRegistration();
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) await savePushSubscription(subscription);
    const active = Boolean(subscription);
    button.setAttribute("aria-pressed", String(active));
    button.title = active
      ? pushText("push_active_toggle", "Notifications are on — click to turn them off")
      : pushText("push_activate_device", "Turn on notifications for this device");
    button.setAttribute("aria-label", button.title);
    if (pushToggle) {
      pushToggle.textContent = active ? pushText("deactivate", "Deactivate") : pushText("activate", "Activate");
      pushToggle.classList.toggle("on", active);
    }
    if (Notification.permission === "denied") {
      button.title = pushText("push_blocked_title", "Notifications are blocked in browser settings");
      button.setAttribute("aria-label", button.title);
      setPushStatus(pushText("permission_blocked", "Permission is blocked. Allow notifications in your site or browser settings, then reload the page."));
    } else if (Notification.permission === "default") {
      setPushStatus(pushText("permission_not_requested", "Permission has not been requested. Click Activate to allow the browser to ask."));
    } else if (active) {
      setPushStatus(pushText("push_active_device", "Push notifications are active on this device."));
    } else {
      setPushStatus(pushText("permission_granted_not_subscribed", "Permission is granted, but this device is not subscribed to push notifications."));
    }
  } catch (error) {
    console.warn("Push setup failed:", error);
    button.title = pushText("push_setup_error", "Could not set up notifications");
    button.setAttribute("aria-label", button.title);
    setPushStatus(pushText("push_check_error", "Could not check push notifications. Check your connection and reload the page."));
  }
}

async function togglePushNotifications() {
  const button = document.getElementById("notif-bell-btn");
  if (!button || button.disabled) return;
  button.disabled = true;
  setPushStatus("");
  try {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      throw new Error(pushText("push_unsupported", "This browser does not support push notifications."));
    }
    const isIosDevice = /iphone|ipad|ipod/i.test(navigator.userAgent)
      || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches
      || navigator.standalone === true;
    if (isIosDevice && !isStandalone) {
      throw new Error(pushText("ios_install_required", "On iPhone or iPad, add Boutique Piyay to your Home Screen and open the installed app before enabling push notifications."));
    }

    const registrationPromise = getPushRegistration();
    const permissionRequest = Notification.permission === "default"
      ? Notification.requestPermission()
      : Promise.resolve(Notification.permission);
    const client = getPushClient();
    const { data: sessionData } = client?.auth
      ? await client.auth.getSession()
      : { data: null };
    if (!sessionData?.session) {
      const redirect = window.location.pathname + window.location.search;
      window.location.href = `/login.html?redirect=${encodeURIComponent(redirect)}`;
      return;
    }

    const registration = await registrationPromise;
    const existing = await registration.pushManager.getSubscription();
    if (existing) {
      if (!window.confirm(pushText("confirm_disable_device", "Do you want to stop receiving notifications on this device?"))) return;
      await savePushSubscription(existing, "DELETE");
      await existing.unsubscribe();
      setPushStatus(pushText("push_disabled_device", "Notifications are off on this device."));
      return;
    }

    if (Notification.permission === "denied") {
      throw new Error(pushText("permission_blocked_short", "Notifications are blocked. Change this site's permission in your browser settings."));
    }
    const permission = await permissionRequest;
    if (permission !== "granted") throw new Error(pushText("permission_denied", "You did not grant permission for notifications."));

    const keyResponse = await fetch(VAPID_KEY_URL);
    if (!keyResponse.ok) throw new Error(pushText("vapid_not_configured", "Notification keys are not configured on the server yet."));
    const { publicKey } = await keyResponse.json();
    if (!publicKey) throw new Error(pushText("vapid_missing", "The server did not return the public notification key."));

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
    const { error: preferenceError } = await client.from("notification_preferences").upsert({
      user_id: sessionData.session.user.id,
      push_enabled: true,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });
    if (preferenceError) throw preferenceError;
    await savePushSubscription(subscription);
    setPushStatus(pushText("push_enabled_device", "Notifications are on for this device."));
  } catch (error) {
    console.error("Push subscription update failed:", error);
    setPushStatus(error.message || pushText("push_enable_error", "Could not enable notifications."));
    window.alert(error.message || pushText("push_enable_error", "Could not enable notifications."));
  } finally {
    button.disabled = false;
    await refreshPushButton();
  }
}

async function testPushNotification() {
  const button = document.getElementById("notification-push-test");
  try {
    if (!("serviceWorker" in navigator) || !("Notification" in window)) {
      throw new Error(pushText("push_unsupported", "This browser does not support push notifications."));
    }
    if (Notification.permission !== "granted") {
      throw new Error(Notification.permission === "denied"
        ? pushText("permission_blocked_short", "Notifications are blocked. Change this site's permission in your browser settings.")
        : pushText("permission_activate_first", "Click Activate first to allow notifications."));
    }
    const client = getPushClient();
    const { data, error } = client?.auth ? await client.auth.getSession() : { data: null, error: null };
    if (error) throw error;
    const token = data?.session?.access_token;
    if (!token) throw new Error(pushText("test_login_required", "Sign in as an administrator to send a server push test."));

    if (button) button.disabled = true;
    setPushStatus(pushText("test_sending", "Sending a real push notification from the server..."));
    const response = await fetch(PUSH_TEST_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const errorKeys = {
        ADMIN_LOGIN_REQUIRED: "test_admin_required",
        VAPID_NOT_CONFIGURED: "test_vapid_not_configured",
        NO_PUSH_SUBSCRIPTION: "test_no_subscription",
        PUSH_DELIVERY_FAILED: "test_delivery_failed",
        PUSH_TEST_FAILED: "test_error",
      };
      const key = errorKeys[result.code];
      throw new Error(key
        ? pushText(key, "Could not send the test notification.")
        : result.error || pushText("test_error", "Could not send the test notification."));
    }
    const messageKey = result.failed > 0 ? "test_partial" : "test_sent";
    setPushStatus(pushText(messageKey, "The push service accepted the notification for {sent} device(s). Delivery and sound depend on the device, browser, and notification settings.", {
      sent: result.sent,
      failed: result.failed,
    }));
  } catch (error) {
    console.error("Push test failed:", error);
    setPushStatus(error.message || pushText("test_error", "Could not send the test notification."));
  } finally {
    if (button) button.disabled = false;
  }
}

window.addEventListener("load", () => {
  refreshPushButton();
  const auth = getPushClient()?.auth;
  auth?.onAuthStateChange((event, session) => {
    window.setTimeout(() => {
      syncPushSubscription().catch((error) => {
        console.warn("Could not sync push subscription with the current account:", error);
      });
      if (event === "SIGNED_IN" && session) addPushActivationPrompt();
      window.addEventListener("bp:translations-loaded", () => {
        refreshPushButton();
      });
    }, 0);
  });
});

window.PiyayPush = {
  toggle: togglePushNotifications,
  refresh: refreshPushButton,
  testNotification: testPushNotification,
};

function addPushActivationPrompt() {
  if (document.getElementById("piyay-push-prompt")) return;
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;
  if (Notification.permission === "denied") return;

  const dismissedUntil = Number(localStorage.getItem("piyay_push_prompt_dismissed_until") || 0);
  if (dismissedUntil > Date.now()) return;

  const client = getPushClient();
  if (!client?.auth) return;
  client.auth.getSession().then(({ data, error }) => {
    if (error || !data?.session || Notification.permission !== "default") return;
    renderPushActivationPrompt();
  }).catch((error) => console.warn("Could not check notification prompt session:", error));
}

function renderPushActivationPrompt() {
  if (document.getElementById("piyay-push-prompt")) return;
  const prompt = document.createElement("aside");
  prompt.id = "piyay-push-prompt";
  prompt.className = "piyay-push-prompt";
  prompt.setAttribute("role", "dialog");
  prompt.setAttribute("aria-label", pushText("prompt_title", "Turn on notifications"));
  prompt.setAttribute("data-i18n-attr", "aria-label:notifications_center.prompt_title");
  prompt.innerHTML = `
    <button type="button" class="piyay-push-prompt-close" aria-label="${pushText("close", "Close")}" data-i18n-attr="aria-label:notifications_center.close">×</button>
    <div class="piyay-push-prompt-mark" aria-hidden="true">🔔</div>
    <div class="piyay-push-prompt-copy">
      <strong data-i18n="notifications_center.prompt_title">${pushText("prompt_title", "Turn on notifications")}</strong>
      <span data-i18n="notifications_center.prompt_description">${pushText("prompt_description", "Get order updates, product news, and account messages.")}</span>
    </div>
    <button type="button" class="piyay-push-prompt-enable" data-i18n="notifications_center.activate_now">
      ${pushText("activate_now", "Turn on now")}
    </button>
  `;

  const style = document.createElement("style");
  style.textContent = `
    .piyay-push-prompt {
      position: fixed; right: 20px; bottom: 20px; z-index: 9996;
      display: grid; grid-template-columns: 46px minmax(0, 1fr) auto;
      align-items: center; gap: 12px;
      width: min(520px, calc(100vw - 40px));
      padding: 14px 46px 14px 14px;
      border: 1px solid #cbd5e1; border-radius: 16px;
      background: #fff; color: #0f172a;
      box-shadow: 0 18px 50px rgba(15,23,42,.22);
    }
    .piyay-push-prompt-mark {
      width: 46px; height: 46px; display: grid; place-items: center;
      border-radius: 12px; background: #fff1f2; font-size: 22px;
    }
    .piyay-push-prompt-copy { display: grid; gap: 3px; min-width: 0; }
    .piyay-push-prompt-copy strong { font-size: 14px; }
    .piyay-push-prompt-copy span { color: #64748b; font-size: 12px; line-height: 1.35; }
    .piyay-push-prompt-enable {
      min-height: 42px; border: 0; border-radius: 10px; padding: 10px 14px;
      background: #ef4444; color: #fff; font: inherit; font-weight: 850; cursor: pointer;
    }
    .piyay-push-prompt-close {
      position: absolute; top: 8px; right: 8px;
      width: 32px; height: 32px; border: 0; border-radius: 50%;
      background: #f1f5f9; color: #475569; font-size: 20px; cursor: pointer;
    }
    @media (max-width: 620px) {
      .piyay-push-prompt {
        left: 12px; right: 12px; bottom: 12px;
        width: auto; grid-template-columns: 42px minmax(0, 1fr);
      }
      .piyay-push-prompt-mark { width: 42px; height: 42px; }
      .piyay-push-prompt-enable {
        grid-column: 1 / -1; width: 100%;
      }
    }
  `;
  document.head.appendChild(style);
  document.body.appendChild(prompt);

  prompt.querySelector(".piyay-push-prompt-close")?.addEventListener("click", () => {
    localStorage.setItem("piyay_push_prompt_dismissed_until", String(Date.now() + 7 * 24 * 60 * 60 * 1000));
    prompt.remove();
  });
  prompt.querySelector(".piyay-push-prompt-enable")?.addEventListener("click", () => {
    prompt.remove();
    togglePushNotifications();
  });
}

window.addEventListener("load", () => {
  window.setTimeout(() => {
    if (!("Notification" in window) || Notification.permission === "granted" || Notification.permission === "denied") {
      refreshPushButton();
      return;
    }
    addPushActivationPrompt();
  }, 1500);
});
