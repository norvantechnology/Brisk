import { z } from 'zod';

export const dashboardTrendQuerySchema = z.object({
  query: z.object({
    months: z.coerce.number().int().min(2).max(24).default(12),
  }),
});

export const dashboardAuditQuerySchema = z.object({
  query: z.object({
    limit: z.coerce.number().int().min(1).max(50).default(10),
  }),
});

export type DashboardTrendQuery = z.infer<typeof dashboardTrendQuerySchema>['query'];
export type DashboardAuditQuery = z.infer<typeof dashboardAuditQuerySchema>['query'];
