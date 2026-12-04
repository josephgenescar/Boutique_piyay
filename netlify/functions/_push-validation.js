const PUSH_AUDIENCES = new Set(["all", "clients", "sellers", "affiliates", "admins"]);

function normalizeBroadcast(body, siteOrigin) {
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  const audience = typeof body?.audience === "string" ? body.audience : "";
  const rawUrl = typeof body?.url === "string" && body.url.trim() ? body.url.trim() : "/";

  if (!title || title.length > 80) throw new Error("Tit la dwe gen ant 1 ak 80 karaktè.");
  if (!message || message.length > 240) throw new Error("Mesaj la dwe gen ant 1 ak 240 karaktè.");
  if (!PUSH_AUDIENCES.has(audience)) throw new Error("Gwoup moun yo pa valab.");

  let url;
  try {
    url = new URL(rawUrl, siteOrigin);
  } catch {
    throw new Error("Lyen an pa valab.");
  }
  if (url.origin !== siteOrigin || !url.pathname.startsWith("/") || url.pathname.startsWith("//")) {
    throw new Error("Lyen an dwe mennen sou Boutique Piyay.");
  }

  return { title, message, audience, url: `${url.pathname}${url.search}${url.hash}` };
}

module.exports = { normalizeBroadcast };
