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
  return {
    dashboardLink: elements['btn-merchant-dash'],
    sellerLink: elements['nav-sell-link']
  };
}

test('active sellers and administrators can access the dashboard and active admin shops get the seller link', async () => {
  const seller = await getDashboardLink({ role: 'seller', is_active_seller: true });
  assert.equal(seller.dashboardLink.style.display, 'flex');
  assert.equal(seller.dashboardLink.href, '/dashboard.html');
  assert.equal(seller.sellerLink.style.display, 'inline-block');

  const adminWithShop = await getDashboardLink({ role: 'admin', is_active_seller: true });
  assert.equal(adminWithShop.dashboardLink.style.display, 'flex');
  assert.equal(adminWithShop.dashboardLink.href, '/dashboard.html');
  assert.equal(adminWithShop.sellerLink.style.display, 'inline-block');

  const adminWithoutShop = await getDashboardLink({ role: 'admin', is_active_seller: false });
  assert.equal(adminWithoutShop.dashboardLink.style.display, 'flex');
  assert.equal(adminWithoutShop.sellerLink.style.display, 'none');
});
