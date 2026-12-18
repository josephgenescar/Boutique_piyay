(() => {
  const forms = [...document.querySelectorAll(".newsletter-signup-form")];
  if (!forms.length) return;

  const prompt = document.getElementById("newsletter-prompt");
  const submittedKey = "piyay-newsletter-signup-submitted";
  const dismissedKey = "piyay-newsletter-prompt-dismissed-until";
  const dismissalPeriod = 7 * 24 * 60 * 60 * 1000;

  function translate(key, fallback) {
    return window.t ? window.t(key, fallback) : fallback;
  }

  function safeStorageGet(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeStorageSet(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // The form remains usable when browser storage is unavailable.
    }
  }

  function dismissPrompt() {
    safeStorageSet(dismissedKey, String(Date.now() + dismissalPeriod));
    if (prompt?.open) prompt.close();
  }

  async function applyAuthenticatedEmail() {
    const client = window.supabaseAuth || window.supabaseMain;
    if (!client?.auth) return null;
    try {
      const { data: { session } } = await client.auth.getSession();
      const email = session?.user?.email?.trim().toLowerCase();
      if (!email) return null;
      forms.forEach((form) => {
        const emailInput = form.querySelector('input[name="email"]');
        if (emailInput) {
          emailInput.value = email;
          emailInput.readOnly = true;
        }
      });
      return session.access_token;
    } catch (error) {
      console.error("Unable to identify authenticated newsletter email:", error);
      return null;
    }
  }

  let authenticatedAccessToken = null;
  applyAuthenticatedEmail().then((token) => {
    authenticatedAccessToken = token;
  });

  function shouldPrompt() {
    if (safeStorageGet(submittedKey) === "true") return false;
    const dismissedUntil = Number(safeStorageGet(dismissedKey) || 0);
    return !Number.isFinite(dismissedUntil) || Date.now() >= dismissedUntil;
  }

  forms.forEach((form) => {
    const submitButton = form.querySelector('button[type="submit"]');
    const status = form.querySelector("[data-newsletter-status]");
    const emailInput = form.querySelector('input[name="email"]');
    const consentInput = form.querySelector('input[name="consent"]');
    const honeypotInput = form.querySelector('input[name="website"]');
    if (!submitButton || !status || !emailInput || !consentInput || !honeypotInput) return;

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      status.textContent = "";
      status.dataset.state = "";
      if (!form.reportValidity()) return;

      submitButton.disabled = true;
      submitButton.textContent = translate(
        "footer.newsletter_submitting",
        "N ap voye imel konfimasyon an...",
      );
      try {
        authenticatedAccessToken = await applyAuthenticatedEmail();
        const response = await fetch("/.netlify/functions/newsletter-subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: emailInput.value,
            consent: consentInput.checked,
            website: honeypotInput.value,
            access_token: authenticatedAccessToken || undefined,
          }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          const error = new Error(
            typeof result.error === "string" && result.error.trim()
              ? result.error
              : translate(
                "footer.newsletter_error",
                "Nou pa t ka kòmanse abònman an. Tanpri eseye ankò.",
              ),
          );
          error.name = "NewsletterApiError";
          throw error;
        }

        status.textContent = translate(
          "footer.newsletter_success",
          "Tcheke bwat imel ou pou konfime abònman an.",
        );
        status.dataset.state = "success";
        safeStorageSet(submittedKey, "true");
        form.reset();

        if (form.dataset.newsletterPrompt === "true") {
          window.setTimeout(() => {
            if (prompt?.open) prompt.close();
          }, 6000);
        }
      } catch (error) {
        console.error("Newsletter signup failed:", error);
        status.textContent = error?.name === "NewsletterApiError" && error.message
          ? error.message
          : translate(
            "footer.newsletter_error",
            "Nou pa t ka kòmanse abònman an. Tanpri eseye ankò.",
          );
        status.dataset.state = "error";
      } finally {
        submitButton.disabled = false;
        submitButton.textContent = translate("footer.newsletter_submit", "Abòne ak imel");
      }
    });
  });

  const footerForm = document.getElementById("newsletter-subscribe-form");
  const chatLauncher = document.getElementById("ai-chat-launcher");
  if (footerForm && chatLauncher) {
    const updateLauncherVisibility = () => {
      const formBounds = footerForm.getBoundingClientRect();
      const launcherBounds = chatLauncher.getBoundingClientRect();
      const overlaps = formBounds.left < launcherBounds.right
        && formBounds.right > launcherBounds.left
        && formBounds.top < launcherBounds.bottom
        && formBounds.bottom > launcherBounds.top;
      chatLauncher.classList.toggle("newsletter-overlap", overlaps);
    };

    window.addEventListener("scroll", updateLauncherVisibility, { passive: true });
    window.addEventListener("resize", updateLauncherVisibility);
    if ("ResizeObserver" in window) new ResizeObserver(updateLauncherVisibility).observe(footerForm);
    updateLauncherVisibility();
  }

  if (!prompt || typeof prompt.showModal !== "function") return;
  prompt.querySelectorAll("[data-newsletter-prompt-close]").forEach((button) => {
    button.addEventListener("click", dismissPrompt);
  });
  prompt.addEventListener("click", (event) => {
    if (event.target === prompt) dismissPrompt();
  });
  prompt.addEventListener("cancel", () => {
    safeStorageSet(dismissedKey, String(Date.now() + dismissalPeriod));
  });

  if (!shouldPrompt()) return;
  const promptEmail = document.getElementById("newsletter-prompt-email");
  let visibleSeconds = 0;
  const promptTimer = window.setInterval(() => {
    if (!shouldPrompt()) {
      window.clearInterval(promptTimer);
      return;
    }

    const anotherModalOpen = document.querySelector("dialog[open]:not(#newsletter-prompt), #order-modal.is-open");
    const chatBox = document.getElementById("ai-chat-box");
    const chatOpen = chatBox && window.getComputedStyle(chatBox).display !== "none";
    if (document.visibilityState !== "visible" || anotherModalOpen || chatOpen) return;

    visibleSeconds += 1;
    if (visibleSeconds < 30) return;

    window.clearInterval(promptTimer);
    prompt.showModal();
    window.setTimeout(() => promptEmail?.focus(), 0);
  }, 1000);
})();
