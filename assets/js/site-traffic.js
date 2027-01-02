(() => {
  if (document.body.classList.contains('admin-stats-page')) return;

  const visitorStorageKey = 'boutique-piyay-analytics-visitor:v1';
  const validVisitorId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let visitorId;

  try {
    visitorId = localStorage.getItem(visitorStorageKey);
    if (!validVisitorId.test(visitorId || '')) {
      visitorId = crypto.randomUUID();
      localStorage.setItem(visitorStorageKey, visitorId);
    }
  } catch (error) {
    console.warn('Could not persist the anonymous analytics visitor ID:', error);
    if (!window.crypto?.randomUUID) return;
    visitorId = crypto.randomUUID();
  }

  fetch('/.netlify/functions/site-traffic', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      page: window.location.pathname.slice(0, 300),
      visitor_id: visitorId,
    }),
    keepalive: true,
  }).catch((error) => {
    console.warn('Could not send the anonymous site traffic event:', error);
  });
})();
