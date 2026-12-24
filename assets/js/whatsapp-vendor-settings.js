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

  function setStatus(message, isError = false) {
    const element = document.getElementById("vendor-whatsapp-settings-status");
    if (!element) return;
    element.textContent = message;
    element.style.color = isError ? "#b91c1c" : "#176a59";
  }

  async function request(method, body) {
    const { data, error } = await supabaseClient.auth.getSession();
    const token = data?.session?.access_token;
    if (error || !token) throw new Error("Sesyon an fini. Konekte ankò.");
    const response = await fetch("/.netlify/functions/whatsapp-vendor", {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Demann WhatsApp la echwe.");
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
      ? (verified ? "Nimewo WhatsApp la verifye." : "Verifye nimewo a pou aktive notifikasyon yo.")
      : "Administratè a poko aktive sèvis WhatsApp la.";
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
      setStatus("Bay konsantman anvan nou voye kòd verifikasyon an.", true);
      return;
    }
    button.disabled = true;
    setStatus("N ap mande kòd verifikasyon an…");
    try {
      await request("POST", { action: "request_verification", phone, consent });
      document.getElementById("vendor-whatsapp-code-panel").hidden = false;
      setStatus("Kòd la voye sou WhatsApp. Li valab pandan 10 minit.");
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById("vendor-whatsapp-verify-code")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    setStatus("N ap verifye kòd la…");
    try {
      await request("POST", {
        action: "verify",
        code: document.getElementById("vendor-whatsapp-code").value.trim(),
      });
      verified = true;
      document.getElementById("vendor-whatsapp-code-panel").hidden = true;
      document.getElementById("vendor-whatsapp-enabled").disabled = false;
      setStatus("Nimewo WhatsApp la verifye. Kounye a sove preferans yo.");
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
    setStatus("N ap sove preferans yo…");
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
      setStatus("Preferans WhatsApp yo sove.");
      await loadSettings();
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  window.initVendorWhatsAppSettings = initVendorWhatsAppSettings;
})();
