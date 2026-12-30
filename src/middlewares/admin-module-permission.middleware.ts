import { NextFunction, Response } from 'express';
import {
  AuthenticatedAdminRequest,
  adminPermissionMiddleware,
} from './admin-auth.middleware';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export type AdminPermissionResolver = (req: AuthenticatedAdminRequest) => string | null;

export const isAdminReadRequest = (req: { method?: string }): boolean =>
  READ_METHODS.has(String(req.method || '').toUpperCase());

export const resolveViewOrManagePermission = (
  req: AuthenticatedAdminRequest,
  view: string,
  manage?: string,
  treatAsRead?: (req: AuthenticatedAdminRequest) => boolean
): string => {
  const isRead = treatAsRead ? treatAsRead(req) : isAdminReadRequest(req);
  return isRead || !manage ? view : manage;
};

const normalizePath = (value: string): string => {
  if (!value) return '/';
  return value.length > 1 && value.endsWith('/') ? value.slice(0, -1) : value;
};

export const adminPathMatchesPrefixes = (path: string, prefixes: string[]): boolean => {
  const current = normalizePath(path);
  return prefixes.some((prefix) => {
    const expected = normalizePath(prefix);
    return current === expected || current.startsWith(`${expected}/`);
  });
};

export const adminResolvedPermissionMiddleware = (
  resolve: AdminPermissionResolver,
  matches?: (req: AuthenticatedAdminRequest) => boolean
) => {
  return (req: AuthenticatedAdminRequest, res: Response, next: NextFunction): void => {
    if (matches && !matches(req)) {
      next();
      return;
    }
    const requiredPermission = resolve(req);
    if (!requiredPermission) {
      next();
      return;
    }
    adminPermissionMiddleware(requiredPermission)(req, res, next);
  };
};

export const adminModulePermissionMiddleware = (
  view: string,
  manage?: string,
  treatAsRead?: (req: AuthenticatedAdminRequest) => boolean
) =>
  adminResolvedPermissionMiddleware((req) =>
    resolveViewOrManagePermission(req, view, manage, treatAsRead)
  );

export const adminScopedModulePermissionMiddleware = (
  prefixes: string[],
  view: string,
  manage?: string,
  treatAsRead?: (req: AuthenticatedAdminRequest) => boolean
) =>
  adminResolvedPermissionMiddleware(
    (req) => resolveViewOrManagePermission(req, view, manage, treatAsRead),
    (req) => adminPathMatchesPrefixes(String(req.path || ''), prefixes)
  );

export const adminScopedResolvedPermissionMiddleware = (
  prefixes: string[],
  resolve: AdminPermissionResolver
) =>
  adminResolvedPermissionMiddleware(resolve, (req) =>
    adminPathMatchesPrefixes(String(req.path || ''), prefixes)
  );

const requestPath = (req: AuthenticatedAdminRequest): string => String(req.path || '');

export const resolveCustomersAdminPermission = (req: AuthenticatedAdminRequest): string => {
  const path = requestPath(req);
  if (path.startsWith('/customer-payments')) {
    return resolveViewOrManagePermission(req, 'PAYMENTS_VIEW', 'PAYMENTS_MANAGE');
  }

  return resolveViewOrManagePermission(
    req,
    'CUSTOMERS_VIEW',
    'CUSTOMERS_MANAGE',
    (current) =>
      isAdminReadRequest(current) ||
      requestPath(current).endsWith('/reveal-address') ||
      requestPath(current).endsWith('/reveal')
  );
};

export const resolveCustomerDetailsAdminPermission = (req: AuthenticatedAdminRequest): string =>
  resolveViewOrManagePermission(
    req,
    'CUSTOMERS_VIEW',
    'CUSTOMERS_MANAGE',
    (current) => isAdminReadRequest(current) || /\/reveal$/.test(requestPath(current))
  );

export const resolveTraderDetailsAdminPermission = (req: AuthenticatedAdminRequest): string => {
  const path = requestPath(req);
  const isPaymentPath =
    /\/payouts(\/|$)/.test(path) ||
    path.includes('/earnings') ||
    path.includes('/payout-jobs') ||
    path.includes('/payout-summary');

  if (isPaymentPath) {
    return resolveViewOrManagePermission(req, 'PAYMENTS_VIEW', 'PAYMENTS_MANAGE');
  }

  return resolveViewOrManagePermission(req, 'TRADERS_VIEW', 'TRADERS_MANAGE');
};

export const resolveImportAdminPermission = (req: AuthenticatedAdminRequest): string => {
  const path = requestPath(req);
  const isTraderImport = path.includes('document-rules');
  return resolveViewOrManagePermission(
    req,
    isTraderImport ? 'TRADERS_VIEW' : 'SETTINGS_VIEW',
    isTraderImport ? 'TRADERS_MANAGE' : 'SETTINGS_MANAGE'
  );
};

export const resolveAdminNotificationPermission = (req: AuthenticatedAdminRequest): string | null => {
  const path = requestPath(req);
  if (path === '/company-updates' || path.endsWith('/company-updates')) {
    return 'SETTINGS_MANAGE';
  }
  // Personal admin inbox stays login-only, same as /admin/auth/me.
  return null;
};
