const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const headerAuthSource = fs.readFileSync(
  path.join(__dirname, '..', 'assets', 'js', 'header-auth.js'),
  'utf8'
);

async function getDashboardLink(profile) {
  const elements = {
    authLinks: { style: {} },
    userInfo: { style: {} },
    'btn-merchant-dash': { style: {}, href: '', textContent: '' },
    'nav-sell-link': { style: {} }
  };
  const supabaseAuth = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: 'test-user' } } } };
      },
      onAuthStateChange() {}
    },
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async single() { return { data: profile, error: null }; }
      };
    }
  };
  const context = {
    window: {
      supabase: { createClient: () => supabaseAuth },
      t: (key) => key
    },
    document: {
      addEventListener() {},
      getElementById(id) { return elements[id] || null; }
    },
    console
  };
  vm.runInNewContext(headerAuthSource, context);
  await context.updateHeaderAuth();
  return elements['btn-merchant-dash'];
}

test('active sellers and administrators can return to the dashboard from the site header', async () => {
  for (const profile of [
    { role: 'seller', is_active_seller: true },
    { role: 'admin', is_active_seller: false }
  ]) {
    const dashboardLink = await getDashboardLink(profile);
    assert.equal(dashboardLink.style.display, 'flex');
    assert.equal(dashboardLink.href, '/dashboard.html');
  }
});
