function normalizeNewsletterSignup(body) {
  if (typeof body?.website === "string" && body.website.trim()) return { ignored: true };

  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Antre yon adrès imel ki valab.");
  }
  if (body?.consent !== true) throw new Error("Konsantman pou resevwa imel la obligatwa.");

  return { email, ignored: false };
}

module.exports = { normalizeNewsletterSignup };
