import { z } from 'zod';

const uuid = z.string().uuid();

export const chatListQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
    search: z.string().trim().max(100).optional(),
  }),
});

export const chatJobParamSchema = z.object({
  params: z.object({ jobId: uuid }),
});

export const chatMessagesQuerySchema = z.object({
  params: z.object({ jobId: uuid }),
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(50),
    traderId: z.string().uuid().optional(),
  }),
});

export const chatSendBodySchema = z.object({
  params: z.object({ jobId: uuid }),
  body: z
    .object({
      message: z.string().trim().max(4000).optional().default(''),
      /** Public URL from POST /uploads with purpose=chat_photo */
      imageUrl: z.string().url().max(2048).optional().nullable(),
      traderId: z.string().uuid().optional(),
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

/** Mark counterpart messages as read (blue double ticks for sender). */
export const chatReadBodySchema = z.object({
  params: z.object({ jobId: uuid }),
  query: z.object({
    traderId: z.string().uuid().optional(),
  }).optional(),
  body: z
    .object({
      traderId: z.string().uuid().optional(),
    })
    .optional()
    .default({}),
});

export type ChatListQuery = z.infer<typeof chatListQuerySchema>['query'];
export type ChatMessagesQuery = z.infer<typeof chatMessagesQuerySchema>['query'];
