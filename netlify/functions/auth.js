const ImageKit = require('imagekit');
const ws = require('ws');
const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceKey
  ? createClient(supabaseUrl, serviceKey, { realtime: { transport: ws } })
  : null;
const allowedOrigins = (process.env.SITE_ORIGIN || 'https://boutiquepiyay.com')
  .split(',').map((origin) => origin.trim()).filter(Boolean);

exports.handler = async (event) => {
  const origin = event.headers.origin || event.headers.Origin || '';
  const allowedOrigin = allowedOrigins.includes(origin)
    || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const headers = {
    ...(allowedOrigin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Content-Type': 'application/json'
  };
  if (origin && !allowedOrigin) return respond(403, { error: 'Origin not allowed' }, headers);
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers };
  if (event.httpMethod !== 'GET') return respond(405, { error: 'Method not allowed' }, headers);
  if (!supabase) return respond(500, { error: 'Upload authorization is not configured' }, headers);

  const authorization = event.headers.authorization || event.headers.Authorization || '';
  const token = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!token) return respond(401, { error: 'Login required' }, headers);
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData?.user) return respond(401, { error: 'Invalid login session' }, headers);

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', authData.user.id)
    .maybeSingle();
  if (profileError) {
    console.error('Could not verify upload role:', profileError.message);
    return respond(500, { error: 'Could not verify upload permissions' }, headers);
  }
  if (!['seller', 'admin'].includes(profile?.role)) {
    return respond(403, { error: 'Seller access required' }, headers);
  }

  const publicKey = (process.env.IMAGEKIT_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.IMAGEKIT_PRIVATE_KEY || '').trim();
  const urlEndpoint = (process.env.IMAGEKIT_URL_ENDPOINT || '').trim();

  const missingImageKitSettings = [
    !publicKey && 'IMAGEKIT_PUBLIC_KEY',
    !privateKey && 'IMAGEKIT_PRIVATE_KEY',
    !urlEndpoint && 'IMAGEKIT_URL_ENDPOINT'
  ].filter(Boolean);
  if (missingImageKitSettings.length) {
    return respond(500, {
      error: `Konfigirasyon ImageKit la manke: ${missingImageKitSettings.join(', ')}. Mete yo nan anviwònman Netlify yo.`
    }, headers);
  }

  const imagekit = new ImageKit({
    publicKey,
    privateKey,
    urlEndpoint
  });

  try {
    const expire = Math.floor(Date.now() / 1000) + 5 * 60;
    const authenticationParameters = imagekit.getAuthenticationParameters(undefined, expire);
    return respond(200, { ...authenticationParameters, publicKey }, headers);
  } catch (err) {
    console.error('Could not generate ImageKit upload authorization.');
    return respond(500, {
      error: 'Nou pa kapab jenere otorizasyon ImageKit la. Verifye kle yo ak URL endpoint la.'
    }, headers);
  }
};

function respond(statusCode, payload, headers) {
  return { statusCode, headers, body: JSON.stringify(payload) };
}
