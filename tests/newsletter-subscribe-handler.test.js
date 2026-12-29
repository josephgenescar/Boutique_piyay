const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
process.env.BREVO_API_KEY = 'test-brevo-api-key';
process.env.BREVO_NEWSLETTER_LIST_ID = '42';
process.env.BREVO_DOI_TEMPLATE_ID = '7';
process.env.SITE_ORIGIN = 'https://boutiquepiyay.com';
process.env.URL = 'https://boutique-piyay.netlify.app';
process.env.DEPLOY_PRIME_URL = 'https://deploy-preview-123--boutique-piyay.netlify.app';
delete process.env.BREVO_DOI_REDIRECT_URL;

const { handler } = require('../netlify/functions/newsletter-subscribe');
const originalFetch = global.fetch;

test.afterEach(() => {
  global.fetch = originalFetch;
});

test('anonymous DOI confirmation synchronizes the confirmed status to Supabase', async () => {
  let subscriptionWrite;
  global.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/v3/contacts/')) {
      return jsonResponse(200, { listIds: [42], emailBlacklisted: false });
    }
    if (url.includes('/newsletter_subscriptions?email=')) {
      return jsonResponse(200, []);
    }
    if (url.includes('/newsletter_subscriptions?on_conflict=email')) {
      subscriptionWrite = JSON.parse(init.body);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const response = await handler(postEvent({
    action: 'sync_confirmation',
    email: '  shopper@example.test ',
    consent: true,
    confirmation_token: confirmationToken('shopper@example.test'),
  }));

  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { synced: true });
  assert.equal(subscriptionWrite.email, 'shopper@example.test');
  assert.equal(subscriptionWrite.status, 'confirmed');
});

test('anonymous confirmation rejects an invalid token before contacting Brevo', async () => {
  global.fetch = async () => {
    throw new Error('An invalid token must not trigger external requests.');
  };

  const response = await handler(postEvent({
    action: 'sync_confirmation',
    email: 'shopper@example.test',
    consent: true,
    confirmation_token: 'invalid',
  }));

  assert.equal(response.statusCode, 401);
});

test('newsletter DOI redirect carries the email in a URL fragment', async () => {
  let doiRequest;
  global.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/rpc/consume_newsletter_signup_limit')) {
      return jsonResponse(200, true);
    }
    if (url.includes('/newsletter_subscriptions?email=')) {
      return jsonResponse(200, []);
    }
    if (url.includes('/newsletter_subscriptions?on_conflict=email')) {
      return new Response(null, { status: 204 });
    }
    if (url.includes('/v3/contacts/doubleOptinConfirmation')) {
      doiRequest = JSON.parse(init.body);
      return jsonResponse(201, {});
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const response = await handler(postEvent({
    email: 'Shopper@Example.test',
    consent: true,
    website: '',
  }));

  assert.equal(response.statusCode, 202);
  const redirectUrl = new URL(doiRequest.redirectionUrl);
  assert.equal(redirectUrl.search, '');
  assert.equal(
    new URLSearchParams(redirectUrl.hash.slice(1)).get('newsletter_email'),
    'shopper@example.test',
  );
  assert.equal(
    new URLSearchParams(redirectUrl.hash.slice(1)).get('newsletter_token'),
    confirmationToken('shopper@example.test'),
  );
});

test('newsletter signup accepts the current Netlify deploy origin', async () => {
  let doiRequest;
  global.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/rpc/consume_newsletter_signup_limit')) {
      return jsonResponse(200, true);
    }
    if (url.includes('/newsletter_subscriptions?email=')) {
      return jsonResponse(200, []);
    }
    if (url.includes('/newsletter_subscriptions?on_conflict=email')) {
      return new Response(null, { status: 204 });
    }
    if (url.includes('/v3/contacts/doubleOptinConfirmation')) {
      doiRequest = JSON.parse(init.body);
      return jsonResponse(201, {});
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const response = await handler({
    ...postEvent({ email: 'shopper@example.test', consent: true, website: '' }),
    headers: {
      'content-type': 'application/json',
      origin: 'https://deploy-preview-123--boutique-piyay.netlify.app',
    },
  });

  assert.equal(response.statusCode, 202);
  assert.equal(
    response.headers['Access-Control-Allow-Origin'],
    'https://deploy-preview-123--boutique-piyay.netlify.app',
  );
  assert.ok(doiRequest);
});

test('newsletter signup rejects an origin outside the configured site domains', async () => {
  global.fetch = async () => {
    throw new Error('Rejected origins must not trigger external requests.');
  };

  const response = await handler({
    ...postEvent({ email: 'shopper@example.test', consent: true }),
    headers: {
      'content-type': 'application/json',
      origin: 'https://attacker.example',
    },
  });

  assert.equal(response.statusCode, 403);
  assert.deepEqual(JSON.parse(response.body), { error: 'Origin not allowed' });
});

function postEvent(body) {
  return {
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function confirmationToken(email) {
  return crypto.createHmac('sha256', process.env.SUPABASE_SERVICE_ROLE_KEY)
    .update(`newsletter-confirmation:${email}`)
    .digest('hex');
}
