const test = require('node:test');
const assert = require('node:assert/strict');
const { getAdminRecipients } = require('../netlify/functions/notify-registration');

test('registration notices use configured admin recipient list and legacy address', async () => {
  const recipients = await getAdminRecipients(null, {
    ADMIN_NOTIFICATION_EMAILS: 'admin@example.test, finance@example.test',
    ADMIN_EMAIL: 'admin@example.test',
  });

  assert.deepEqual(recipients, ['admin@example.test', 'finance@example.test']);
});

test('registration notices fall back to admin profile email addresses', async () => {
  let queried = false;
  const supabase = {
    from(table) {
      assert.equal(table, 'profiles');
      return {
        select(columns) {
          assert.equal(columns, 'email');
          return {
            async eq(column, value) {
              queried = true;
              assert.equal(column, 'role');
              assert.equal(value, 'admin');
              return {
                data: [
                  { email: 'admin@example.test' },
                  { email: 'admin@example.test' },
                  { email: 'not-an-email' },
                  { email: null },
                ],
                error: null,
              };
            },
          };
        },
      };
    },
  };

  assert.deepEqual(await getAdminRecipients(supabase, {}), ['admin@example.test']);
  assert.equal(queried, true);
});

test('registration notices reject invalid configured addresses and missing recipients', async () => {
  await assert.rejects(
    getAdminRecipients(null, { ADMIN_NOTIFICATION_EMAILS: 'bad-address' }),
    /invalid address/
  );
  await assert.rejects(
    getAdminRecipients({
      from: () => ({
        select: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      }),
    }, {}),
    /No administrator profile/
  );
});
