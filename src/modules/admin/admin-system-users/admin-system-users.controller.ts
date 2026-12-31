import { Response, NextFunction } from 'express';
import { sendResponse } from '../../../utils/apiResponse';
import { AuthenticatedAdminRequest } from '../../../middlewares/admin-auth.middleware';
import * as service from './admin-system-users.service';

export const listSystemUsers = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const data = await service.listSystemUsers(req.query as Record<string, unknown>, req.adminUser);
    sendResponse({ res, statusCode: 200, message: 'System users retrieved successfully.', data });
  } catch (error) {
    next(error);
  }
};

export const getSystemUser = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const user = await service.getSystemUser(req.params.id);
    sendResponse({ res, statusCode: 200, message: 'System user retrieved successfully.', data: { user } });
  } catch (error) {
    next(error);
  }
};

export const createSystemUser = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const user = await service.createSystemUser(req.adminUser!, req.body);
    sendResponse({ res, statusCode: 201, message: 'System user created successfully.', data: { user } });
  } catch (error) {
    next(error);
  }
};

export const updateSystemUser = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const user = await service.updateSystemUser(req.adminUser!, req.params.id, req.body);
    sendResponse({ res, statusCode: 200, message: 'System user updated successfully.', data: { user } });
  } catch (error) {
    next(error);
  }
};

export const updateSystemUserStatus = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const user = await service.updateSystemUserStatus(req.adminUser!, req.params.id, req.body.status);
    sendResponse({ res, statusCode: 200, message: 'System user status updated successfully.', data: { user } });
  } catch (error) {
    next(error);
  }
};

export const assignSystemUserAccess = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const user = await service.assignSystemUserAccess(req.adminUser!, req.params.id, req.body);
    sendResponse({ res, statusCode: 200, message: 'System user access updated successfully.', data: { user } });
  } catch (error) {
    next(error);
  }
};

export const deleteSystemUser = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    await service.deleteSystemUser(req.adminUser!, req.params.id);
    sendResponse({ res, statusCode: 200, message: 'System user deleted successfully.', data: null });
  } catch (error) {
    next(error);
  }
};

export const listRoles = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const data = await service.listRoles(req.query as Record<string, unknown>);
    sendResponse({ res, statusCode: 200, message: 'Roles retrieved successfully.', data });
  } catch (error) {
    next(error);
  }
};

export const getRole = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const role = await service.getRole(req.params.id);
    sendResponse({ res, statusCode: 200, message: 'Role retrieved successfully.', data: { role } });
  } catch (error) {
    next(error);
  }
};

export const createRole = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const role = await service.createRole(req.adminUser!, req.body);
    sendResponse({ res, statusCode: 201, message: 'Role created successfully.', data: { role } });
  } catch (error) {
    next(error);
  }
};

export const updateRole = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const role = await service.updateRole(req.adminUser!, req.params.id, req.body);
    sendResponse({ res, statusCode: 200, message: 'Role updated successfully.', data: { role } });
  } catch (error) {
    next(error);
  }
};

export const assignRolePermissions = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const role = await service.assignRolePermissions(req.adminUser!, req.params.id, req.body);
    sendResponse({ res, statusCode: 200, message: 'Role permissions updated successfully.', data: { role } });
  } catch (error) {
    next(error);
  }
};

export const deleteRole = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    await service.deleteRole(req.adminUser!, req.params.id);
    sendResponse({ res, statusCode: 200, message: 'Role deleted successfully.', data: null });
  } catch (error) {
    next(error);
  }
};

export const listPermissions = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const data = await service.listPermissions(req.query as Record<string, unknown>);
    sendResponse({ res, statusCode: 200, message: 'Permissions retrieved successfully.', data });
  } catch (error) {
    next(error);
  }
};

export const getPermission = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const permission = await service.getPermission(req.params.id);
    sendResponse({ res, statusCode: 200, message: 'Permission retrieved successfully.', data: { permission } });
  } catch (error) {
    next(error);
  }
};

export const createPermission = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const permission = await service.createPermission(req.adminUser!, req.body);
    sendResponse({ res, statusCode: 201, message: 'Permission created successfully.', data: { permission } });
  } catch (error) {
    next(error);
  }
};

export const updatePermission = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const permission = await service.updatePermission(req.adminUser!, req.params.id, req.body);
    sendResponse({ res, statusCode: 200, message: 'Permission updated successfully.', data: { permission } });
  } catch (error) {
    next(error);
  }
};
