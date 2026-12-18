const PUSH_REGISTRATION_URL = "/.netlify/functions/push-registration";
const VAPID_KEY_URL = "/.netlify/functions/vapid-public";
const PUSH_SUPABASE_URL = "https://letyferfjpxmstohvgcj.supabase.co";
const PUSH_SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJsZXR5ZmVyZmpweG1zdG9odmdjaiIsInJvbGUiOiJhbm9uIiwiaWF0IjoxNzc0MjI3MDAyLCJleHAiOjIwODk4MDMwMDJ9.Y5BVX8ewoEyiVfyy5AZRNXdn-phbhBWqwfYuWmSBjKg";
let fallbackPushClient = null;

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
    throw new Error(result.error || `Anrejistreman notifikasyon echwe (${response.status}).`);
  }
}

async function getPushRegistration() {
  const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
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
    button.title = "Louvri notifikasyon";
    button.setAttribute("aria-label", button.title);
    const pushToggle = document.getElementById("notification-push-toggle");
    if (pushToggle) pushToggle.hidden = true;
    setPushStatus("Navigatè sa a pa sipòte push. Son devan paj la ka toujou mache.");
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
    button.title = active ? "Notifikasyon aktive — klike pou dezaktive" : "Aktive notifikasyon sou aparèy sa a";
    button.setAttribute("aria-label", button.title);
    if (pushToggle) {
      pushToggle.textContent = active ? "Dezaktive" : "Aktive";
      pushToggle.classList.toggle("on", active);
    }
    if (Notification.permission === "denied") {
      button.title = "Notifikasyon bloke nan paramèt navigatè a";
      button.setAttribute("aria-label", button.title);
      setPushStatus("Pèmisyon bloke. Ale nan paramèt sit/navigatè a, pèmèt notifikasyon, epi rechaje paj la.");
    } else if (Notification.permission === "default") {
      setPushStatus("Pèmisyon poko mande. Peze Aktive pou navigatè a mande otorizasyon.");
    } else if (active) {
      setPushStatus("Push aktive sou aparèy sa a.");
    } else {
      setPushStatus("Pèmisyon aksepte, men aparèy sa a poko abòne pou push.");
    }
  } catch (error) {
    console.warn("Push setup failed:", error);
    button.title = "Pa t ka prepare notifikasyon yo";
    button.setAttribute("aria-label", button.title);
    setPushStatus("Pa t ka verifye push la. Verifye koneksyon an epi rechaje paj la.");
  }
}

async function togglePushNotifications() {
  const button = document.getElementById("notif-bell-btn");
  if (!button || button.disabled) return;
  button.disabled = true;
  setPushStatus("");
  try {
    const client = getPushClient();
    const { data: sessionData } = client?.auth
      ? await client.auth.getSession()
      : { data: null };
    if (!sessionData?.session) {
      const redirect = window.location.pathname + window.location.search;
      window.location.href = `/login.html?redirect=${encodeURIComponent(redirect)}`;
      return;
    }

    try {
      await window.PiyayNotifications?.initializeAudio?.();
      localStorage.setItem("piyay_sound_enabled", "on");
      await client.from("notification_preferences").upsert({
        user_id: sessionData.session.user.id,
        sound_enabled: true,
        push_enabled: true,
        updated_at: new Date().toISOString(),
      }, { onConflict: "user_id" });
    } catch (error) {
      console.warn("Notification sound or preference could not be activated:", error);
    }

    const permissionRequest = Notification.permission === "default"
      ? Notification.requestPermission()
      : Promise.resolve(Notification.permission);
    const registration = await getPushRegistration();
    const existing = await registration.pushManager.getSubscription();
    if (existing) {
      if (!window.confirm("Èske ou vle sispann resevwa notifikasyon sou aparèy sa a?")) return;
      await savePushSubscription(existing, "DELETE");
      await existing.unsubscribe();
      setPushStatus("Notifikasyon dezaktive sou aparèy sa a.");
      return;
    }

    if (Notification.permission === "denied") {
      throw new Error("Notifikasyon bloke. Chanje pèmisyon sit la nan paramèt navigatè a.");
    }
    const permission = await permissionRequest;
    if (permission !== "granted") throw new Error("Ou pa bay pèmisyon pou notifikasyon yo.");

    const keyResponse = await fetch(VAPID_KEY_URL);
    if (!keyResponse.ok) throw new Error("Kle notifikasyon yo poko konfigire sou sèvè a.");
    const { publicKey } = await keyResponse.json();
    if (!publicKey) throw new Error("Sèvè a pa bay kle piblik notifikasyon an.");

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
    await savePushSubscription(subscription);
    setPushStatus("Notifikasyon aktive sou aparèy sa a.");
  } catch (error) {
    console.error("Push subscription update failed:", error);
    setPushStatus(error.message || "Pa t ka aktive notifikasyon yo.");
    window.alert(error.message || "Pa t ka aktive notifikasyon yo.");
  } finally {
    button.disabled = false;
    await refreshPushButton();
  }
}

async function testPushNotification() {
  try {
    if (!("serviceWorker" in navigator) || !("Notification" in window)) {
      throw new Error("Navigatè sa a pa sipòte notifikasyon push.");
    }
    if (Notification.permission !== "granted") {
      throw new Error(Notification.permission === "denied"
        ? "Pèmisyon bloke. Chanje pèmisyon sit la nan paramèt navigatè a."
        : "Peze Aktive dabò pou bay pèmisyon notifikasyon.");
    }
    const registration = await getPushRegistration();
    await registration.showNotification("Tès Boutique Piyay", {
      body: "Notifikasyon tès la ap parèt si navigatè ak aparèy la pèmèt li.",
      icon: "/assets/images/pwa-192.png",
      badge: "/assets/images/pwa-192.png",
      tag: `piyay-test-${Date.now()}`,
      data: { url: "/" },
      vibrate: [150, 80, 150],
    });
    setPushStatus("Tès lokal la voye. Sa pa verifye livrezon push sèvè a; son an depann de paramèt aparèy/navigatè a.");
  } catch (error) {
    console.error("Push test failed:", error);
    setPushStatus(error.message || "Pa t ka voye notifikasyon tès la.");
  }
}

window.addEventListener("load", () => {
  refreshPushButton();
  const auth = getPushClient()?.auth;
  auth?.onAuthStateChange(() => {
    window.setTimeout(() => {
      syncPushSubscription().catch((error) => {
        console.warn("Could not sync push subscription with the current account:", error);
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

  const prompt = document.createElement("aside");
  prompt.id = "piyay-push-prompt";
  prompt.className = "piyay-push-prompt";
  prompt.setAttribute("role", "dialog");
  prompt.setAttribute("aria-label", "Aktive notifikasyon ak son");
  prompt.innerHTML = `
    <button type="button" class="piyay-push-prompt-close" aria-label="Fèmen">×</button>
    <div class="piyay-push-prompt-mark" aria-hidden="true">🔔</div>
    <div class="piyay-push-prompt-copy">
      <strong>Aktive notifikasyon ak son</strong>
      <span>Resevwa avi sou kòmand, nouvèl pwodwi ak mesaj pou kont ou.</span>
    </div>
    <button type="button" class="piyay-push-prompt-enable">
      Aktive kounye a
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
    if (Notification.permission === "granted") {
      refreshPushButton();
      return;
    }
    addPushActivationPrompt();
  }, 30000);
});
