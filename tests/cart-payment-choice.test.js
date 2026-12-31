const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('cart exposes both Tranzak payment choices and preserves the choice in checkout', () => {
  const cartModal = fs.readFileSync('_includes/order-modal.html', 'utf8');
  const cartScript = fs.readFileSync('assets/js/cart.js', 'utf8');
  const checkout = fs.readFileSync('checkout.html', 'utf8');

  assert.match(cartModal, /goToCheckout\('moncash'\)/);
  assert.match(cartModal, /goToCheckout\('natcash'\)/);
  assert.match(cartScript, /payment_method=\$\{encodeURIComponent\(paymentMethod\)\}/);
  assert.match(checkout, /get\('payment_method'\)/);
  assert.match(checkout, /input\[name="payment-method"\]\[value="\$\{requestedMethod\}"\]/);
});
