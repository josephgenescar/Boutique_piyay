function toCents(value, field) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) throw new TypeError(`Invalid financial amount: ${field}`);
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents)) throw new RangeError(`Financial amount is out of range: ${field}`);
  return cents;
}

function calculatePayoutFee(amount, method, rates) {
  const grossCents = toCents(amount, 'payout_amount');
  const rate = method === 'moncash'
    ? Number(rates?.moncash_withdrawal_fee_rate)
    : method === 'natcash'
      ? Number(rates?.natcash_withdrawal_fee_rate)
      : null;
  if (rate === null || !Number.isFinite(rate) || rate < 0 || rate > 1) {
    return { gross: grossCents / 100, rate: null, fee: null, net: null };
  }
  const feeCents = Math.round(grossCents * rate);
  return {
    gross: grossCents / 100,
    rate,
    fee: feeCents / 100,
    net: (grossCents - feeCents) / 100
  };
}

function calculateSellerSaleBreakdown(price, affiliateRate, rates, paymentMethod = 'moncash') {
  const grossCents = toCents(price, 'sale_price');
  const rate = Number(affiliateRate || 0);
  const collectionRate = Number(rates?.tranzak_collection_fee_rate);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1
    || !Number.isFinite(collectionRate) || collectionRate < 0 || collectionRate > 1) {
    throw new RangeError('Sale fee rates must be between 0 and 100 percent.');
  }
  const affiliateCents = Math.round(grossCents * rate);
  const collectionFeeCents = ['moncash', 'natcash'].includes(paymentMethod)
    ? Math.round(grossCents * collectionRate)
    : 0;
  const sellerCents = grossCents - affiliateCents - collectionFeeCents;
  if (sellerCents < 0) {
    throw new RangeError('Affiliate commission and collection fee exceed the sale price.');
  }
  const moncashWithdrawal = calculatePayoutFee(sellerCents / 100, 'moncash', rates);
  const natcashWithdrawal = calculatePayoutFee(sellerCents / 100, 'natcash', rates);
  return {
    gross: grossCents / 100,
    affiliate_commission: affiliateCents / 100,
    collection_fee: collectionFeeCents / 100,
    seller_before_withdrawal: sellerCents / 100,
    moncash_net: moncashWithdrawal.net,
    natcash_net: natcashWithdrawal.net
  };
}

module.exports = { calculatePayoutFee, calculateSellerSaleBreakdown };
