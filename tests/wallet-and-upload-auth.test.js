const assert = require('node:assert/strict');
const test = require('node:test');

process.env.DATABASE_URL = 'postgres://test';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.SITE_ORIGIN = 'https://boutiquepiyay.com';
process.env.IMAGEKIT_PUBLIC_KEY = 'test-public-key';
process.env.IMAGEKIT_PRIVATE_KEY = 'test-private-key';
process.env.IMAGEKIT_URL_ENDPOINT = 'https://ik.example.com';

const queryCalls = [];
const sql = async (strings, ...values) => {
  queryCalls.push({ query: strings.join('?'), values });
  return [{ user_id: 'seller-user', balance: 1000 }];
};
sql.begin = async (callback) => callback(sql);

let profileRole = 'seller';
let imagekitCalls = 0;
let imagekitExpire;
const supabaseClient = {
  auth: {
    getUser: async (token) => token === 'valid-token'
      ? { data: { user: { id: 'seller-user' } }, error: null }
      : { data: { user: null }, error: new Error('Invalid token') }
  },
  from: () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({ data: { role: profileRole }, error: null })
      })
    })
  })
};

function mockModule(name, exports) {
  const modulePath = require.resolve(name);
  const original = require.cache[modulePath];
  require.cache[modulePath] = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports
  };
  return () => {
    if (original) require.cache[modulePath] = original;
    else delete require.cache[modulePath];
  };
}

const restorePostgres = mockModule('postgres', () => sql);
let supabaseClientOptions;
const restoreSupabase = mockModule('@supabase/supabase-js', {
  createClient: (_url, _key, options) => {
    supabaseClientOptions = options;
    return supabaseClient;
  }
});
const restoreImageKit = mockModule('imagekit', class ImageKit {
  constructor() {}
  getAuthenticationParameters(token, expire) {
    imagekitCalls += 1;
    imagekitExpire = expire;
    return { token: 'upload-token', expire: 123, signature: 'signature' };
  }
});

const walletPath = require.resolve('../netlify/functions/wallet');
const uploadAuthPath = require.resolve('../netlify/functions/auth');
delete require.cache[walletPath];
delete require.cache[uploadAuthPath];
const wallet = require(walletPath);
const uploadAuth = require(uploadAuthPath);

test('wallet rejects requests without a verified bearer token', async () => {
  queryCalls.length = 0;
  const response = await wallet.handler({
    path: '/.netlify/functions/wallet/me',
    httpMethod: 'GET',
    headers: {},
    queryStringParameters: { userId: 'attacker-user' }
  });

  assert.equal(response.statusCode, 401);
  assert.equal(queryCalls.length, 0);
});

test('wallet uses the authenticated user instead of a query-string userId', async () => {
  queryCalls.length = 0;
  const response = await wallet.handler({
    path: '/.netlify/functions/wallet/me',
    httpMethod: 'GET',
    headers: { authorization: 'Bearer valid-token' },
    queryStringParameters: { userId: 'attacker-user' }
  });

  assert.equal(response.statusCode, 200);
  assert.ok(queryCalls[0].values.includes('seller-user'));
  assert.ok(!queryCalls[0].values.includes('attacker-user'));
});

test('upload authorization is limited to seller and admin profiles', async () => {
  profileRole = 'customer';
  imagekitCalls = 0;
  const response = await uploadAuth.handler({
    httpMethod: 'GET',
    headers: { authorization: 'Bearer valid-token' }
  });

  assert.equal(response.statusCode, 403);
  assert.equal(imagekitCalls, 0);
  profileRole = 'seller';
});

test('upload authorization configures the Node WebSocket transport for Supabase', () => {
  assert.equal(supabaseClientOptions.realtime.transport, require('ws'));
});

test('upload authorization identifies missing ImageKit environment variable names', async () => {
  const previousSettings = {
    publicKey: process.env.IMAGEKIT_PUBLIC_KEY,
    privateKey: process.env.IMAGEKIT_PRIVATE_KEY,
    urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT
  };
  delete process.env.IMAGEKIT_PUBLIC_KEY;
  delete process.env.IMAGEKIT_PRIVATE_KEY;
  delete process.env.IMAGEKIT_URL_ENDPOINT;
  imagekitCalls = 0;

  try {
    const response = await uploadAuth.handler({
      httpMethod: 'GET',
      headers: { authorization: 'Bearer valid-token' }
    });

    assert.equal(response.statusCode, 500);
    const { error } = JSON.parse(response.body);
    assert.match(error, /IMAGEKIT_PUBLIC_KEY/);
    assert.match(error, /IMAGEKIT_PRIVATE_KEY/);
    assert.match(error, /IMAGEKIT_URL_ENDPOINT/);
    assert.equal(imagekitCalls, 0);
  } finally {
    for (const [key, value] of [
      ['IMAGEKIT_PUBLIC_KEY', previousSettings.publicKey],
      ['IMAGEKIT_PRIVATE_KEY', previousSettings.privateKey],
      ['IMAGEKIT_URL_ENDPOINT', previousSettings.urlEndpoint]
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('seller upload authorization is short-lived and rejects untrusted origins', async () => {
  imagekitCalls = 0;
  const now = Math.floor(Date.now() / 1000);
  const authorized = await uploadAuth.handler({
    httpMethod: 'GET',
    headers: {
      authorization: 'Bearer valid-token',
      origin: 'https://boutiquepiyay.com'
    }
  });
  assert.equal(authorized.statusCode, 200);
  assert.equal(authorized.headers['Access-Control-Allow-Origin'], 'https://boutiquepiyay.com');
  assert.ok(imagekitExpire > now && imagekitExpire <= now + 300);
  assert.equal(imagekitCalls, 1);

  const rejected = await uploadAuth.handler({
    httpMethod: 'GET',
    headers: {
      authorization: 'Bearer valid-token',
      origin: 'https://attacker.example'
    }
  });
  assert.equal(rejected.statusCode, 403);
  assert.equal(imagekitCalls, 1);
});

test.after(() => {
  restorePostgres();
  restoreSupabase();
  restoreImageKit();
  delete require.cache[walletPath];
  delete require.cache[uploadAuthPath];
});
