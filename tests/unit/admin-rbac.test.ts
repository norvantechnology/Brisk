import assert from 'assert';
import {
  isLastActiveSuperAdmin,
  mergePermissionKeys,
  toRoleSlug,
} from '../../src/modules/admin/admin-system-users/admin-rbac.helpers';
import {
  ADMIN_ROLE_DEFAULT_PERMISSION_KEYS,
  ALL_ADMIN_PERMISSION_KEYS,
} from '../../src/modules/admin/admin-system-users/permissions.catalog';

export const runAdminRbacTests = () => {
  console.log('\n--- Running Admin RBAC Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  assert.strictEqual(toRoleSlug('Support Manager'), 'SUPPORT_MANAGER');
  pass('Role names convert to stable slugs');

  assert.deepStrictEqual(
    mergePermissionKeys(['JOBS_VIEW', 'CUSTOMERS_VIEW'], ['JOBS_VIEW', 'VIEW_CUSTOMER_FULL_ADDRESS']),
    ['CUSTOMERS_VIEW', 'JOBS_VIEW', 'VIEW_CUSTOMER_FULL_ADDRESS']
  );
  pass('Role permissions and extra user permissions are merged without duplicates');

  assert.ok(ALL_ADMIN_PERMISSION_KEYS.includes('SYSTEM_USERS_MANAGE'));
  assert.ok(ALL_ADMIN_PERMISSION_KEYS.includes('VIEW_CUSTOMER_FULL_ADDRESS'));
  pass('Permission catalog includes system-user and address keys');

  assert.ok(!ADMIN_ROLE_DEFAULT_PERMISSION_KEYS.includes('SYSTEM_USERS_MANAGE'));
  assert.ok(ADMIN_ROLE_DEFAULT_PERMISSION_KEYS.includes('CUSTOMERS_VIEW'));
  pass('Default Admin role cannot manage system users');

  assert.strictEqual(isLastActiveSuperAdmin(1, true), true);
  assert.strictEqual(isLastActiveSuperAdmin(2, true), false);
  assert.strictEqual(isLastActiveSuperAdmin(1, false), false);
  pass('Last active Super Admin is protected');

  return n;
};
