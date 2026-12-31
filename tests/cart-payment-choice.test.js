const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('cart exposes both Tranzak payment choices and preserves the choice in checkout', () => {
  const cartModal = fs.readFileSync('_includes/order-modal.html', 'utf8');
  const cartScript = fs.readFileSync('assets/js/cart.js', 'utf8');
  const checkout = fs.readFileSync('checkout.html', 'utf8');

  assert.match(cartModal, /goToCheckout\('moncash'\)/);
  assert.match(cartModal, /goToCheckout\('natcash'\)/);
  assert.match(cartModal, /assets\/images\/moncash-logo\.png/);
  assert.match(cartModal, /assets\/images\/natcash-logo\.png/);
  assert.match(cartScript, /payment_method=\$\{encodeURIComponent\(paymentMethod\)\}/);
  assert.match(checkout, /get\('payment_method'\)/);
  assert.match(checkout, /input\[name="payment-method"\]\[value="\$\{requestedMethod\}"\]/);
  assert.match(checkout, /assets\/images\/moncash-logo\.png/);
  assert.match(checkout, /assets\/images\/natcash-logo\.png/);
  assert.doesNotMatch(cartScript, /louvri adrès Netlify Dev la/);
  assert.doesNotMatch(checkout, /louvri adrès Netlify Dev la/);
});

test('seller registration, subscription, and promotion choices use the supplied payment logos', () => {
  const registration = fs.readFileSync('vendor-registration-payment.html', 'utf8');
  const dashboard = fs.readFileSync('dashboard.html', 'utf8');

  for (const brand of ['moncash', 'natcash']) {
    const logo = `assets/images/${brand}-logo.png`;
    assert.ok(registration.includes(logo));
    assert.ok(dashboard.includes(logo));
    assert.ok(fs.existsSync(`assets/images/${brand}-logo.png`));
  }
  assert.match(dashboard, /dashboardText\('promote_product'/);
  assert.match(dashboard, /togglePromotionPaymentOptions\(/);
  assert.match(dashboard, /aria-expanded="false"/);
  assert.match(dashboard, /class="product-monetization-actions promotion-payment-options" hidden/);
  assert.match(dashboard, /startPaidPromotion\('[^']+', 'moncash', this\)/);
  assert.match(dashboard, /startPaidPromotion\('[^']+', 'natcash', this\)/);
});
