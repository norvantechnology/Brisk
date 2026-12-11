import { z } from 'zod';
import { sortByParam, sortOrderParam } from '../../../utils/list-sort';

export const DISCOVER_JOB_SORT_FIELDS = [
  'distanceKm',
  'createdAt',
  'updatedAt',
  'scheduledDate',
  'title',
  'areaName',
  'minBudget',
  'maxBudget',
  'serviceCharge',
  'siteVisitFee',
] as const;

const dateOrDay = z
  .string()
  .datetime({ offset: true })
  .or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
  .optional();

export const discoverJobsQuerySchema = z.object({
  query: z.object({
    page: z.string().optional(),
    limit: z.string().optional(),
    /** Radius in km (default: trader serviceRadiusKm or 10) */
    radiusKm: z.string().optional(),
    /** Optional override of trader service center */
    lat: z.string().optional(),
    lng: z.string().optional(),
    categoryId: z.string().uuid().optional(),
    /** When true, only site-visit jobs */
    siteVisit: z
      .enum(['true', 'false', '1', '0'])
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    /** When true, only jobs scheduled within the next 48 hours */
    urgent: z
      .enum(['true', 'false', '1', '0'])
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    search: z.string().optional(),
    /** Job posted date range (createdAt). */
    from: dateOrDay,
    to: dateOrDay,
    sortBy: sortByParam(DISCOVER_JOB_SORT_FIELDS),
    sortOrder: sortOrderParam,
  }),
});

export const discoverJobIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid('Invalid job ID.'),
  }),
});

export const discoverJobDetailQuerySchema = z.object({
  params: z.object({
    id: z.string().uuid('Invalid job ID.'),
  }),
  query: z.object({
    lat: z.string().optional(),
    lng: z.string().optional(),
  }),
});

const siteVisitTimeSlotEnum = z.enum(['MORNING', 'AFTERNOON', 'EVENING', 'ANYTIME']);

const siteVisitSlotItemSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
  timeSlot: siteVisitTimeSlotEnum,
  startTime: z.string().trim().max(20).optional(),
  endTime: z.string().trim().max(20).optional(),
});

/**
 * POST Request / Reschedule Site Visit.
 * Multi-slot Figma: prefer `slots: [{ date, timeSlot }, ...]`.
 * Legacy single: `{ date, timeSlot }` still accepted.
 */
export const siteVisitRequestBodySchema = z.object({
  params: z.object({
    id: z.string().uuid('Invalid job ID.'),
  }),
  body: z
    .object({
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD')
        .optional(),
      timeSlot: siteVisitTimeSlotEnum.optional(),
      startTime: z.string().trim().max(20).optional(),
      endTime: z.string().trim().max(20).optional(),
      slots: z.array(siteVisitSlotItemSchema).min(1).max(20).optional(),
    })
    .superRefine((body, ctx) => {
      const hasSlots = Array.isArray(body.slots) && body.slots.length > 0;
      const hasSingle = Boolean(body.date && body.timeSlot);
      if (!hasSlots && !hasSingle) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Provide slots: [{ date, timeSlot }] or date + timeSlot.',
        });
      }
    }),
});

/** Jobs Queue — customer-pending quotes/visits + trader-accept waiting. */
export const jobsQueueQuerySchema = z.object({
  query: z.object({
    page: z.string().optional(),
    limit: z.string().optional(),
    search: z.string().trim().max(100).optional(),
  }),
});

export type JobsQueueQuery = z.infer<typeof jobsQueueQuerySchema>['query'];

const discoverMilestoneItemSchema = z.object({
  id: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(255),
  description: z.string().max(2000).nullable().optional(),
  amount: z.number().positive('Milestone amount must be greater than 0.'),
});

/** POST Submit Quote / Site Visit from Discover Job Details */
export const discoverQuoteBodySchema = z.object({
  params: z.object({
    id: z.string().uuid('Invalid job ID.'),
  }),
  body: z
    .object({
      amount: z.number().positive('amount must be a positive number.').nullable().optional(),
      paymentType: z.enum(['FULL', 'MILESTONE']).optional(),
      milestones: z.array(discoverMilestoneItemSchema).min(2).max(10).optional(),
      isSiteVisitRequired: z.boolean().optional(),
      slots: z
        .array(
          z.object({
            date: z
              .string()
              .trim()
              .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
            timeSlot: z.enum(['MORNING', 'AFTERNOON', 'EVENING', 'ANYTIME']),
            startTime: z.string().trim().optional(),
            endTime: z.string().trim().optional(),
          })
        )
        .max(3, 'You can add up to 3 time slots.')
        .optional(),
      currencyCode: z.string().trim().max(10).optional(),
      notes: z.string().max(2000).optional(),
    })
    .superRefine((body, ctx) => {
      if (body.paymentType === 'MILESTONE') {
        if (!body.milestones || body.milestones.length < 2) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Milestone quotes require between 2 and 10 milestones.',
            path: ['milestones'],
          });
        }
        return;
      }
      if (body.isSiteVisitRequired) {
        if (!body.slots || body.slots.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'At least 1 time slot (maximum 3) is required when isSiteVisitRequired is true.',
            path: ['slots'],
          });
        }
      } else if (body.amount == null || !(body.amount > 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'amount must be a positive number.',
          path: ['amount'],
        });
      }
    }),
});

/** POST Request / Accept Job from Discover Job Details */
export const discoverRequestJobBodySchema = z.object({
  params: z.object({
    id: z.string().uuid('Invalid job ID.'),
  }),
  body: z
    .object({
      amount: z.number().positive('amount must be a positive number.').optional(),
      notes: z.string().max(2000).optional(),
    })
    .optional()
    .default({}),
});
