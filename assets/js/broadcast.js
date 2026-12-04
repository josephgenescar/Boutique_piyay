async function sendProductBroadcast(type, data) {
  try {
    const client = window.supabaseMain || window.supabaseAuth;
    if (!client?.auth) return;

    const { data: sessionData } = await client.auth.getSession();
    const token = sessionData?.session?.access_token;
    if (!token) return;

    const response = await fetch("/.netlify/functions/broadcast-notification", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ type, data }),
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Broadcast failed (${response.status}).`);
    if (result.skipped) console.warn(result.message);
  } catch (err) {
    console.error("Broadcast notification failed:", err);
  }
}

window.sendProductBroadcast = sendProductBroadcast;
