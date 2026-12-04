const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeNewsletterSignup } = require('../netlify/functions/_newsletter-validation');

test('newsletter signup normalizes an email after explicit consent', () => {
  assert.deepEqual(normalizeNewsletterSignup({
    email: '  Shopper@Example.test ',
    consent: true,
  }), {
    email: 'shopper@example.test',
    ignored: false,
  });
});

test('newsletter signup rejects an invalid email or missing consent', () => {
  assert.throws(() => normalizeNewsletterSignup({
    email: 'not-an-email',
    consent: true,
  }), /imel ki valab/);
  assert.throws(() => normalizeNewsletterSignup({
    email: 'shopper@example.test',
    consent: false,
  }), /Konsantman/);
});

test('newsletter signup ignores filled honeypot fields without forwarding contact data', () => {
  assert.deepEqual(normalizeNewsletterSignup({
    email: 'not-an-email',
    website: 'bot-filled-this',
  }), { ignored: true });
});

test('newsletter signup rejects addresses longer than the email limit', () => {
  assert.throws(() => normalizeNewsletterSignup({
    email: `${'a'.repeat(243)}@example.test`,
    consent: true,
  }), /imel ki valab/);
});
