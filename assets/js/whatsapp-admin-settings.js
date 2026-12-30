(() => {
  const categoryLabels = {
    order_new: "Nouvo kòmand",
    order_status: "Estati kòmand",
    vendor_registration: "Aplikasyon vandè/afilye",
    account_registration: "Nouvo kont kliyan",
    product_review: "Apwobasyon pwodwi",
    payment: "Peman",
    vendor_account: "Kont vandè",
    vendor_product: "Pwodwi vandè",
  };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[character]));
  }

  async function apiRequest(method, body) {
    const { data, error } = await window.supA.auth.getSession();
    const token = data?.session?.access_token;
    if (error || !token) throw new Error("Sesyon admin lan ekspire. Konekte ankò.");
    const response = await fetch("/.netlify/functions/whatsapp-admin", {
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

  function setStatus(message, isError = false) {
    const element = document.getElementById("whatsapp-admin-settings-status");
    if (!element) return;
    element.textContent = message;
    element.style.color = isError ? "#b91c1c" : "#176a59";
  }

  async function loadWhatsAppAdminSettings() {
    const status = document.getElementById("whatsapp-api-status");
    if (!status) return;
    status.textContent = "N ap verifye Meta WhatsApp Cloud API…";
    try {
      const result = await apiRequest("GET");
      const settings = result.settings || {};
      document.getElementById("whatsapp-admin-phone").value = settings.adminPhone || "";
      document.getElementById("whatsapp-global-enabled").checked = settings.enabled === true;
      document.getElementById("whatsapp-unit-cost").value = String(settings.unitCost || 0);
      document.getElementById("whatsapp-cost-currency").value = settings.costCurrency || "USD";
      document.querySelectorAll("[data-wa-admin-category]").forEach((input) => {
        input.checked = settings.categories?.[input.dataset.waAdminCategory] === true;
      });

      const connection = result.connection || {};
      status.textContent = connection.connected
        ? `✅ Konekte ak Meta${connection.verifiedName ? ` · ${connection.verifiedName}` : ""}${connection.displayPhoneNumber ? ` · ${connection.displayPhoneNumber}` : ""}${connection.templatesConfigured ? "" : ` · Template manke: ${(connection.missingTemplates || []).join(", ")}`}${connection.webhookConfigured ? " · Webhook pare" : ` · Webhook manke: ${(connection.missingWebhook || []).join(", ")}`}`
        : `⚠️ ${connection.error || `Konfigirasyon manke: ${(connection.missing || []).join(", ") || "verifye Meta"}`}`;
      status.style.color = connection.connected ? "#176a59" : "#b45309";

      const stats = result.stats || {};
      const cost = Object.entries(stats.costByCurrency || {}).map(([currency, amount]) =>
        `${Number(amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${currency}`
      ).join(" · ") || `0.00 ${settings.costCurrency || "USD"}`;
      document.getElementById("whatsapp-month-stats").textContent =
        `${stats.sent || 0} mesaj aksepte/livre · ${stats.failed || 0} echèk · ${stats.skipped || 0} sote · ${stats.pending || 0} annatant · Estimasyon: ${cost}`;
      renderLogs(result.logs || []);
      setStatus("");
    } catch (error) {
      status.textContent = error.message;
      status.style.color = "#b91c1c";
      setStatus(error.message, true);
    }
  }

  function renderLogs(logs) {
    const body = document.getElementById("whatsapp-delivery-logs");
    if (!body) return;
    body.innerHTML = logs.length ? logs.map((log) => {
      const date = new Date(log.created_at);
      const dateText = Number.isNaN(date.getTime()) ? "" : date.toLocaleString("fr-HT");
      const amount = `${Number(log.cost_estimate || 0).toLocaleString()} ${log.cost_currency || "USD"}`;
      return `<tr>
        <td>${escapeHtml(categoryLabels[log.category] || log.category)}</td>
        <td>${log.recipient_role === "admin" ? "Admin" : "Vandè"}</td>
        <td>${escapeHtml(log.status)}</td>
        <td>${escapeHtml(dateText)}</td>
        <td>${escapeHtml(amount)}</td>
        <td>${escapeHtml(log.error_message || "")}</td>
      </tr>`;
    }).join("") : '<tr><td colspan="6">Pa gen mesaj WhatsApp anrejistre.</td></tr>';
  }

  document.getElementById("whatsapp-admin-settings-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = document.getElementById("whatsapp-save-settings");
    button.disabled = true;
    setStatus("N ap sove paramèt yo…");
    try {
      const categories = Object.fromEntries([...document.querySelectorAll("[data-wa-admin-category]")]
        .map((input) => [input.dataset.waAdminCategory, input.checked]));
      await apiRequest("POST", {
        action: "save",
        enabled: document.getElementById("whatsapp-global-enabled").checked,
        adminPhone: document.getElementById("whatsapp-admin-phone").value.trim(),
        categories,
        unitCost: document.getElementById("whatsapp-unit-cost").value,
        costCurrency: document.getElementById("whatsapp-cost-currency").value.trim(),
      });
      setStatus("Paramèt WhatsApp yo sove.");
      await loadWhatsAppAdminSettings();
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById("whatsapp-test-connection")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    if (!window.confirm("Sa ap voye yon vrè mesaj WhatsApp tès bay nimewo admin ki sove a. Kontinye?")) return;
    button.disabled = true;
    setStatus("Meta ap voye mesaj tès la…");
    try {
      await apiRequest("POST", { action: "test" });
      await loadWhatsAppAdminSettings();
      setStatus("Meta aksepte mesaj tès la. Tcheke WhatsApp admin lan.");
    } catch (error) {
      await loadWhatsAppAdminSettings();
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  window.loadWhatsAppAdminSettings = loadWhatsAppAdminSettings;
})();
