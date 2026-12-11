const postgres = require('postgres');
const { createClient } = require('@supabase/supabase-js');

const sql = postgres(process.env.DATABASE_URL, { ssl: 'require' });
const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceKey ? createClient(supabaseUrl, serviceKey) : null;
const allowedOrigins = (process.env.SITE_ORIGIN || 'https://boutique-piyay.netlify.app')
  .split(',').map((origin) => origin.trim()).filter(Boolean);

exports.handler = async (event) => {
  const path = event.path.split('/').pop();
  const method = event.httpMethod;
  const origin = event.headers.origin || event.headers.Origin || '';
  const allowedOrigin = allowedOrigins.includes(origin)
    || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const headers = {
    ...(allowedOrigin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Content-Type': 'application/json'
  };

  if (origin && !allowedOrigin) return respond(403, { error: 'Origin not allowed' }, headers);
  if (method === 'OPTIONS') return { statusCode: 204, headers };
  if (!['GET', 'POST'].includes(method)) return respond(405, { error: 'Method not allowed' }, headers);
  if (!supabase) return respond(500, { error: 'Wallet service is not configured' }, headers);

  try {
    const authorization = event.headers.authorization || event.headers.Authorization || '';
    const token = authorization.replace(/^Bearer\s+/i, '').trim();
    if (!token) return respond(401, { error: 'Login required' }, headers);
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !authData?.user) return respond(401, { error: 'Invalid login session' }, headers);
    const userId = authData.user.id;

    if (method === 'GET' && path === 'me') {
      const [wallet] = await sql`SELECT * FROM wallets WHERE user_id = ${userId}`;
      return wallet
        ? respond(200, wallet, headers)
        : respond(404, { error: 'Wallet not found' }, headers);
    }

    if (method === 'GET' && path === 'transactions') {
      const transactions = await sql`
        SELECT t.*, o.product_title
        FROM transactions t
        LEFT JOIN orders o ON t.order_id = o.id
        WHERE t.wallet_id = (SELECT id FROM wallets WHERE user_id = ${userId})
        ORDER BY t.created_at DESC LIMIT 50`;
      return respond(200, transactions, headers);
    }

    if (method === 'POST' && path === 'withdraw') {
      let amount;
      try {
        amount = JSON.parse(event.body || '{}').amount;
      } catch {
        return respond(400, { error: 'Invalid JSON body' }, headers);
      }
      if (!Number.isSafeInteger(amount) || amount < 500) {
        return respond(400, { error: 'Minimum withdrawal is 500 HTG' }, headers);
      }

      const result = await sql.begin(async (transaction) => {
        const [wallet] = await transaction`SELECT id FROM wallets WHERE user_id = ${userId} FOR UPDATE`;
        if (!wallet) return { statusCode: 404, payload: { error: 'Wallet not found' } };

        const [updatedWallet] = await transaction`
          UPDATE wallets
          SET balance = balance - ${amount}, total_withdrawn = total_withdrawn + ${amount}
          WHERE id = ${wallet.id} AND balance >= ${amount}
          RETURNING id`;
        if (!updatedWallet) {
          return { statusCode: 400, payload: { error: 'Insufficient balance' } };
        }

        await transaction`
          INSERT INTO transactions (wallet_id, type, amount, status, description)
          VALUES (${wallet.id}, 'withdrawal', ${amount}, 'pending', 'Demann retrè')`;
        return { statusCode: 200, payload: { message: 'Demann retrè voye!' } };
      });

      return respond(result.statusCode, result.payload, headers);
    }

    return respond(404, { error: 'Route not found' }, headers);
  } catch (err) {
    console.error('Wallet request failed:', err.message);
    return respond(500, { error: 'Wallet request failed' }, headers);
  }
};

function respond(statusCode, payload, headers) {
  return { statusCode, headers, body: JSON.stringify(payload) };
}
