import { z } from 'zod';

export const loyaltyOfferIdParamSchema = z.object({
  params: z.object({ id: z.string().uuid() }),
});

export const redeemLoyaltyOfferBodySchema = z.object({
  body: z
    .object({
      offerId: z.string().uuid().optional(),
      id: z.string().uuid().optional(),
    })
    .refine((data) => data.offerId || data.id, {
      message: 'offerId or id is required in request body.',
    }),
});

export const claimLoyaltyOfferBodySchema = redeemLoyaltyOfferBodySchema;

export const pointsHistoryQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  }),
});
