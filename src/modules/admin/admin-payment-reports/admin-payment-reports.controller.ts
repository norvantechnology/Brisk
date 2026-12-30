import { NextFunction, Response } from 'express';
import { AuthenticatedAdminRequest } from '../../../middlewares/admin-auth.middleware';
import { sendResponse } from '../../../utils/apiResponse';
import * as service from './admin-payment-reports.service';
import type { PaymentReportFilters } from './admin-payment-reports.helpers';

const queryOf = (req: AuthenticatedAdminRequest) => req.query as unknown as PaymentReportFilters;

export const getSummary = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const data = await service.getPaymentReportSummary(queryOf(req));
    sendResponse({ res, statusCode: 200, message: 'Payment report summary retrieved successfully.', data });
  } catch (error) {
    next(error);
  }
};

export const listTransactions = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const data = await service.listPaymentReportTransactions(queryOf(req));
    sendResponse({ res, statusCode: 200, message: 'Payment report transactions retrieved successfully.', data });
  } catch (error) {
    next(error);
  }
};

export const getTransaction = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const data = await service.getPaymentReportTransaction(req.params.id);
    sendResponse({ res, statusCode: 200, message: 'Payment report transaction retrieved successfully.', data });
  } catch (error) {
    next(error);
  }
};

export const getDaily = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const data = await service.getPaymentReportDaily(queryOf(req));
    sendResponse({ res, statusCode: 200, message: 'Date-wise payment report retrieved successfully.', data });
  } catch (error) {
    next(error);
  }
};

export const getBreakdown = async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction) => {
  try {
    const data = await service.getPaymentReportBreakdown(queryOf(req));
    sendResponse({ res, statusCode: 200, message: 'Payment report breakdown retrieved successfully.', data });
  } catch (error) {
    next(error);
  }
};
