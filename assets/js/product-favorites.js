(() => {
  const favoriteProductIds = new Set();
  const pendingProductIds = new Set();
  let supabaseClient = null;
  let currentUserId = null;
  let isReady = false;
  let loadFailed = false;
  let loadVersion = 0;
  let notice = null;
  let noticeTimer = null;

  function translate(key, fallback) {
    return typeof window.t === 'function' ? window.t(key, fallback) : fallback;
  }

  function updateButtons() {
    document.querySelectorAll('[data-product-favorite]').forEach(button => {
      const productId = button.dataset.productId;
      const isFavorite = favoriteProductIds.has(productId);
      const title = button.dataset.productTitle || '';
      const label = translate(
        isFavorite ? 'market.remove_favorite' : 'market.add_favorite',
        isFavorite ? 'Remove from favorites' : 'Add to favorites'
      );

      button.classList.toggle('active', isFavorite);
      button.textContent = isFavorite ? '♥' : '♡';
      button.setAttribute('aria-pressed', String(isFavorite));
      button.setAttribute('aria-label', `${label} ${title}`.trim());
      button.title = translate('market.favorite', 'Favorite');
      button.disabled = !isReady || loadFailed || pendingProductIds.has(productId);
    });
  }

  function showNotice(message, includeLoginLink = false) {
    if (!notice) {
      notice = document.createElement('div');
      notice.id = 'product-favorites-notice';
      notice.setAttribute('role', 'status');
      notice.setAttribute('aria-live', 'polite');
      notice.style.cssText = 'position:fixed;z-index:10050;top:16px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:12px;max-width:calc(100vw - 28px);padding:12px 16px;border:1px solid #d3a52c;border-radius:12px;color:#fff;background:#102a54;box-shadow:0 10px 28px rgba(15,42,84,.24);font:600 14px/1.45 system-ui,sans-serif;';
      document.body.appendChild(notice);
    }

    notice.replaceChildren();
    const messageElement = document.createElement('span');
    messageElement.textContent = message;
    notice.appendChild(messageElement);

    if (includeLoginLink) {
      const loginLink = document.createElement('a');
      const returnPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      loginLink.href = `/login.html?redirect=${encodeURIComponent(returnPath)}`;
      loginLink.textContent = translate('favorites.login', 'Sign in');
      loginLink.style.cssText = 'color:#f4d36a;font-weight:800;white-space:nowrap;';
      notice.appendChild(loginLink);
    }

    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => {
      notice?.remove();
      notice = null;
    }, 6000);
  }

  async function loadFavorites() {
    const version = ++loadVersion;
    isReady = false;
    loadFailed = false;
    favoriteProductIds.clear();
    updateButtons();

    if (!supabaseClient?.auth) {
      loadFailed = true;
      isReady = true;
      console.error('Supabase auth is unavailable; product favorites cannot be loaded.');
      updateButtons();
      showNotice(translate('favorites.load_error', 'Could not load favorites. Please try again.'));
      return;
    }

    try {
      const { data: sessionData, error: sessionError } = await supabaseClient.auth.getSession();
      if (sessionError) throw sessionError;
      if (version !== loadVersion) return;

      if (!sessionData.session) {
        currentUserId = null;
        isReady = true;
        updateButtons();
        return;
      }

      const { data, error: authError } = await supabaseClient.auth.getUser();
      if (authError) throw authError;
      if (version !== loadVersion) return;
      currentUserId = data.user?.id || null;
      if (currentUserId) {
        const { data: rows, error } = await supabaseClient
          .from('product_favorites')
          .select('product_id')
          .eq('user_id', currentUserId);
        if (error) throw error;
        if (version !== loadVersion) return;
        (rows || []).forEach(row => favoriteProductIds.add(String(row.product_id)));
      }

      isReady = true;
      updateButtons();
    } catch (error) {
      if (version !== loadVersion) return;
      currentUserId = null;
      loadFailed = true;
      isReady = true;
      console.error('Unable to load product favorites from Supabase:', error);
      updateButtons();
      showNotice(translate('favorites.load_error', 'Could not load favorites. Please try again.'));
    }
  }

  async function toggleFavorite(button) {
    if (loadFailed) {
      showNotice(translate('favorites.load_error', 'Could not load favorites. Please try again.'));
      return;
    }
    if (!isReady) return;
    if (!currentUserId) {
      showNotice(translate('favorites.login_required', 'Sign in to save your favorites.'), true);
      return;
    }

    const productId = button.dataset.productId;
    if (!productId) {
      console.error('Cannot save a favorite without a product ID.');
      return;
    }
    if (pendingProductIds.has(productId)) return;

    const removing = favoriteProductIds.has(productId);
    pendingProductIds.add(productId);
    updateButtons();

    try {
      const result = removing
        ? await supabaseClient
            .from('product_favorites')
            .delete()
            .eq('user_id', currentUserId)
            .eq('product_id', productId)
        : await supabaseClient
            .from('product_favorites')
            .upsert(
              { user_id: currentUserId, product_id: productId },
              { onConflict: 'user_id,product_id', ignoreDuplicates: true }
            );
      if (result.error) throw result.error;

      if (removing) {
        favoriteProductIds.delete(productId);
        showNotice(translate('favorites.removed', 'Removed from favorites.'));
      } else {
        favoriteProductIds.add(productId);
        showNotice(translate('favorites.added', 'Added to favorites.'));
      }
    } catch (error) {
      console.error('Unable to save product favorite in Supabase:', error);
      showNotice(translate('favorites.save_error', 'Could not save this favorite. Please try again.'));
    } finally {
      pendingProductIds.delete(productId);
      updateButtons();
    }
  }

  function initialize() {
    if (!document.querySelector('#supabase-products-grid, #productsGrid')) return;

    supabaseClient = window.supabaseMain || window.supabaseAuth || null;
    if (supabaseClient?.auth) {
      supabaseClient.auth.onAuthStateChange(event => {
        if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED') {
          window.setTimeout(loadFavorites, 0);
        }
      });
    }
    loadFavorites();
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-product-favorite]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    toggleFavorite(button);
  });

  window.addEventListener('bp:translations-loaded', updateButtons);
  window.productFavorites = { sync: updateButtons };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }
})();
