import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { AdminRole } from '@prisma/client';
import { adminPermissionMiddleware } from '../../src/middlewares/admin-auth.middleware';
import {
  resolveAdminNotificationPermission,
  resolveCustomerDetailsAdminPermission,
  resolveCustomersAdminPermission,
  resolveImportAdminPermission,
  resolveTraderDetailsAdminPermission,
  resolveViewOrManagePermission,
} from '../../src/middlewares/admin-module-permission.middleware';
import { ForbiddenError } from '../../src/utils/errors';

const mockAdminReq = (overrides: Record<string, unknown> = {}) =>
  ({
    method: 'GET',
    path: '/',
    adminUser: {
      id: 'admin-1',
      email: 'staff@brisk.ie',
      role: AdminRole.ADMIN,
      fullName: 'Staff Admin',
      permissions: [],
    },
    ...overrides,
  }) as any;

const runPermission = (required: string, req: any) => {
  let captured: unknown;
  adminPermissionMiddleware(required)(req, {} as any, (err?: unknown) => {
    captured = err;
  });
  return captured;
};

const collectRouteFiles = (dir: string, files: string[] = []): string[] => {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) collectRouteFiles(full, files);
    else if (/routes.*\.ts$/.test(name)) files.push(full);
  }
  return files;
};

export const runAdminModulePermissionTests = () => {
  console.log('\n--- Running Admin Module Permission Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  const missing = runPermission('CUSTOMERS_VIEW', mockAdminReq());
  assert.ok(missing instanceof ForbiddenError);
  assert.strictEqual((missing as ForbiddenError).statusCode, 403);
  assert.match(
    String((missing as ForbiddenError).message),
    /Forbidden: You lack the required permission \(CUSTOMERS_VIEW\) to perform this action\./
  );
  pass('Missing module permission returns 403 with a clear message');

  const allowed = runPermission(
    'CUSTOMERS_VIEW',
    mockAdminReq({
      adminUser: {
        id: 'admin-1',
        email: 'staff@brisk.ie',
        role: AdminRole.ADMIN,
        fullName: 'Staff Admin',
        permissions: ['CUSTOMERS_VIEW'],
      },
    })
  );
  assert.strictEqual(allowed, undefined);
  pass('Admin with the required permission is allowed through');

  const superAdmin = runPermission(
    'CUSTOMERS_MANAGE',
    mockAdminReq({
      method: 'POST',
      adminUser: {
        id: 'admin-1',
        email: 'super@brisk.ie',
        role: AdminRole.SUPER_ADMIN,
        fullName: 'Super Admin',
        permissions: [],
      },
    })
  );
  assert.strictEqual(superAdmin, undefined);
  pass('Super Admin bypasses module permission checks');

  assert.strictEqual(
    resolveViewOrManagePermission(mockAdminReq({ method: 'GET' }), 'JOBS_VIEW', 'JOBS_MANAGE'),
    'JOBS_VIEW'
  );
  assert.strictEqual(
    resolveViewOrManagePermission(mockAdminReq({ method: 'POST' }), 'JOBS_VIEW', 'JOBS_MANAGE'),
    'JOBS_MANAGE'
  );
  pass('GET requires view permission and writes require manage permission');

  assert.strictEqual(
    resolveCustomersAdminPermission(mockAdminReq({ method: 'GET', path: '/customers' })),
    'CUSTOMERS_VIEW'
  );
  assert.strictEqual(
    resolveCustomersAdminPermission(mockAdminReq({ method: 'POST', path: '/customers/1/reveal-address' })),
    'CUSTOMERS_VIEW'
  );
  assert.strictEqual(
    resolveCustomersAdminPermission(mockAdminReq({ method: 'PATCH', path: '/customers/1' })),
    'CUSTOMERS_MANAGE'
  );
  assert.strictEqual(
    resolveCustomersAdminPermission(mockAdminReq({ method: 'GET', path: '/customer-payments/refunds' })),
    'PAYMENTS_VIEW'
  );
  assert.strictEqual(
    resolveCustomersAdminPermission(
      mockAdminReq({ method: 'PATCH', path: '/customer-payments/refunds/1/process' })
    ),
    'PAYMENTS_MANAGE'
  );
  pass('Customer directory and payment APIs map to the matching module permissions');

  assert.strictEqual(
    resolveCustomerDetailsAdminPermission(
      mockAdminReq({ method: 'POST', path: '/customers/1/addresses/2/reveal' })
    ),
    'CUSTOMERS_VIEW'
  );
  assert.strictEqual(
    resolveCustomerDetailsAdminPermission(
      mockAdminReq({ method: 'POST', path: '/customers/1/properties' })
    ),
    'CUSTOMERS_MANAGE'
  );
  pass('Address reveal is treated as a customer view action');

  assert.strictEqual(
    resolveTraderDetailsAdminPermission(mockAdminReq({ method: 'GET', path: '/traders/1/documents' })),
    'TRADERS_VIEW'
  );
  assert.strictEqual(
    resolveTraderDetailsAdminPermission(mockAdminReq({ method: 'POST', path: '/traders/1/payouts' })),
    'PAYMENTS_MANAGE'
  );
  pass('Trader payout writes require payments manage permission');

  assert.strictEqual(
    resolveImportAdminPermission(mockAdminReq({ method: 'POST', path: '/categories/import' })),
    'SETTINGS_MANAGE'
  );
  assert.strictEqual(
    resolveImportAdminPermission(mockAdminReq({ method: 'GET', path: '/document-rules/import/template' })),
    'TRADERS_VIEW'
  );
  pass('Import APIs use settings or trader permissions based on the target module');

  assert.strictEqual(
    resolveAdminNotificationPermission(mockAdminReq({ method: 'GET', path: '/' })),
    null
  );
  assert.strictEqual(
    resolveAdminNotificationPermission(mockAdminReq({ method: 'POST', path: '/company-updates' })),
    'SETTINGS_MANAGE'
  );
  pass('Admin inbox stays login-only and company updates require settings manage');

  const adminRoot = path.join(__dirname, '../../src/modules/admin');
  const routeFiles = collectRouteFiles(adminRoot);
  const unprotected = routeFiles.filter((file) => {
    const rel = file.replace(/\\/g, '/');
    if (rel.includes('/admin-auth/')) return false;
    const src = fs.readFileSync(file, 'utf8');
    return !(
      src.includes('adminPermissionMiddleware') ||
      src.includes('adminModulePermissionMiddleware') ||
      src.includes('adminResolvedPermissionMiddleware') ||
      src.includes('adminScopedModulePermissionMiddleware') ||
      src.includes('adminScopedResolvedPermissionMiddleware')
    );
  });
  assert.deepStrictEqual(unprotected, []);
  pass('Every admin module route file applies permission middleware');

  return n;
};
