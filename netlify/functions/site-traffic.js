const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = process.env.SUPABASE_URL || 'https://letyferfjpxmstohvgcj.supabase.co';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : null;
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (event.httpMethod !== 'POST') return respond(405, { error: 'Method not allowed' }, headers);
  if (!supabase) return respond(503, { error: 'Traffic tracking is not configured' }, headers);
  if (!isSameOrigin(event)) return respond(403, { error: 'Origin not allowed' }, headers);

  let page;
  let visitorId;
  try {
    const body = JSON.parse(event.body || '{}');
    page = typeof body.page === 'string' ? body.page.trim() : '';
    visitorId = typeof body.visitor_id === 'string' ? body.visitor_id.trim() : '';
  } catch {
    return respond(400, { error: 'Invalid request body' }, headers);
  }

  if (!page.startsWith('/') || page.length > 300 || /[?#\s]/.test(page) || !UUID_V4_PATTERN.test(visitorId)) {
    return respond(400, { error: 'Invalid page or visitor identifier' }, headers);
  }

  const { error } = await supabase.from('site_traffic').insert({
    page,
    visit_count: 1,
    visitor_id: visitorId,
  });
  if (error) {
    console.error('Site traffic could not be recorded:', error.message);
    return respond(503, { error: 'Traffic could not be recorded' }, headers);
  }

  return respond(202, { recorded: true }, headers);
};

function isSameOrigin(event) {
  const origin = event.headers?.origin;
  const host = event.headers?.['x-forwarded-host'] || event.headers?.host;
  if (!origin || !host) return false;

  try {
    return new URL(origin).host.toLowerCase() === host.split(',')[0].trim().toLowerCase();
  } catch {
    return false;
  }
}

function respond(statusCode, body, headers) {
  return { statusCode, headers, body: JSON.stringify(body) };
}
