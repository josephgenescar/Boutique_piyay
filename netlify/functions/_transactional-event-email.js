const { sendTransactionalEmail } = require("./_transactional-email");

function validEmail(value) {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

async function getAdminRecipients(supabase) {
  const configured = [
    ...(process.env.ADMIN_NOTIFICATION_EMAILS || "").split(","),
    process.env.ADMIN_EMAIL || "",
  ].map((email) => String(email).trim()).filter(validEmail);
  if (configured.length) return [...new Set(configured)];

  if (!supabase) return [];
  const { data, error } = await supabase.from("profiles").select("email").eq("role", "admin");
  if (error) {
    console.error("Could not load admin email recipients:", error.message);
    return [];
  }
  return [...new Set((data || []).map((row) => String(row.email || "").trim()).filter(validEmail))];
}

async function sendTransactionalEvent({ supabase, eventType, customerEmails = [], vendorEmails = [], subject, html, text, includeAdmin = true }) {
  const adminRecipients = includeAdmin ? await getAdminRecipients(supabase).catch((error) => {
    console.error("Could not resolve admin recipients:", error);
    return [];
  }) : [];
  const deliveries = [];

  for (const [role, recipients] of [
    ["customer", customerEmails],
    ["vendor", vendorEmails],
    ["admin", adminRecipients],
  ]) {
    const uniqueRecipients = [...new Set((Array.isArray(recipients) ? recipients : [recipients])
      .filter(validEmail)
      .map((email) => email.trim()))];
    for (const recipient of uniqueRecipients) {
      try {
        const result = await sendTransactionalEmail({
          to: recipient,
          subject,
          html,
          text: text || subject,
        });
        deliveries.push({ eventType, role, recipient, status: "sent", result });
      } catch (error) {
        console.error("Transactional event email failed:", {
          eventType,
          role,
          error: error.message || String(error),
        });
        deliveries.push({ eventType, role, recipient, status: "failed", error: error.message || String(error) });
      }
    }
  }
  return deliveries;
}

async function getProfileEmails(supabase, userIds) {
  const ids = [...new Set((userIds || []).filter((id) => typeof id === "string" && id))];
  if (!ids.length) return [];
  const { data, error } = await supabase
    .from("profiles")
    .select("email")
    .in("id", ids);
  if (error) {
    console.error("Could not load vendor email recipients:", error.message);
    return [];
  }
  return (data || []).map((row) => String(row.email || "").trim()).filter(validEmail);
}

module.exports = {
  getAdminRecipients,
  getProfileEmails,
  sendTransactionalEvent,
  validEmail,
};
