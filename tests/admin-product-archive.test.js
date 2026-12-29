const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const adminHtml = fs.readFileSync('admin-stats.html', 'utf8').replace(/\r\n/g, '\n');
const deleteFunctionMatch = adminHtml.match(
  /  async function deleteProduct\(id\) \{[\s\S]*?\n  \}\n\n  async function markAsRead/
);
assert.ok(deleteFunctionMatch, 'admin product deletion function should exist');
const deleteProductSource = deleteFunctionMatch[0].replace(/\n\n  async function markAsRead$/, '');

function createDeleteProduct({ deleteResult, archiveResult }) {
  let archivePayload;
  const toasts = [];
  let reloadCount = 0;
  const deleteQuery = {
    eq() { return this; },
    select() { return this; },
    maybeSingle: async () => deleteResult
  };
  const archiveQuery = {
    eq() { return this; },
    is() { return this; },
    select() { return this; },
    maybeSingle: async () => archiveResult
  };
  const supA = {
    from(table) {
      assert.equal(table, 'user_products');
      return {
        delete: () => deleteQuery,
        update: (payload) => {
          archivePayload = payload;
          return archiveQuery;
        }
      };
    }
  };
  const deleteProduct = new Function(
    'supA',
    'showToast',
    'loadAdminData',
    'confirm',
    'console',
    `${deleteProductSource}; return deleteProduct;`
  )(
    supA,
    (...args) => toasts.push(args),
    async () => { reloadCount += 1; },
    () => true,
    { log() {}, error() {} }
  );
  return {
    deleteProduct,
    getArchivePayload: () => archivePayload,
    toasts,
    getReloadCount: () => reloadCount
  };
}

test('admin archives an ordered product and preserves its order history', async () => {
  const result = createDeleteProduct({
    deleteResult: { data: null, error: { code: '23503', message: 'orders_product_id_fkey' } },
    archiveResult: { data: { id: 'product-1' }, error: null }
  });

  await result.deleteProduct('product-1');

  assert.equal(result.getArchivePayload().is_approved, false);
  assert.equal(result.getArchivePayload().stock, 0);
  assert.equal(result.getArchivePayload().is_boosted, false);
  assert.equal(result.getArchivePayload().is_flash_sale, false);
  assert.ok(result.getArchivePayload().archived_at);
  assert.equal(result.getReloadCount(), 1);
  assert.equal(result.toasts[0][1], 'success');
  assert.match(result.toasts[0][0], /konsève istwa kòmand yo/);
});

test('admin reports an archive failure instead of showing a successful deletion', async () => {
  const result = createDeleteProduct({
    deleteResult: { data: null, error: { code: '23503', message: 'orders_product_id_fkey' } },
    archiveResult: { data: null, error: { message: 'archive column unavailable' } }
  });

  await result.deleteProduct('product-1');

  assert.equal(result.getReloadCount(), 0);
  assert.equal(result.toasts[0][1], 'error');
  assert.match(result.toasts[0][0], /archive column unavailable/);
});
