const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://supabase.example.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
process.env.SITE_ORIGIN = 'https://boutiquepiyay.com';
process.env.URL = 'https://boutique-piyay.netlify.app';
process.env.DEPLOY_PRIME_URL = 'https://deploy-preview-123--boutique-piyay.netlify.app';
delete process.env.BREVO_API_KEY;
delete process.env.BREVO_NEWSLETTER_LIST_ID;
delete process.env.BREVO_DOI_TEMPLATE_ID;
delete process.env.BREVO_DOI_REDIRECT_URL;

const { handler } = require('../netlify/functions/newsletter-subscribe');
const originalFetch = global.fetch;

test.afterEach(() => {
  global.fetch = originalFetch;
});

test('newsletter signup stores consent directly in Supabase without Brevo or Auth', async () => {
  const requests = [];
  global.fetch = async (input, init = {}) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.includes('/rpc/consume_newsletter_signup_limit')) {
      return jsonResponse(200, true);
    }
    if (url.includes('/newsletter_subscriptions?on_conflict=email')) {
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected external request: ${url}`);
  };

  const response = await handler(postEvent({
    email: '  Shopper@Example.test ',
    consent: true,
    website: '',
  }, 'https://boutiquepiyay.com'));

  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { subscribed: true });
  const subscription = requests.find(({ url }) => url.includes('/newsletter_subscriptions?'));
  assert.ok(subscription);
  assert.equal(subscription.init.method, 'POST');
  const savedSignup = JSON.parse(subscription.init.body);
  assert.equal(savedSignup.email, 'shopper@example.test');
  assert.equal(savedSignup.status, 'confirmed');
  assert.equal(savedSignup.unsubscribed_at, null);
  assert.equal(savedSignup.updated_at, savedSignup.confirmed_at);
  assert.ok(Number.isFinite(Date.parse(savedSignup.confirmed_at)));
  assert.equal('user_id' in savedSignup, false);
  assert.equal(requests.some(({ url }) => url.includes('api.brevo.com') || url.includes('/auth/v1/')), false);
});

test('newsletter signup does not write without explicit consent', async () => {
  global.fetch = async () => {
    throw new Error('A signup without consent must not contact Supabase.');
  };

  const response = await handler(postEvent({
    email: 'shopper@example.test',
    consent: false,
  }));

  assert.equal(response.statusCode, 400);
  assert.deepEqual(JSON.parse(response.body), { error: 'Konsantman pou resevwa imel la obligatwa.' });
});

test('newsletter signup rejects an origin outside the configured site domains', async () => {
  global.fetch = async () => {
    throw new Error('Rejected origins must not trigger external requests.');
  };

  const response = await handler(postEvent({
    email: 'shopper@example.test',
    consent: true,
  }, 'https://attacker.example'));

  assert.equal(response.statusCode, 403);
  assert.deepEqual(JSON.parse(response.body), { error: 'Origin not allowed' });
});

test('newsletter signup honors the Supabase rate limit before writing the subscription', async () => {
  let subscriptionWritten = false;
  global.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/rpc/consume_newsletter_signup_limit')) return jsonResponse(200, false);
    if (url.includes('/newsletter_subscriptions?')) subscriptionWritten = true;
    throw new Error(`Unexpected request: ${url}`);
  };

  const response = await handler(postEvent({
    email: 'shopper@example.test',
    consent: true,
  }));

  assert.equal(response.statusCode, 429);
  assert.equal(subscriptionWritten, false);
});

function postEvent(body, origin = 'https://boutiquepiyay.com') {
  return {
    httpMethod: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
    },
    body: JSON.stringify(body),
  };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
