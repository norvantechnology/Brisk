import { Response, NextFunction } from 'express';
import { sendResponse } from '../../../utils/apiResponse';
import { AuthenticatedAdminRequest } from '../../../middlewares/admin-auth.middleware';
import * as service from './admin-trader-details.service';
import type { TraderSiteVisitListQuery } from '../../site-visits/site-visits.service';

/** Checklist changes after every upload — never let browser/CDN keep a stale MISSING page. */
const setDocumentsNoStore = (res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
};

export const getDocumentsStats = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    setDocumentsNoStore(res);
    const data = await service.getTraderDocumentsStats(req.params.id);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader document stats retrieved successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const listDocuments = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    setDocumentsNoStore(res);
    const result = await service.listTraderDocuments(req.params.id, req.query as any);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader documents retrieved successfully.',
      data: result.documents,
      meta: result.meta,
    });
  } catch (error) {
    next(error);
  }
};

export const uploadDocument = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const data = await service.adminUploadTraderDocument(
      req.params.id,
      req.adminUser!.id,
      req.body
    );
    sendResponse({
      res,
      statusCode: 201,
      message: 'Trader document uploaded successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const updateDocument = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const data = await service.adminUpdateTraderDocument(
      req.params.id,
      req.params.documentId,
      req.adminUser!.id,
      req.body
    );
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader document updated successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteDocument = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const data = await service.adminDeleteTraderDocument(
      req.params.id,
      req.params.documentId
    );
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader document deleted successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const getJobsStats = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const data = await service.getTraderJobsStats(req.params.id);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader jobs stats retrieved successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const listJobs = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await service.listTraderJobs(req.params.id, req.query as any);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader jobs retrieved successfully.',
      data: result.jobs,
      meta: result.meta,
    });
  } catch (error) {
    next(error);
  }
};

export const listSiteVisits = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const data = await service.listTraderSiteVisitRequests(
      req.params.id,
      req.query as TraderSiteVisitListQuery
    );
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader site visits retrieved successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const getReviewsStats = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const data = await service.getTraderReviewsStats(req.params.id);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader reviews stats retrieved successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const listReviews = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await service.listTraderReviews(req.params.id, req.query as any);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader reviews retrieved successfully.',
      data: result.reviews,
      meta: result.meta,
    });
  } catch (error) {
    next(error);
  }
};

export const getEarningsSummary = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const data = await service.getTraderEarningsSummary(req.params.id);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader earnings summary retrieved successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const listPayouts = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await service.listTraderPayouts(req.params.id, req.query as any);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader payouts retrieved successfully.',
      data: result.payouts,
      meta: result.meta,
    });
  } catch (error) {
    next(error);
  }
};

export const listPayoutJobs = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await service.listTraderPayoutJobs(req.params.id, req.query as any);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader payout jobs retrieved successfully.',
      data: result.jobs,
      meta: result.meta,
    });
  } catch (error) {
    next(error);
  }
};

export const getJobPayoutSummary = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const data = await service.getTraderJobPayoutSummary(req.params.id, req.params.jobId);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Job payout summary retrieved successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const createPayout = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const adminLabel = `${req.adminUser!.fullName} (${req.adminUser!.role})`;
    const data = await service.createTraderPayout(req.adminUser!.id, adminLabel, req.params.id, req.body);
    sendResponse({
      res,
      statusCode: 201,
      message: 'Job payout installment recorded successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const reviewPayout = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const adminLabel = `${req.adminUser!.fullName} (${req.adminUser!.role})`;
    const data = await service.reviewTraderPayoutRequest(
      req.adminUser!.id,
      adminLabel,
      req.params.id,
      req.params.payoutId,
      req.body
    );
    sendResponse({
      res,
      statusCode: 200,
      message:
        req.body.action === 'approve'
          ? 'Payout request approved successfully.'
          : 'Payout request rejected successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const getOffersStats = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const data = await service.getTraderOffersStats(req.params.id);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader offers stats retrieved successfully.',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const listOffers = async (
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await service.listTraderOffers(req.params.id, req.query as any);
    sendResponse({
      res,
      statusCode: 200,
      message: 'Trader offers retrieved successfully.',
      data: result.offers,
      meta: result.meta,
    });
  } catch (error) {
    next(error);
  }
};
