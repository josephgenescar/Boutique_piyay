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
        to: recipients.map((email) => ({ email })),
        subject,
        htmlContent: html,
        ...(text ? { textContent: text } : {}),
      }),
    });
    if (!response.ok) throw new Error(`Brevo email failed (${response.status}): ${await response.text()}`);
    return { provider: "brevo", result: await response.json().catch(() => ({})) };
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
      body: JSON.stringify({ from, to: recipients, subject, html, ...(text ? { text } : {}) }),
    });
    if (!response.ok) throw new Error(`Resend email failed (${response.status}): ${await response.text()}`);
    return { provider: "resend", result: await response.json().catch(() => ({})) };
  }

  return { skipped: true, reason: "No transactional email provider is configured" };
}

module.exports = { sendTransactionalEmail };
