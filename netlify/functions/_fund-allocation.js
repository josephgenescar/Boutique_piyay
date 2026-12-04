function toCents(value, field) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) throw new TypeError(`Invalid financial amount: ${field}`);
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents)) throw new RangeError(`Financial amount is out of range: ${field}`);
  return cents;
}

function calculateOrderFundAllocation(items) {
  const totals = { gross: 0, platform: 0, supplier: 0, affiliate: 0 };
  const allocations = items.map((item) => {
    const gross = toCents(item.line_total, 'line_total');
    const commission = toCents(item.commission_amount, 'commission_amount');
    const affiliate = toCents(item.affiliate_amount, 'affiliate_amount');
    const supplier = toCents(item.supplier_net, 'supplier_net');
    const model = item.commission_allocation_model || 'split';
    if (!['split', 'legacy_additive'].includes(model)) {
      throw new Error(`Unknown commission allocation model: ${model}`);
    }

    const platform = model === 'legacy_additive' ? commission : commission - affiliate;
    if (platform < 0 || affiliate < 0 || supplier < 0
      || gross !== platform + supplier + affiliate) {
      throw new Error('Order item fund allocation does not match its gross amount.');
    }

    totals.gross += gross;
    totals.platform += platform;
    totals.supplier += supplier;
    totals.affiliate += affiliate;
    return {
      product_id: item.product_id,
      quantity: Number(item.quantity),
      gross: gross / 100,
      platform: platform / 100,
      supplier: supplier / 100,
      affiliate: affiliate / 100
    };
  });

  return {
    gross: totals.gross / 100,
    platform: totals.platform / 100,
    supplier: totals.supplier / 100,
    affiliate: totals.affiliate / 100,
    items: allocations
  };
}

module.exports = { calculateOrderFundAllocation };
