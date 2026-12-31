(() => {
  const revealSelector = [
    '.home-stats',
    '.home-trust-list',
    '.home-wrap > section',
    '.cat-bubble',
    '.mkt-prod-card',
    '.seller-card',
    '.featured-seller-card',
    '.paid-promo-card',
    '.category-product-card',
    '.product-card-shop',
    '.similar-product-card',
    '.product-card-modern',
    '.product-card',
    '.flash-card'
  ].join(',');

  function initializeMotionDesign() {
    const hero = document.querySelector('.home-hero');
    const revealElements = document.querySelectorAll(revealSelector);
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if ((!hero && !revealElements.length) || prefersReducedMotion || !('IntersectionObserver' in window)) return;

    document.documentElement.classList.add('motion-enabled');
    hero?.classList.add('motion-ready');

    const observer = new IntersectionObserver((entries, currentObserver) => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        currentObserver.unobserve(entry.target);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -32px 0px' });

    function observeElement(element) {
      if (!(element instanceof HTMLElement) || element.classList.contains('motion-reveal')) return;

      if (element.matches('.cat-bubble, .mkt-prod-card, .seller-card, .featured-seller-card, .paid-promo-card')) {
        const siblings = Array.from(element.parentElement?.children || []);
        element.style.setProperty('--motion-delay', `${(siblings.indexOf(element) % 5) * 55}ms`);
      }

      element.classList.add('motion-reveal');
      observer.observe(element);
    }

    revealElements.forEach(observeElement);

    const pageContent = document.querySelector('.page-content');
    if (!pageContent || !('MutationObserver' in window)) return;

    const additionsObserver = new MutationObserver(records => {
      records.forEach(record => {
        record.addedNodes.forEach(node => {
          if (!(node instanceof HTMLElement)) return;
          if (node.matches(revealSelector)) observeElement(node);
          node.querySelectorAll(revealSelector).forEach(observeElement);
        });
      });
    });

    additionsObserver.observe(pageContent, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeMotionDesign, { once: true });
  } else {
    initializeMotionDesign();
  }
})();
