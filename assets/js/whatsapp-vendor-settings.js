(() => {
  const sellerCategories = [
    "order_new",
    "order_status",
    "payment",
    "vendor_account",
    "vendor_product",
  ];
  const affiliateCategories = [
    "affiliate_account",
    "affiliate_commission",
    "affiliate_payout",
  ];
  let supabaseClient = null;
  let vendorUser = null;
  let verified = false;
  const t = (key, fallback) => window.t
    ? window.t(`dashboard.${key}`, fallback)
    : fallback;

  function setStatus(message, isError = false) {
    const element = document.getElementById("vendor-whatsapp-settings-status");
    if (!element) return;
    element.textContent = message;
    element.style.color = isError ? "#b91c1c" : "#176a59";
  }

  async function request(method, body) {
    const { data, error } = await supabaseClient.auth.getSession();
    const token = data?.session?.access_token;
    if (error || !token) throw new Error(t("login_again", "Session expired. Please sign in again."));
    const response = await fetch("/.netlify/functions/whatsapp-vendor", {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || t("whatsapp_request_error", "The WhatsApp request failed."));
    return result;
  }

  async function loadSettings() {
    const result = await request("GET");
    const settings = result.settings || {};
    document.getElementById("vendor-whatsapp-phone").value = settings.phone || "";
    document.getElementById("vendor-whatsapp-enabled").checked = settings.enabled === true;
    verified = settings.verified === true;
    document.querySelectorAll("[data-wa-vendor-category]").forEach((input) => {
      input.checked = settings.categories?.[input.dataset.waVendorCategory] === true;
    });
    document.getElementById("vendor-whatsapp-global-status").textContent = result.globalEnabled
      ? (verified ? t("whatsapp_number_verified", "The WhatsApp number is verified.") : t("whatsapp_verify_to_enable", "Verify the number to enable notifications."))
      : t("whatsapp_service_disabled", "The administrator has not enabled the WhatsApp service yet.");
    document.getElementById("vendor-whatsapp-code-panel").hidden = true;
    document.getElementById("vendor-whatsapp-consent").checked = settings.enabled === true;
  }

  async function initVendorWhatsAppSettings(client, user) {
    supabaseClient = client;
    vendorUser = user;
    if (!supabaseClient?.auth || !vendorUser?.id) return;
    const card = document.getElementById("vendor-whatsapp-settings-card");
    if (card) card.hidden = false;
    try {
      await loadSettings();
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  document.getElementById("vendor-whatsapp-request-code")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const phone = document.getElementById("vendor-whatsapp-phone").value.trim();
    const consent = document.getElementById("vendor-whatsapp-consent").checked;
    if (!consent) {
      setStatus(t("whatsapp_consent_required", "Please provide consent before requesting a verification code."), true);
      return;
    }
    button.disabled = true;
    setStatus(t("whatsapp_requesting_code", "Requesting the verification code…"));
    try {
      await request("POST", { action: "request_verification", phone, consent });
      document.getElementById("vendor-whatsapp-code-panel").hidden = false;
      setStatus(t("whatsapp_code_sent", "The code was sent to WhatsApp. It is valid for 10 minutes."));
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById("vendor-whatsapp-verify-code")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    setStatus(t("whatsapp_verifying_code", "Verifying the code…"));
    try {
      await request("POST", {
        action: "verify",
        code: document.getElementById("vendor-whatsapp-code").value.trim(),
      });
      verified = true;
      document.getElementById("vendor-whatsapp-code-panel").hidden = true;
      document.getElementById("vendor-whatsapp-enabled").disabled = false;
      setStatus(t("whatsapp_verified_save_preferences", "WhatsApp number verified. Now save your preferences."));
      await loadSettings();
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById("vendor-whatsapp-save")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    setStatus(t("whatsapp_saving_preferences", "Saving preferences…"));
    try {
      const categoryInputs = [...document.querySelectorAll("[data-wa-vendor-category]")];
      const categorySettings = Object.fromEntries(categoryInputs.map((input) => [
        input.dataset.waVendorCategory,
        input.checked,
      ]));
      await request("POST", {
        action: "save",
        phone: document.getElementById("vendor-whatsapp-phone").value.trim(),
        enabled: document.getElementById("vendor-whatsapp-enabled").checked,
        consent: document.getElementById("vendor-whatsapp-consent").checked,
        categories: categorySettings,
      });
      setStatus(t("whatsapp_preferences_saved", "WhatsApp preferences saved."));
      await loadSettings();
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  window.initVendorWhatsAppSettings = initVendorWhatsAppSettings;
})();
