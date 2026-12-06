import { z } from 'zod';
import { JobStatus } from '@prisma/client';
import { boolParam, isoDateParam } from '../../../utils/list-filters';
import { sortByParam, sortOrderParam } from '../../../utils/list-sort';

const jobIdParam = z.object({
  id: z.string().uuid('Invalid job ID.'),
});

export const MY_JOB_SORT_FIELDS = [
  'updatedAt',
  'createdAt',
  'jobRef',
  'title',
  'status',
  'customerName',
  'categoryName',
  'quotePrice',
  'scheduledDate',
  'distanceKm',
  'areaName',
  'statusLabel',
  'flowStatus',
  'paymentStatus',
] as const;

export const myJobsListQuerySchema = z.object({
  query: z.object({
    tab: z.enum(['ACTIVE', 'COMPLETED', 'OTHER']).optional().default('ACTIVE'),
    page: z.string().optional(),
    limit: z.string().optional(),
    search: z.string().trim().max(100).optional(),
    status: z.nativeEnum(JobStatus).optional(),
    categoryId: z.string().uuid('Invalid category ID format.').optional(),
    siteVisit: boolParam,
    from: isoDateParam,
    to: isoDateParam,
    sortBy: sortByParam(MY_JOB_SORT_FIELDS),
    sortOrder: sortOrderParam,
  }),
});

export type MyJobsListQuery = z.infer<typeof myJobsListQuerySchema>['query'];

export const myJobIdParamSchema = z.object({
  params: jobIdParam,
});

const quoteSiteVisitSlotSchema = z.object({
  date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
  timeSlot: z.enum(['MORNING', 'AFTERNOON', 'EVENING', 'ANYTIME']),
  startTime: z.string().trim().optional(),
  endTime: z.string().trim().optional(),
});

export const myJobQuoteBodySchema = z.object({
  params: jobIdParam,
  body: z
    .object({
      amount: z.number().positive('amount must be a positive number.').nullable().optional(),
      isSiteVisitRequired: z.boolean().optional(),
      slots: z
        .array(quoteSiteVisitSlotSchema)
        .max(3, 'You can add up to 3 time slots.')
        .optional(),
      currencyCode: z.string().trim().max(10).optional(),
      notes: z.string().max(2000).optional(),
    })
    .superRefine((body, ctx) => {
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

export const myJobAcceptBodySchema = z.object({
  params: jobIdParam,
  body: z
    .object({
      amount: z.number().positive().optional(),
      currencyCode: z.string().trim().max(10).optional(),
    })
    .optional()
    .default({}),
});

export const myJobMaterialBodySchema = z.object({
  params: jobIdParam,
  body: z.object({
    name: z.string().min(1).max(200),
    detail: z.string().max(1000).optional(),
    price: z.number().nonnegative('price must be >= 0.'),
    photoUrl: z.string().url().optional(),
  }),
});

export const myJobMaterialIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid('Invalid job ID.'),
    materialId: z.string().uuid('Invalid material ID.'),
  }),
});

export const myJobProofPhotoBodySchema = z.object({
  params: jobIdParam,
  body: z.object({
    photoUrl: z.string().url('photoUrl must be a valid URL.'),
  }),
});

/**
 * Job Progress → Submit & Next
 * One call: attach proof photo URL(s) + finish the job.
 */
export const myJobSubmitCompletionBodySchema = z.object({
  params: jobIdParam,
  body: z
    .object({
      photoUrl: z.string().url('photoUrl must be a valid URL.').optional(),
      photoUrls: z
        .array(z.string().url('Each photoUrl must be a valid URL.'))
        .min(1)
        .max(20)
        .optional(),
      /**
       * false = Mark as Finished (complete job).
       * true = Partial path: save proof only; job stays ACTIVE.
       *         Amount/description → POST .../request-partial-payment (separate).
       */
      isPartPayment: z.boolean().optional().default(false),
    })
    .superRefine((body, ctx) => {
      const urls = [
        ...(body.photoUrls ?? []),
        ...(body.photoUrl ? [body.photoUrl] : []),
      ];
      if (urls.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Provide photoUrl or photoUrls (at least one work-proof image URL).',
          path: ['photoUrls'],
        });
      }
    }),
});

export const myJobMessageBodySchema = z.object({
  params: jobIdParam,
  body: z
    .object({
      message: z.string().trim().max(4000).optional().default(''),
      imageUrl: z.string().url().max(2048).optional().nullable(),
    })
    .superRefine((body, ctx) => {
      const text = (body.message ?? '').trim();
      const image = body.imageUrl?.trim() || null;
      if (!text && !image) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Provide message and/or imageUrl.',
          path: ['message'],
        });
      }
    }),
});

export const myJobPartialPaymentBodySchema = z.object({
  params: jobIdParam,
  body: z.object({
    amount: z.number().positive('Installment amount must be greater than 0.'),
    title: z
      .string()
      .trim()
      .min(1, 'Title for this installment is required.')
      .max(255)
      .optional(),
    description: z
      .string()
      .trim()
      .min(1, 'Description for this installment is required.')
      .max(2000),
    /** Optional work-proof image URL(s). Upload via POST /uploads first. */
    photoUrl: z.string().url('photoUrl must be a valid URL.').optional(),
    photoUrls: z
      .array(z.string().url('Each photoUrl must be a valid URL.'))
      .max(20)
      .optional(),
  }),
});

/** Trader rates the customer after the job is finished (mutual reviews). */
export const myJobReviewBodySchema = z.object({
  params: jobIdParam,
  body: z
    .object({
      rating: z.coerce.number().int('rating must be a whole number from 1 to 5.').min(1).max(5),
      tags: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
      comment: z.string().trim().max(2000).optional(),
      /** Legacy alias for `comment`. */
      review: z.string().trim().max(2000).optional(),
    })
    .transform((body) => ({
      ...body,
      tags: body.tags ?? [],
      comment: (body.comment ?? body.review)?.trim() || undefined,
    })),
});

export type MyJobReviewInput = z.infer<typeof myJobReviewBodySchema>['body'];

/** Optional device location — same as Discover so incoming DISTANCE matches list cards. */
const originQuerySchema = z.object({
  lat: z.string().optional(),
  lng: z.string().optional(),
});

export const incomingLatestQuerySchema = z.object({
  query: originQuerySchema,
});

export const incomingJobIdParamSchema = z.object({
  params: jobIdParam,
  query: originQuerySchema,
});
