const DEFAULT_FROM_EMAIL = "noreply@boutique-piyay.net";

function getSenderEmail() {
  const configured = process.env.BREVO_SENDER_EMAIL || process.env.EMAIL_FROM || "";
  const bracketed = configured.match(/<([^>]+)>/);
  const email = (bracketed ? bracketed[1] : configured).trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}

function getSenderName() {
  return process.env.BREVO_SENDER_NAME
    || process.env.EMAIL_FROM?.match(/^([^<]+)</)?.[1]?.trim()
    || "Boutique Piyay";
}

async function sendTransactionalEmail({ to, subject, html, text }) {
  const recipients = [...new Set((Array.isArray(to) ? to : [to])
    .filter((email) => typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
    .map((email) => email.trim()))];
  if (!recipients.length) return { skipped: true, reason: "No valid recipients" };

  const senderEmail = getSenderEmail() || DEFAULT_FROM_EMAIL;
  const senderName = getSenderName();
  const siteUrl = (process.env.SITE_ORIGIN || process.env.URL || "https://boutique-piyay.netlify.app")
    .split(",")[0].trim().replace(/\/+$/, "");
  const logoUrl = `${siteUrl}/assets/images/logo.png`;
  const brandedHtml = html?.trim().toLowerCase().startsWith("<!doctype")
    || html?.trim().toLowerCase().startsWith("<html")
      ? html
      : `<!doctype html>
<html lang="ht">
<body style="margin:0;padding:24px;background:#f8fafc;font-family:Arial,sans-serif;color:#1e293b">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden">
    <tr>
      <td style="padding:18px 24px;background:#fff7ed;border-bottom:1px solid #fed7aa;text-align:center">
        <img src="${logoUrl}" alt="Boutique Piyay" width="180" style="display:block;max-width:180px;width:180px;height:auto;margin:0 auto;border:0">
      </td>
    </tr>
    <tr>
      <td style="padding:24px;line-height:1.65">
        ${html || ""}
      </td>
    </tr>
    <tr>
      <td style="padding:16px 24px;background:#176a59;color:#ffffff;font-size:12px;text-align:center">
        © ${new Date().getFullYear()} Boutique Piyay
      </td>
    </tr>
  </table>
</body>
</html>`;
  const delivered = [];
  let failed = null;
  for (const recipient of recipients) {
    try {
      if (process.env.BREVO_API_KEY) {
        if (!getSenderEmail()) throw new Error("BREVO_SENDER_EMAIL must be configured and verified.");
        const response = await fetch("https://api.brevo.com/v3/smtp/email", {
          method: "POST",
          headers: {
            "api-key": process.env.BREVO_API_KEY,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            sender: { name: senderName, email: senderEmail },
            to: [{ email: recipient }],
            subject,
            htmlContent: brandedHtml,
            ...(text ? { textContent: text } : {}),
          }),
        });
        if (!response.ok) throw new Error(`Brevo email failed (${response.status}): ${await response.text()}`);
        delivered.push({ recipient, provider: "brevo", result: await response.json().catch(() => ({})) });
        continue;
      }

      if (process.env.RESEND_API_KEY) {
        const from = process.env.EMAIL_FROM?.includes("@")
          ? process.env.EMAIL_FROM.trim()
          : `Boutique Piyay <${DEFAULT_FROM_EMAIL}>`;
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ from, to: [recipient], subject, html: brandedHtml, ...(text ? { text } : {}) }),
        });
        if (!response.ok) throw new Error(`Resend email failed (${response.status}): ${await response.text()}`);
        delivered.push({ recipient, provider: "resend", result: await response.json().catch(() => ({})) });
        continue;
      }

      return { skipped: true, reason: "No transactional email provider is configured" };
    } catch (error) {
      failed = error;
      console.error("Transactional email delivery failed:", {
        recipientRole: typeof to === "string" ? "recipient" : "recipient",
        error: error.message || String(error),
      });
    }
  }
  if (delivered.length) return { provider: delivered.map((entry) => entry.provider)[0], delivered, failed: failed ? failed.message : null };
  if (failed) throw failed;
  return { skipped: true, reason: "No valid recipients" };
}

module.exports = { sendTransactionalEmail };
