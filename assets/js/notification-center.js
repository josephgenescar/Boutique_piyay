(function () {
  const SUPABASE_URL = "https://letyferfjpxmstohvgcj.supabase.co";
  const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxldHlmZXJmanB4bXN0b2h2Z2NqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQyMjcwMDIsImV4cCI6MjA4OTgwMzAwMn0.Y5BVX8ewoEyiVfyy5AZRNXdn-phbhBWqwfYuWmSBjKg";

  let client = null;
  let channel = null;
  let user = null;
  let notifications = [];
  let unreadCount = 0;
  let offset = 0;
  let hasMore = false;
  let soundEnabled = true;
  let audioContext = null;
  const seenIds = new Set();
  const pendingRealtime = new Map();
  const notificationSessionStartedAt = new Date().toISOString();
  const notificationSessionStartedAtMs = Date.parse(notificationSessionStartedAt);
  let initialized = false;
  let bootstrapping = true;
  const t = (key, fallback) => window.t
    ? window.t(`notifications_center.${key}`, fallback)
    : fallback;

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function addStyles() {
    if (document.getElementById("notification-center-styles")) return;
    const style = document.createElement("style");
    style.id = "notification-center-styles";
    style.textContent = `
      .notification-panel{position:absolute;right:15px;top:calc(100% + 8px);width:min(420px,calc(100vw - 30px));max-height:min(620px,calc(100vh - 110px));background:#fff;border:1px solid #e2e8f0;border-radius:18px;box-shadow:0 20px 55px rgba(15,23,42,.22);z-index:9998;display:none;overflow:hidden;color:#0f172a}
      .notification-panel.open{display:flex;flex-direction:column}
      .notification-panel-header{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid #eef2f7}
      .notification-panel-header strong{font-size:16px}.notification-panel-actions{display:flex;gap:8px}
      .notification-panel button{border:0;cursor:pointer;font-weight:800}
      .notification-settings-button,.notification-mark-all{background:#f1f5f9;color:#334155;border-radius:999px;padding:8px 10px;font-size:11px}
      .notification-action-status{padding:0 16px;color:#b42338;font-size:12px}.notification-action-status:empty{display:none}
      .notification-list{overflow-y:auto;max-height:430px}
      .notification-item-center{display:grid;grid-template-columns:42px 1fr auto;gap:10px;padding:12px 14px;border-bottom:1px solid #f1f5f9;text-decoration:none;color:inherit;background:#fff}
      .notification-item-center.unread{background:#eff6ff}.notification-icon-center{width:42px;height:42px;border-radius:12px;display:grid;place-items:center;background:#fff3f3;font-size:20px}
      .notification-title-center{font-size:13px;font-weight:900;margin-bottom:3px}.notification-message-center{font-size:12px;line-height:1.45;color:#475569}.notification-time-center{font-size:10px;color:#64748b;margin-top:5px}
      .notification-read-button{align-self:start;width:28px;height:28px;border-radius:50%;background:#fff;border:1px solid #cbd5e1!important;color:#64748b}
      .notification-empty{padding:38px 20px;text-align:center;color:#64748b}.notification-empty div{font-size:36px;margin-bottom:8px}
      .notification-settings{display:none;padding:12px 16px;border-top:1px solid #e2e8f0;background:#f8fafc}.notification-settings.open{display:grid;gap:9px}
      .notification-setting-row{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:12px}.notification-setting-row button{border-radius:999px;padding:8px 11px;background:#e2e8f0;color:#334155}.notification-setting-row button.on{background:#176a59;color:#fff}
      .notification-setting-status{font-size:11px;line-height:1.45;color:#475569}
      .notification-load-more{display:block;width:calc(100% - 28px);margin:10px 14px;padding:10px;border-radius:10px;background:#f1f5f9;color:#334155}
      @media(max-width:520px){.notification-panel{position:fixed;left:10px;right:10px;top:78px;width:auto;max-height:calc(100vh - 88px)}}
    `;
    document.head.appendChild(style);
  }

  function createPanel() {
    let bell = document.getElementById("notif-bell-btn");
    if (!bell) {
      bell = document.createElement("button");
      bell.id = "notif-bell-btn";
      bell.type = "button";
      bell.setAttribute("aria-label", t("open", "Open notifications"));
      bell.setAttribute("data-i18n-attr", "aria-label:notifications_center.open");
      bell.style.cssText = "position:fixed;right:18px;top:18px;width:44px;height:44px;border:0;border-radius:50%;background:#fff;color:#0f172a;box-shadow:0 8px 24px rgba(15,23,42,.18);z-index:9997;font-size:20px";
      bell.innerHTML = '<span id="bell-icon" aria-hidden="true">🔔</span><span id="notif-count" style="display:none;position:absolute;right:-3px;top:-3px;background:#ef4444;color:#fff;border-radius:999px;padding:2px 6px;font-size:10px">0</span>';
      document.body.appendChild(bell);
    }
    if (document.getElementById("notification-panel")) return;
    const panel = document.createElement("div");
    panel.id = "notification-panel";
    panel.className = "notification-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", t("title", "Notifications"));
    panel.setAttribute("data-i18n-attr", "aria-label:notifications_center.title");
    panel.innerHTML = `
      <div class="notification-panel-header">
        <strong data-i18n="notifications_center.title">Notifications</strong>
        <div class="notification-panel-actions">
          <button type="button" class="notification-settings-button" id="notification-settings-button" data-i18n="notifications_center.settings">Settings</button>
          <button type="button" class="notification-mark-all" id="notification-mark-all" data-i18n="notifications_center.mark_all">Mark all read</button>
        </div>
      </div>
      <div id="notification-action-status" class="notification-action-status" role="status" aria-live="polite"></div>
      <div class="notification-list" id="notification-list"></div>
      <button type="button" class="notification-load-more" id="notification-load-more" hidden data-i18n="notifications_center.load_older">Load older notifications</button>
      <div class="notification-settings" id="notification-settings">
        <div class="notification-setting-row"><span data-i18n="notifications_center.sound">Sound while the site is open</span><button type="button" id="notification-sound-toggle">Sound: on</button></div>
        <div class="notification-setting-row"><span data-i18n="notifications_center.test_sound_label">Test in-page sound</span><button type="button" id="notification-sound-test" data-i18n="notifications_center.test">Test</button></div>
        <div class="notification-setting-row"><span data-i18n="notifications_center.push_device">Push on this device</span><button type="button" id="notification-push-toggle" data-i18n="notifications_center.activate">Activate</button></div>
        <div class="notification-setting-row"><span data-i18n="notifications_center.test_notification_label">Test notification</span><button type="button" id="notification-push-test" data-i18n="notifications_center.test_push" hidden>Send test notification</button></div>
        <small class="notification-setting-status" data-i18n="notifications_center.native_sound_note">Push sound follows your phone and browser notification settings.</small>
        <div class="notification-setting-status" id="notification-sound-status" role="status" aria-live="polite"></div>
        <div class="notification-setting-status" id="notification-push-status" role="status" aria-live="polite"></div>
      </div>`;
    bell.parentElement.appendChild(panel);
    if (bell.parentElement === document.body) {
      panel.style.position = "fixed";
      panel.style.top = "70px";
      panel.style.right = "18px";
    }
  }

  function iconFor(type) {
    if (/order|delivery|livr/.test(type || "")) return "📦";
    if (/payment|peman/.test(type || "")) return "💳";
    if (/product|pwodwi/.test(type || "")) return "🛍️";
    if (/message|chat/.test(type || "")) return "💬";
    if (/account|registration|seller|vendor/.test(type || "")) return "👤";
    return "🔔";
  }

  async function init() {
    addStyles();
    createPanel();
    if (!window.supabase || !window.supabase.createClient) return;
    client = window.supabaseMain || window.supabaseAuth || window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    if (!window.supabaseMain) window.supabaseMain = client;
    const { data: sessionData } = await client.auth.getSession();
    user = sessionData?.session?.user || null;
    if (!user) {
      document.getElementById("notification-panel")?.remove();
      const bell = document.getElementById("notif-bell-btn");
      if (bell) bell.hidden = true;
      return;
    }

    const { data: profile, error: profileError } = await client
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();
    const testPushButton = document.getElementById("notification-push-test");
    if (testPushButton) testPushButton.hidden = profileError || profile?.role !== "admin";

    window.PiyayPush?.refresh?.();
    await loadPreferences();
    bindEvents();
    subscribeRealtime();
    await loadNotifications(true);
    bootstrapping = false;
    for (const item of pendingRealtime.values()) handleRealtimeInsert(item);
    pendingRealtime.clear();
    if (reconnectPending) {
      reconnectPending = false;
      await catchUpNotifications();
    }
    initialized = true;
  }

  async function loadPreferences() {
    const { data, error } = await client
      .from("notification_preferences")
      .select("sound_enabled,push_enabled,email_enabled")
      .eq("user_id", user.id)
      .maybeSingle();
    if (!error && data) soundEnabled = data.sound_enabled !== false;
    else soundEnabled = localStorage.getItem("piyay_sound_enabled") !== "off";
    updateSettings();
  }

  async function loadNotifications(reset) {
    if (reset) {
      notifications = [];
      offset = 0;
      hasMore = false;
    }
    const { data, error } = await client
      .from("notifications")
      .select("id,user_id,seller_id,type,title,message,body,action_url,order_id,product_id,is_read,read,created_at,metadata")
      .or(`user_id.eq.${user.id},seller_id.eq.${user.id}`)
      .order("created_at", { ascending: false })
      .range(offset, offset + 39);
    if (error) {
      console.error("Could not load notifications:", error);
      render();
      return;
    }
    const page = data || [];
    hasMore = page.length === 40;
    const unseenPage = page.filter((item) => !seenIds.has(item.id));
    page.forEach((item) => seenIds.add(item.id));
    notifications = reset ? page : notifications.concat(unseenPage);
    offset += page.length;
    render();
    if (reset) await refreshUnreadCount();
  }

  async function refreshUnreadCount() {
    const { count, error } = await client
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .or(`user_id.eq.${user.id},seller_id.eq.${user.id}`)
      .eq("is_read", false)
      .eq("read", false);
    if (error) {
      console.error("Could not load unread notification count:", error);
      unreadCount = notifications.filter((item) => !(item.is_read || item.read)).length;
    } else {
      unreadCount = count || 0;
    }
    render();
  }

  function subscribeRealtime() {
    if (channel) client.removeChannel(channel);
    channel = client.channel(`notification-center:${user.id}`)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "notifications",
        filter: `user_id=eq.${user.id}`
      }, handleRealtimeInsert)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "notifications",
        filter: `seller_id=eq.${user.id}`
      }, handleRealtimeInsert)
      .subscribe((status, error) => {
        if (status === "SUBSCRIBED") {
          if (bootstrapping) reconnectPending = true;
          else catchUpNotifications().catch((syncError) => {
            console.error("Could not sync notifications after reconnect:", syncError);
          });
          return;
        }
        if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
          console.warn("Notification Realtime connection changed:", status, error || "");
        }
      });
  }

  let reconnectPending = false;

  function handleRealtimeInsert(payload) {
    const item = payload?.new || payload;
    if (!item || seenIds.has(item.id)) return;
    if (bootstrapping) {
      pendingRealtime.set(item.id, item);
      return;
    }
    if (item.created_at && Date.parse(item.created_at) < notificationSessionStartedAtMs) return;
    acceptRealtimeItem(item);
  }

  function acceptRealtimeItem(item) {
    if (!item?.id || seenIds.has(item.id)) return;
    seenIds.add(item.id);
    notifications.unshift(item);
    if (!(item.is_read || item.read)) unreadCount += 1;
    render();
    if (soundEnabled) playSound();
  }

  async function catchUpNotifications() {
    if (!client || !user || bootstrapping) {
      reconnectPending = true;
      return;
    }
    const { data, error } = await client
      .from("notifications")
      .select("id,user_id,seller_id,type,title,message,body,action_url,order_id,product_id,is_read,read,created_at,metadata")
      .or(`user_id.eq.${user.id},seller_id.eq.${user.id}`)
      .gte("created_at", notificationSessionStartedAt)
      .order("created_at", { ascending: true })
      .limit(100);
    if (error) {
      console.error("Could not catch up notifications after reconnect:", error);
      return;
    }
    (data || []).forEach(acceptRealtimeItem);
    await refreshUnreadCount();
  }

  function render() {
    const badge = document.getElementById("notif-count");
    if (badge) {
      badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
      badge.style.display = unreadCount ? "flex" : "none";
    }
    const markAllButton = document.getElementById("notification-mark-all");
    if (markAllButton) markAllButton.disabled = unreadCount === 0;
    const list = document.getElementById("notification-list");
    if (!list) return;
    if (!notifications.length) {
      list.innerHTML = `<div class="notification-empty"><div>🔔</div><strong>${t("empty_title", "No notifications")}</strong><br><small>${t("empty_description", "Your updates will appear here.")}</small></div>`;
    } else {
      list.innerHTML = notifications.map((item) => {
        const unread = !(item.is_read || item.read);
        const date = new Date(item.created_at);
        const time = Number.isNaN(date.getTime()) ? "" : date.toLocaleString(window.currentLang === "ht" ? "ht-HT" : "fr-HT", {
          day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
        });
        const url = item.action_url || (item.order_id ? "/dashboard.html" : item.product_id ? "/shop/" : "/");
        return `
          <article class="notification-item-center ${unread ? "unread" : ""}" data-notification-id="${escapeHtml(item.id)}">
            <div class="notification-icon-center">${iconFor(item.type)}</div>
            <a href="${escapeHtml(url)}" style="text-decoration:none;color:inherit" data-open-notification="${escapeHtml(item.id)}">
              <div class="notification-title-center">${escapeHtml(item.title || t("notification", "Notification"))}</div>
              <div class="notification-message-center">${escapeHtml(item.message || item.body || "")}</div>
              <div class="notification-time-center">${escapeHtml(time)} · ${escapeHtml(item.type || t("general", "general"))}</div>
            </a>
            ${unread ? `<button type="button" class="notification-read-button" data-read-notification="${escapeHtml(item.id)}" title="${t("mark_read", "Mark as read")}" aria-label="${t("mark_read", "Mark as read")}">✓</button>` : ""}
          </article>`;
      }).join("");
    }

    const loadMore = document.getElementById("notification-load-more");
    if (loadMore) loadMore.hidden = !hasMore;
  }

  function bindEvents() {
    const bell = document.getElementById("notif-bell-btn");
    const panel = document.getElementById("notification-panel");
    bell?.addEventListener("click", (event) => {
      event.stopPropagation();
      panel?.classList.toggle("open");
      document.getElementById("notification-settings")?.classList.remove("open");
      initializeAudio().catch((error) => {
        console.warn("Notification audio is not ready yet:", error);
      });
    });
    panel?.addEventListener("click", (event) => event.stopPropagation());
    document.addEventListener("click", () => panel?.classList.remove("open"));
    document.getElementById("notification-settings-button")?.addEventListener("click", () => {
      document.getElementById("notification-settings")?.classList.toggle("open");
    });
    document.getElementById("notification-mark-all")?.addEventListener("click", markAllRead);
    document.getElementById("notification-load-more")?.addEventListener("click", () => loadNotifications(false));
    document.getElementById("notification-sound-toggle")?.addEventListener("click", toggleSound);
    document.getElementById("notification-sound-test")?.addEventListener("click", () => {
      initializeAudio().then(() => {
        if (!soundEnabled) {
          setSoundStatus(t("activate_sound_first", "Turn on sound before testing it."));
          return;
        }
        playSound();
        setSoundStatus(t("sound_test_complete", "Sound test complete."));
      }).catch((error) => {
        console.warn("Could not activate notification audio:", error);
        setSoundStatus(t("sound_activation_failed", "The browser could not activate sound. Click the button again."));
      });
    });
    document.getElementById("notification-push-toggle")?.addEventListener("click", () => {
      if (window.PiyayPush?.toggle) window.PiyayPush.toggle();
    });
    document.getElementById("notification-push-test")?.addEventListener("click", () => {
      window.PiyayPush?.testNotification?.();
    });
    document.getElementById("notification-list")?.addEventListener("click", async (event) => {
      const readButton = event.target.closest("[data-read-notification]");
      if (readButton) {
        event.preventDefault();
        await markRead(readButton.dataset.readNotification);
        return;
      }
      const openLink = event.target.closest("[data-open-notification]");
      if (openLink) {
        event.preventDefault();
        try {
          await markRead(openLink.dataset.openNotification);
        } catch (error) {
          console.error("Could not mark notification as read before opening it:", error);
        }
        window.location.assign(openLink.href);
      }
    });
  }

  async function markRead(id) {
    const { data, error } = await client.rpc("mark_notification_read", { p_notification_id: id });
    if (error) {
      console.error("Could not mark notification as read:", error);
      return;
    }
    if (data) {
      const previous = notifications.find((item) => item.id === id);
      if (previous && !(previous.is_read || previous.read)) unreadCount = Math.max(0, unreadCount - 1);
      notifications = notifications.map((item) => item.id === id
        ? { ...item, is_read: true, read: true, read_at: new Date().toISOString() }
        : item);
      render();
    }
  }

  async function markAllRead() {
    const button = document.getElementById("notification-mark-all");
    const status = document.getElementById("notification-action-status");
    if (button) button.disabled = true;
    if (status) status.textContent = "";
    try {
      const { error } = await client.from("notifications")
        .update({ is_read: true, read: true, read_at: new Date().toISOString() })
        .or(`user_id.eq.${user.id},seller_id.eq.${user.id}`)
        .eq("is_read", false)
        .eq("read", false);
      if (error) throw error;
      await loadNotifications(true);
    } catch (error) {
      console.error("Could not mark all notifications as read:", error);
      if (status) status.textContent = t("mark_all_error", "Could not mark all notifications as read. Please try again.");
      if (button) button.disabled = false;
    }
  }

  async function toggleSound() {
    const nextEnabled = !soundEnabled;
    if (nextEnabled) {
      try {
        await initializeAudio();
      } catch (error) {
        console.warn("Could not activate notification audio:", error);
        setSoundStatus(t("sound_activation_failed", "The browser could not activate sound. Click the button again."));
        return;
      }
    }
    soundEnabled = nextEnabled;
    localStorage.setItem("piyay_sound_enabled", soundEnabled ? "on" : "off");
    const { error } = await client.from("notification_preferences").upsert({
      user_id: user.id,
      sound_enabled: soundEnabled,
      updated_at: new Date().toISOString()
    }, { onConflict: "user_id" });
    if (error) {
      console.error("Could not save notification sound preference:", error);
      setSoundStatus(t("sound_save_failed", "The preference remains on this device but could not be saved to your account."));
    } else {
      setSoundStatus(soundEnabled
        ? t("sound_enabled", "Sound is on. The browser may limit it while the page is in the background.")
        : t("sound_disabled", "Notification sound is off."));
    }
    updateSettings();
  }

  function updateSettings() {
    const button = document.getElementById("notification-sound-toggle");
    if (button) {
      button.textContent = soundEnabled ? t("sound_on", "Sound: on") : t("sound_off", "Sound: off");
      button.classList.toggle("on", soundEnabled);
    }
    const soundStatus = document.getElementById("notification-sound-status");
    if (soundStatus && !soundStatus.textContent) {
      soundStatus.textContent = soundEnabled
        ? t("sound_test_hint", "Click “Test” to activate and hear sound in this browser.")
        : t("sound_disabled", "Notification sound is off.");
    }
  }

  async function initializeAudio() {
    if (!audioContext) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext) audioContext = new AudioContext();
    }
    if (!audioContext) throw new Error("Web Audio is not supported by this browser.");
    if (audioContext.state === "suspended") await audioContext.resume();
    if (audioContext.state !== "running") throw new Error("Web Audio is not active.");
  }

  function setSoundStatus(message) {
    const status = document.getElementById("notification-sound-status");
    if (status) status.textContent = message;
  }

  function playSound() {
    if (!soundEnabled || !audioContext) return;
    if (audioContext.state === "suspended") {
      audioContext.resume().then(() => {
        if (soundEnabled) playTone();
      }).catch((error) => console.warn("Could not resume notification audio:", error));
      return;
    }
    playTone();
  }

  function playTone() {
    if (!soundEnabled || !audioContext || audioContext.state !== "running") return;
    try {
      const startAt = audioContext.currentTime;
      [
        { frequency: 1320, start: 0, duration: 0.11 },
        { frequency: 1760, start: 0.15, duration: 0.16 }
      ].forEach(({ frequency, start, duration }) => {
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        const toneStart = startAt + start;
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, toneStart);
        gain.gain.exponentialRampToValueAtTime(0.28, toneStart + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, toneStart + duration);
        oscillator.connect(gain).connect(audioContext.destination);
        oscillator.start(toneStart);
        oscillator.stop(toneStart + duration + 0.01);
      });
    } catch (error) {
      console.warn("Notification sound blocked:", error);
    }
  }

  window.PiyayNotifications = {
    refresh: () => loadNotifications(true),
    initializeAudio,
    playSound
  };

  window.addEventListener("bp:translations-loaded", () => {
    if (!initialized) return;
    updateSettings();
    render();
  });
  window.addEventListener("load", () => {
    init().catch((error) => console.error("Notification center initialization failed:", error));
  });
  window.addEventListener("beforeunload", () => {
    if (channel) client?.removeChannel(channel);
  });
})();
