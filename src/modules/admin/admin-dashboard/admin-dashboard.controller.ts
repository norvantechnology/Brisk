import { NextFunction, Response } from 'express';
import { AuthenticatedAdminRequest } from '../../../middlewares/admin-auth.middleware';
import { sendResponse } from '../../../utils/apiResponse';
import * as service from './admin-dashboard.service';
import type { DashboardAuditQuery, DashboardTrendQuery } from './admin-dashboard.validation';

const respond =
  (message: string, load: (req: AuthenticatedAdminRequest) => Promise<unknown>) =>
  async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await load(req);
      sendResponse({ res, statusCode: 200, message, data });
    } catch (error) {
      next(error);
    }
  };

export const getStats = respond('Dashboard stats retrieved successfully.', () => service.getDashboardStats());

export const getActivityTrend = respond('Dashboard activity trend retrieved successfully.', (req) =>
  service.getDashboardActivityTrend((req.query as unknown as DashboardTrendQuery).months)
);

export const getAuditLogs = respond('Audit logs retrieved successfully.', (req) =>
  service.getDashboardAuditLogs((req.query as unknown as DashboardAuditQuery).limit)
);
