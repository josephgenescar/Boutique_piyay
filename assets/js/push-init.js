const PUSH_REGISTRATION_URL = "/.netlify/functions/push-registration";
const VAPID_KEY_URL = "/.netlify/functions/vapid-public";
const PUSH_TEST_URL = "/.netlify/functions/admin-test-push";
const PUSH_SUPABASE_URL = "https://letyferfjpxmstohvgcj.supabase.co";
const PUSH_SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJsZXR5ZmVyZmpweG1zdG9odmdjaiIsInJvbGUiOiJhbm9uIiwiaWF0IjoxNzc0MjI3MDAyLCJleHAiOjIwODk4MDMwMDJ9.Y5BVX8ewoEyiVfyy5AZRNXdn-phbhBWqwfYuWmSBjKg";
let fallbackPushClient = null;
let pushUserSignedIn = false;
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

function setFloatingPushStatus(message) {
  const floatingStatus = document.getElementById("piyay-push-floating-status");
  if (floatingStatus) floatingStatus.textContent = message;
}

function ensureFloatingPushButton() {
  if (document.getElementById("piyay-push-floating")) return;
  const style = document.createElement("style");
  style.id = "piyay-push-floating-styles";
  style.textContent = `
    #piyay-push-floating[hidden] { display: none !important; }
    #piyay-push-floating {
      position: fixed; left: 16px; bottom: 18px; z-index: 9996;
      width: min(290px, calc(100vw - 104px));
    }
    #piyay-push-enable {
      display: flex; width: 100%; align-items: center; gap: 11px;
      min-height: 58px; padding: 10px 15px; border: 0; border-radius: 16px;
      background: linear-gradient(120deg, #f04438, #d92d20); color: #fff;
      box-shadow: 0 8px 26px rgba(127, 29, 29, .28);
      cursor: pointer; text-align: left; font: inherit;
    }
    #piyay-push-enable:hover { filter: brightness(1.06); transform: translateY(-1px); }
    #piyay-push-enable:focus-visible { outline: 3px solid #0f172a; outline-offset: 3px; }
    #piyay-push-enable:disabled { cursor: wait; opacity: .75; }
    .piyay-push-floating-icon {
      display: grid; width: 38px; height: 38px; flex: 0 0 38px;
      place-items: center; border-radius: 12px; background: rgba(255,255,255,.18);
      font-size: 21px;
    }
    .piyay-push-floating-copy { display: grid; gap: 2px; min-width: 0; }
    .piyay-push-floating-copy strong { font-size: 13px; line-height: 1.2; }
    .piyay-push-floating-copy small { font-size: 10px; line-height: 1.3; opacity: .9; }
    #piyay-push-floating-status {
      display: block; margin: 0 8px 6px; padding: 7px 10px;
      border-radius: 9px; background: #fff; color: #334155;
      box-shadow: 0 3px 12px rgba(15,23,42,.16); font-size: 11px; line-height: 1.35;
    }
    #piyay-push-floating-status:empty { display: none; }
    @media (max-width: 480px) {
      #piyay-push-floating { left: 10px; bottom: 12px; width: min(270px, calc(100vw - 96px)); }
      #piyay-push-enable { min-height: 54px; gap: 8px; padding: 8px 10px; }
      .piyay-push-floating-icon { width: 34px; height: 34px; flex-basis: 34px; }
      .piyay-push-floating-copy strong { font-size: 12px; }
      .piyay-push-floating-copy small { font-size: 9px; }
    }
    @media (prefers-reduced-motion: reduce) {
      #piyay-push-enable { transition: none; }
      #piyay-push-enable:hover { transform: none; }
    }
  `;
  document.head.appendChild(style);

  const container = document.createElement("aside");
  container.id = "piyay-push-floating";
  container.hidden = true;
  container.innerHTML = `
    <span id="piyay-push-floating-status" role="status" aria-live="polite"></span>
    <button id="piyay-push-enable" type="button">
      <span class="piyay-push-floating-icon" aria-hidden="true">🔔</span>
      <span class="piyay-push-floating-copy">
        <strong data-i18n="notifications_center.activate_now">${pushText("activate_now", "Aktive notifikasyon yo")}</strong>
        <small data-i18n="notifications_center.prompt_description">${pushText("prompt_description", "Resevwa nouvèl sou kòmand, peman ak pwodwi.")}</small>
      </span>
    </button>
  `;
  document.body.appendChild(container);
  container.querySelector("#piyay-push-enable")?.addEventListener("click", () => {
    togglePushNotifications(true);
  });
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
  ensureFloatingPushButton();
  const button = document.getElementById("notif-bell-btn");
  const icon = document.getElementById("bell-icon");
  if (icon) icon.textContent = "🔔";
  const floatingButton = document.getElementById("piyay-push-enable");
  if (floatingButton) {
    const title = floatingButton.querySelector("strong");
    const description = floatingButton.querySelector("small");
    if (title) title.textContent = pushText("activate_now", "Aktive notifikasyon yo");
    if (description) description.textContent = pushText("prompt_description", "Resevwa nouvèl sou kòmand, peman ak pwodwi.");
  }

  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    if (button) {
      button.hidden = true;
      button.title = pushText("open", "Open notifications");
      button.setAttribute("aria-label", button.title);
    }
    document.getElementById("piyay-push-floating").hidden = true;
    const pushToggle = document.getElementById("notification-push-toggle");
    if (pushToggle) pushToggle.hidden = true;
    setPushStatus(pushText("push_unsupported", "This browser does not support push notifications."));
    return;
  }

  const pushToggle = document.getElementById("notification-push-toggle");
  if (pushToggle) pushToggle.hidden = false;
  let signedIn = false;
  try {
    const client = getPushClient();
    const { data: sessionData, error: sessionError } = client?.auth
      ? await client.auth.getSession()
      : { data: null, error: null };
    if (sessionError) throw sessionError;
    signedIn = Boolean(sessionData?.session);
    pushUserSignedIn = signedIn;
    const registration = await getPushRegistration();
    const subscription = await registration.pushManager.getSubscription();
    if (subscription && signedIn) await savePushSubscription(subscription);
    const active = Boolean(subscription && signedIn);
    if (button) {
      button.hidden = !signedIn;
      button.setAttribute("aria-pressed", String(active));
      button.title = active
        ? pushText("push_active_toggle", "Notifications are on — click to turn them off")
        : pushText("push_activate_device", "Turn on notifications for this device");
      button.setAttribute("aria-label", button.title);
    }
    document.getElementById("piyay-push-floating").hidden =
      active || Notification.permission === "denied";
    if (pushToggle) {
      pushToggle.textContent = active ? pushText("deactivate", "Deactivate") : pushText("activate", "Activate");
      pushToggle.classList.toggle("on", active);
    }
    if (Notification.permission === "denied") {
      if (button) {
        button.title = pushText("push_blocked_title", "Notifications are blocked in browser settings");
        button.setAttribute("aria-label", button.title);
      }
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
    if (button) {
      button.hidden = !signedIn;
      button.title = pushText("push_setup_error", "Could not set up notifications");
      button.setAttribute("aria-label", button.title);
    }
    document.getElementById("piyay-push-floating").hidden = Notification.permission === "denied";
    setPushStatus(pushText("push_check_error", "Could not check push notifications. Check your connection and reload the page."));
  }
}

async function togglePushNotifications(activationOnly = false) {
  const button = document.getElementById(activationOnly ? "piyay-push-enable" : "notif-bell-btn");
  if (!button || button.disabled) return;
  if (activationOnly && !pushUserSignedIn) {
    const redirect = window.location.pathname + window.location.search;
    window.location.href = `/login.html?redirect=${encodeURIComponent(redirect)}`;
    return;
  }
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
      if (activationOnly) {
        const { error: preferenceError } = await client.from("notification_preferences").upsert({
          user_id: sessionData.session.user.id,
          push_enabled: true,
          updated_at: new Date().toISOString(),
        }, { onConflict: "user_id" });
        if (preferenceError) throw preferenceError;
        await savePushSubscription(existing);
        setPushStatus(pushText("push_enabled_device", "Notifications are on for this device."));
        return;
      }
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
    if (activationOnly) setFloatingPushStatus(error.message || pushText("push_enable_error", "Could not enable notifications."));
    else window.alert(error.message || pushText("push_enable_error", "Could not enable notifications."));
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
  ensureFloatingPushButton();
  refreshPushButton();
  const auth = getPushClient()?.auth;
  auth?.onAuthStateChange((event, session) => {
    window.setTimeout(() => {
      pushUserSignedIn = Boolean(session);
      if (event === "SIGNED_IN" && session) {
        syncPushSubscription().catch((error) => {
          console.warn("Could not sync push subscription with the current account:", error);
        });
      }
      refreshPushButton();
    }, 0);
  });
});

window.PiyayPush = {
  toggle: togglePushNotifications,
  refresh: refreshPushButton,
  testNotification: testPushNotification,
};
window.addEventListener("bp:translations-loaded", () => {
  refreshPushButton();
});
