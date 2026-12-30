const test = require("node:test");
const assert = require("node:assert/strict");
const { sendPushToUserIds } = require("../netlify/functions/_push-delivery");

test("push delivery skips users with no active device subscriptions", async () => {
  const supabase = {
    from(table) {
      assert.equal(table, "push_subscriptions");
      return {
        select() { return this; },
        in() { return this; },
        then(resolve) {
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
    },
  };

  assert.deepEqual(await sendPushToUserIds(supabase, ["user-1"], {}), {
    sent: 0,
    failed: 0,
    skipped: false,
    noSubscriptions: true,
  });
});
