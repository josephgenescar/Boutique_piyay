const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');

process.env.SUPABASE_URL = 'https://supabase.example.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

const { handler } = require('../netlify/functions/site-traffic');
const originalFetch = global.fetch;
const visitorId = 'c0a80123-4567-4abc-8def-0123456789ab';

test.afterEach(() => {
  global.fetch = originalFetch;
});

test('records a same-origin page view with only the page path and anonymous ID', async () => {
  const requests = [];
  global.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    return new Response(null, { status: 201 });
  };

  const response = await handler(postEvent({ page: '/pwodwi/sab/', visitor_id: visitorId }));

  assert.equal(response.statusCode, 202);
  assert.deepEqual(JSON.parse(response.body), { recorded: true });
  const insert = requests.find(({ url }) => url.includes('/rest/v1/site_traffic'));
  assert.ok(insert);
  assert.equal(insert.init.method, 'POST');
  assert.deepEqual(JSON.parse(insert.init.body), {
    page: '/pwodwi/sab/',
    visit_count: 1,
    visitor_id: visitorId,
  });
});

test('rejects a foreign origin and malformed visitor input without writing', async () => {
  let requestSent = false;
  global.fetch = async () => {
    requestSent = true;
    throw new Error('Rejected traffic events must not be written.');
  };

  const foreignOrigin = await handler(postEvent(
    { page: '/', visitor_id: visitorId },
    'https://attacker.example'
  ));
  const invalidVisitor = await handler(postEvent({
    page: '/?email=private@example.test',
    visitor_id: 'not-a-uuid',
  }));

  assert.equal(foreignOrigin.statusCode, 403);
  assert.equal(invalidVisitor.statusCode, 400);
  assert.equal(requestSent, false);
});

test('visitor tracker skips admin pages and records only the pathname', () => {
  const script = fs.readFileSync(
    path.join(__dirname, '..', 'assets', 'js', 'site-traffic.js'),
    'utf8'
  );
  const calls = [];
  const localStorageValues = new Map();
  const context = {
    document: { body: { classList: { contains: () => false } } },
    window: { location: { pathname: '/pwodwi/sab/' } },
    localStorage: {
      getItem: (key) => localStorageValues.get(key) || null,
      setItem: (key, value) => localStorageValues.set(key, value),
    },
    crypto: { randomUUID: () => visitorId },
    fetch: (...args) => { calls.push(args); return Promise.resolve(); },
    console,
  };

  runInNewContext(script, context);

  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/.netlify/functions/site-traffic');
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    page: '/pwodwi/sab/',
    visitor_id: visitorId,
  });

  context.document.body.classList.contains = () => true;
  runInNewContext(script, context);
  assert.equal(calls.length, 1);
});

function postEvent(body, origin = 'https://boutiquepiyay.com') {
  return {
    httpMethod: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
      host: 'boutiquepiyay.com',
    },
    body: JSON.stringify(body),
  };
}
