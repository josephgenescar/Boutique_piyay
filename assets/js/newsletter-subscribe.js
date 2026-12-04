(() => {
  const form = document.getElementById("newsletter-subscribe-form");
  if (!form) return;

  const submitButton = document.getElementById("newsletter-submit");
  const status = document.getElementById("newsletter-status");
  const emailInput = document.getElementById("newsletter-email");
  const consentInput = document.getElementById("newsletter-consent");
  const honeypotInput = document.getElementById("newsletter-website");
  const chatLauncher = document.getElementById("ai-chat-launcher");

  if (chatLauncher) {
    const updateLauncherVisibility = () => {
      const formBounds = form.getBoundingClientRect();
      const launcherBounds = chatLauncher.getBoundingClientRect();
      const overlaps = formBounds.left < launcherBounds.right
        && formBounds.right > launcherBounds.left
        && formBounds.top < launcherBounds.bottom
        && formBounds.bottom > launcherBounds.top;
      chatLauncher.classList.toggle("newsletter-overlap", overlaps);
    };

    window.addEventListener("scroll", updateLauncherVisibility, { passive: true });
    window.addEventListener("resize", updateLauncherVisibility);
    if ("ResizeObserver" in window) new ResizeObserver(updateLauncherVisibility).observe(form);
    updateLauncherVisibility();
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "";
    status.dataset.state = "";
    if (!form.reportValidity()) return;

    submitButton.disabled = true;
    submitButton.textContent = window.t
      ? window.t("footer.newsletter_submitting", "N ap voye imel konfimasyon an...")
      : "N ap voye imel konfimasyon an...";
    try {
      const response = await fetch("/.netlify/functions/newsletter-subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: emailInput.value,
          consent: consentInput.checked,
          website: honeypotInput.value,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Newsletter signup failed.");

      status.textContent = window.t
        ? window.t("footer.newsletter_success", "Tcheke bwat imel ou pou konfime abònman an.")
        : "Tcheke bwat imel ou pou konfime abònman an.";
      status.dataset.state = "success";
      form.reset();
    } catch (error) {
      console.error("Newsletter signup failed:", error);
      status.textContent = window.t
        ? window.t("footer.newsletter_error", "Nou pa t ka kòmanse abònman an. Tanpri eseye ankò.")
        : "Nou pa t ka kòmanse abònman an. Tanpri eseye ankò.";
      status.dataset.state = "error";
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = window.t
        ? window.t("footer.newsletter_submit", "Abòne ak imel")
        : "Abòne ak imel";
    }
  });
})();
