(function () {
  async function loadPublicSellerProfiles(client, columns, sellerId) {
    const sellerIds = Array.isArray(sellerId) ? sellerId.filter(Boolean) : sellerId ? [sellerId] : [];
    const single = typeof sellerId === 'string';
    let query = client.from('public_seller_profiles').select(columns);
    if (sellerIds.length === 1) query = query.eq('id', sellerIds[0]);
    else if (sellerIds.length > 1) query = query.in('id', sellerIds);
    const result = single ? await query.maybeSingle() : await query;
    if (result.error?.code !== 'PGRST205') return result;

    let fallback = client.from('profiles').select(columns)
      .in('role', ['seller', 'admin'])
      .eq('is_active_seller', true);
    if (sellerIds.length === 1) fallback = fallback.eq('id', sellerIds[0]);
    else if (sellerIds.length > 1) fallback = fallback.in('id', sellerIds);
    return single ? fallback.maybeSingle() : fallback;
  }

  window.loadPublicSellerProfiles = loadPublicSellerProfiles;
})();
