export type AdminPermissionDef = {
  key: string;
  name: string;
  description: string;
  module: string;
};

export const ADMIN_PERMISSION_CATALOG: AdminPermissionDef[] = [
  { key: 'DASHBOARD_VIEW', name: 'View dashboard', description: 'View dashboard stats and activity.', module: 'dashboard' },
  { key: 'SYSTEM_USERS_VIEW', name: 'View system users', description: 'List and view Admin Panel users.', module: 'system_users' },
  { key: 'SYSTEM_USERS_MANAGE', name: 'Manage system users', description: 'Create, update, delete, activate, and assign access for Admin Panel users.', module: 'system_users' },
  { key: 'ROLES_VIEW', name: 'View roles', description: 'List and view Admin Panel roles.', module: 'roles' },
  { key: 'ROLES_MANAGE', name: 'Manage roles', description: 'Create, update, and delete Admin Panel roles.', module: 'roles' },
  { key: 'PERMISSIONS_VIEW', name: 'View permissions', description: 'List Admin Panel permissions.', module: 'permissions' },
  { key: 'PERMISSIONS_MANAGE', name: 'Manage permissions', description: 'Create or update permissions and assign them to roles.', module: 'permissions' },
  { key: 'CUSTOMERS_VIEW', name: 'View customers', description: 'View customer directory and details.', module: 'customers' },
  { key: 'CUSTOMERS_MANAGE', name: 'Manage customers', description: 'Create, update, and delete customers.', module: 'customers' },
  { key: 'VIEW_CUSTOMER_FULL_ADDRESS', name: 'View full customer address', description: 'View unmasked customer addresses and properties.', module: 'customers' },
  { key: 'TRADERS_VIEW', name: 'View traders', description: 'View trader directory and details.', module: 'traders' },
  { key: 'TRADERS_MANAGE', name: 'Manage traders', description: 'Create, update, verify, and delete traders.', module: 'traders' },
  { key: 'JOBS_VIEW', name: 'View jobs', description: 'View jobs and disputes.', module: 'jobs' },
  { key: 'JOBS_MANAGE', name: 'Manage jobs', description: 'Cancel, reschedule, and archive jobs.', module: 'jobs' },
  { key: 'OFFERS_VIEW', name: 'View offers', description: 'View trader and Brisk offers.', module: 'offers' },
  { key: 'OFFERS_MANAGE', name: 'Manage offers', description: 'Create and update offers.', module: 'offers' },
  { key: 'LOYALTY_VIEW', name: 'View loyalty', description: 'View loyalty offers.', module: 'loyalty' },
  { key: 'LOYALTY_MANAGE', name: 'Manage loyalty', description: 'Create and update loyalty offers.', module: 'loyalty' },
  { key: 'PAYMENTS_VIEW', name: 'View payments', description: 'View payments, invoices, and refunds.', module: 'payments' },
  { key: 'PAYMENTS_MANAGE', name: 'Manage payments', description: 'Process refunds and payouts.', module: 'payments' },
  { key: 'CMS_VIEW', name: 'View CMS', description: 'View website content.', module: 'cms' },
  { key: 'CMS_MANAGE', name: 'Manage CMS', description: 'Update website content.', module: 'cms' },
  { key: 'SETTINGS_VIEW', name: 'View settings', description: 'View platform settings.', module: 'settings' },
  { key: 'SETTINGS_MANAGE', name: 'Manage settings', description: 'Update platform settings.', module: 'settings' },
];

export const ALL_ADMIN_PERMISSION_KEYS = ADMIN_PERMISSION_CATALOG.map((item) => item.key);

export const ADMIN_ROLE_DEFAULT_PERMISSION_KEYS = ALL_ADMIN_PERMISSION_KEYS.filter(
  (key) => !['SYSTEM_USERS_MANAGE', 'ROLES_MANAGE', 'PERMISSIONS_MANAGE'].includes(key)
);

export const SYSTEM_ROLE_SLUGS = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  ADMIN: 'ADMIN',
} as const;
