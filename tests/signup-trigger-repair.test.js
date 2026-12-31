const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

test('signup trigger repair removes only the obsolete trigger after validating the active handler', () => {
  const migration = readFileSync(
    'supabase-migration-fix-legacy-signup-trigger.sql',
    'utf8'
  );

  assert.match(migration, /to_regprocedure\('public\.handle_boutique_signup\(\)'\)/);
  assert.match(migration, /zzzzzzzzzzzzzz_boutique_signup_role_guard/);
  assert.match(migration, /DROP TRIGGER IF EXISTS on_auth_user_created ON auth\.users/);
  assert.doesNotMatch(migration, /DROP TRIGGER IF EXISTS zzzzzzzzzzzzzz_boutique_signup_role_guard/);
  assert.doesNotMatch(migration, /DELETE FROM|UPDATE public\.profiles|ALTER TABLE/);
});
