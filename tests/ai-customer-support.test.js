const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const {
  normalizeMessage,
  safeImageUrl,
  searchCatalog,
  getSupportReply,
  loadSystemPrompt,
  askGroq,
  handler
} = require('../netlify/functions/ai-chat');

test('AI function initializes Supabase Realtime with Node-compatible WebSocket transport', () => {
  const functionPath = path.resolve(__dirname, '../netlify/functions/ai-chat.js');
  const result = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(functionPath)})`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key'
    }
  });

  assert.equal(result.status, 0, result.stderr);
});

test('customer payment guidance offers Tranzak MonCash and NatCash and warns not to pay the seller directly', () => {
  const creoleReply = getSupportReply('Kijan m peye ak MonCash?', 'ht').toLowerCase();
  const frenchReply = getSupportReply('Comment payer par NatCash ?', 'fr').toLowerCase();

  assert.match(creoleReply, /tranzak moncash oswa natcash htg/);
  assert.match(creoleReply, /pa peye vandè a dirèkteman/);
  assert.match(frenchReply, /propose tranzak moncash ou natcash htg/);
  assert.match(frenchReply, /ne payez pas directement le vendeur/);
});

test('AI prompt file contains the current payment policy and safe-response rules', () => {
  const prompt = loadSystemPrompt();
  assert.match(prompt, /Pa janm di kliyan an peye vandè a dirèkteman/i);
  assert.match(prompt, /Pa voye HTML/i);
  assert.match(prompt, /mande l si li vle achte, vin machann, oswa vin afilye/i);
  assert.match(prompt, /frè enskripsyon an se 1,000 HTG yon sèl fwa sou Tranzak/i);
  assert.match(prompt, /enskripsyon an gratis/i);
});

test('AI gives verified next steps for seller, affiliate, and new-member onboarding', () => {
  const sellerReply = getSupportReply('Mwen vle vin machann, kijan pou m kòmanse?', 'ht');
  const affiliateReply = getSupportReply('Mwen vle vin afilye, kijan pou m kòmanse?', 'ht');
  const newMemberReply = getSupportReply('Mwen nouvo, ki sa mwen ka fè sou sit la?', 'ht');

  assert.match(sellerReply, /signup\.html\?role=seller/);
  assert.match(sellerReply, /1,000 HTG/);
  assert.match(sellerReply, /Apwobasyon pa otomatik/);
  assert.match(affiliateReply, /affiliate\.html/);
  assert.match(affiliateReply, /enskripsyon an gratis/);
  assert.match(newMemberReply, /achte, vann oswa vin afilye/);
});

test('AI answers login, password, notification, and stock questions without inventing account access', () => {
  assert.match(getSupportReply('Mwen blije modpas mwen, kijan pou m rekipere li?', 'ht'), /\/login\.html/);
  assert.match(getSupportReply('Comment me connecter ?', 'fr'), /\/login\.html/);
  assert.match(getSupportReply('Kijan pou m aktive son ak notification?', 'ht'), /klike klòch la/);
  assert.match(getSupportReply('Èske pwodwi sa a toujou an stock?', 'fr'), /fiche du produit/);
});

test('message normalization removes control characters and trims input', () => {
  assert.equal(normalizeMessage('  Bonjou\u0000\u0007  '), 'Bonjou');
  assert.equal(normalizeMessage({ message: 'no' }), '');
});

test('product image URLs allow HTTPS and same-site paths only', () => {
  assert.equal(safeImageUrl('https://ik.imagekit.io/bp/item.webp'), 'https://ik.imagekit.io/bp/item.webp');
  assert.equal(safeImageUrl('/assets/images/item.jpg'), '/assets/images/item.jpg');
  assert.equal(safeImageUrl('//evil.example/image.png'), '');
  assert.equal(safeImageUrl('javascript:alert(1)'), '');
  assert.equal(safeImageUrl('data:image/svg+xml,<svg/>'), '');
  assert.equal(safeImageUrl('http://example.com/image.png'), '');
});

test('server catalog search ranks real matches and returns only structured product data', () => {
  const catalog = [
    { id: 'one', title: 'Telephone Android', price: 12000, image_url: 'https://img.example/phone.webp', category: 'Electronique', seller_name: 'Boutik A' },
    { id: 'two', title: 'Robe rouge', price: 2500, image_url: 'https://img.example/dress.webp', category: 'Habillement', seller_name: 'Boutik B' }
  ];

  assert.deepEqual(searchCatalog('Mwen ap chèche telephone Android', catalog), [catalog[0]]);
  assert.deepEqual(searchCatalog('pwodwi ki pa egziste', catalog), []);
  assert.deepEqual(searchCatalog('Quels produits sont disponibles ?', catalog), catalog);
});

test('AI endpoint answers payment questions from verified policy without model or browser catalog', async () => {
  const response = await handler({
    httpMethod: 'POST',
    headers: {
      origin: 'https://boutiquepiyay.com',
      'x-nf-client-connection-ip': 'ai-support-payment-test'
    },
    body: JSON.stringify({
      message: 'Kijan m ka peye ak MonCash?',
      lang: 'ht',
      catalog: [{ title: 'Fo pwodwi', price: 1, image: 'javascript:alert(1)' }]
    })
  });
  const result = JSON.parse(response.body);

  assert.equal(response.statusCode, 200);
  assert.match(result.reply, /Tranzak MonCash oswa NatCash HTG/);
  assert.match(result.reply, /Pa peye vandè a dirèkteman/);
  assert.deepEqual(result.products, []);
});

test('AI reports a missing Groq key instead of returning a success-shaped fallback', async () => {
  const previousKey = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    await assert.rejects(askGroq('Bonjou', 'ht'), /GROQ_API_KEY is not configured/);
  } finally {
    if (previousKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousKey;
  }
});

test('AI uses the active Groq replacement model for general answers', async () => {
  const previousKey = process.env.GROQ_API_KEY;
  const previousFetch = global.fetch;
  process.env.GROQ_API_KEY = 'test-groq-key';
  let requestBody;
  global.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'Repons tès.' } }] })
    };
  };
  try {
    assert.equal(await askGroq('Bonjou', 'ht'), 'Repons tès.');
    assert.equal(requestBody.model, 'openai/gpt-oss-20b');
  } finally {
    if (previousKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousKey;
    global.fetch = previousFetch;
  }
});

test('AI logs a useful Groq HTTP status without exposing the API key', async () => {
  const previousKey = process.env.GROQ_API_KEY;
  const previousFetch = global.fetch;
  process.env.GROQ_API_KEY = ' test-groq-key ';
  global.fetch = async () => ({ ok: false, status: 401 });
  try {
    await assert.rejects(askGroq('Bonjou', 'ht'), /Groq returned 401/);
  } finally {
    if (previousKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousKey;
    global.fetch = previousFetch;
  }
});