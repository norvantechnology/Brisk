import { z } from 'zod';
import { documentExpiryDateSchema } from '../../document-rules/document-expiry';

const urlSchema = z.string().trim().url('Must be a valid URL');

export const businessTypeSchema = z.object({
  body: z.object({
    entityType: z.enum(['SOLO', 'COMPANY']),
  }),
});

export const uploadDocumentSchema = z.object({
  body: z.object({
    documentRuleId: z.string().uuid(),
    fileUrl: urlSchema,
    fileName: z.string().trim().min(1).max(255).optional(),
    expiryDate: documentExpiryDateSchema,
  }),
});

export const documentRuleIdParamSchema = z.object({
  params: z.object({
    documentRuleId: z.string().uuid(),
  }),
});

export const categoriesSchema = z.object({
  body: z.object({
    categoryIds: z.array(z.string().uuid()).min(1, 'Select at least one trade category'),
    /**
     * Profile only (`PUT /traders/me/categories`).
     * true / omitted = full replace (sync selection to categoryIds; unselected become inactive).
     * false = merge (add) into existing selections without deactivating others.
     * Onboarding `PUT /traders/onboarding/categories` always replaces.
     */
    replace: z.boolean().optional(),
  }),
});

export const categoryActiveSchema = z.object({
  params: z.object({ categoryId: z.string().uuid() }),
  body: z.object({ isActive: z.boolean() }),
});

const addressFields = {
  addressLine1: z.string().trim().min(1).max(255),
  addressLine2: z.string().trim().max(255).optional(),
  city: z.string().trim().min(1).max(100),
  postcode: z.string().trim().min(1).max(20),
  /** Country name or ISO code from GET /locations/countries (stored as name). */
  country: z.string().trim().min(1, 'Country is required').max(100),
  /** County name or code from GET /locations/counties for that country (stored as name). */
  county: z.string().trim().min(1, 'County is required').max(100),
};

export const soloProfileSchema = z.object({
  body: z
    .object({
      fullLegalName: z.string().trim().min(2).max(255),
      /** Ireland: PPS Number. UK: send here or as `niNumber` — format checked against `country`. */
      ppsNumber: z.string().trim().min(1).max(20).optional(),
      niNumber: z.string().trim().min(1).max(20).optional(),
      /** When set, trader is treated as VAT-registered for pricing; empty => 0% trader VAT. */
      // Empty string or null = not VAT-registered (app may send "" or null when left blank).
      vatNumber: z.string().trim().max(20).nullable().optional(),
      bio: z.string().trim().max(300).optional(),
      yearsExperience: z.number().int().min(0).max(80).optional(),
      ...addressFields,
    })
    .superRefine((body, ctx) => {
      if (!body.ppsNumber && !body.niNumber) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'PPS Number (Ireland) or NI Number (UK) is required.',
          path: ['ppsNumber'],
        });
      }
    }),
});

export const companyProfileSchema = z.object({
  body: z.object({
    companyName: z.string().trim().min(2).max(255),
    croNumber: z.string().trim().regex(/^\d{6,8}$/, 'CRO must be a valid 6 to 8-digit number'),
    // Empty string or null = not VAT-registered (app may send "" or null when left blank).
    vatNumber: z.string().trim().max(20).nullable().optional(),
    directorFullName: z.string().trim().min(2).max(255),
    bio: z.string().trim().max(300).optional(),
    yearsExperience: z.number().int().min(0).max(80).optional(),
    ...addressFields,
  }),
});

export const bankDetailsSchema = z.object({
  body: z
    .object({
      skip: z.literal(true).optional(),
      bankHolderName: z.string().trim().min(2).max(255).optional(),
      bankName: z.string().trim().min(2).max(255).optional(),
      accountNumber: z.string().trim().min(4).max(34).optional(),
      ifscCode: z.string().trim().min(4).max(20).optional(),
    })
    .superRefine((body, ctx) => {
      if (body.skip) {
        return;
      }
      const required = ['bankHolderName', 'bankName', 'accountNumber', 'ifscCode'] as const;
      for (const field of required) {
        if (!body[field]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `${field} is required unless skip is true`,
            path: [field],
          });
        }
      }
    }),
});

export const serviceRadiusSchema = z.object({
  body: z.object({
    serviceRadiusKm: z.coerce.number().int().min(1).max(500),
    serviceCenterLat: z.coerce.number().min(-90).max(90).optional().nullable(),
    serviceCenterLng: z.coerce.number().min(-180).max(180).optional().nullable(),
    serviceCenterLabel: z.string().trim().max(255).optional().nullable(),
  }),
});

export type BusinessTypeInput = z.infer<typeof businessTypeSchema>['body'];
export type UploadDocumentInput = z.infer<typeof uploadDocumentSchema>['body'];
export type CategoriesInput = z.infer<typeof categoriesSchema>['body'];
export type SoloProfileInput = z.infer<typeof soloProfileSchema>['body'];
export type CompanyProfileInput = z.infer<typeof companyProfileSchema>['body'];
export type BankDetailsInput = z.infer<typeof bankDetailsSchema>['body'];
export type ServiceRadiusInput = z.infer<typeof serviceRadiusSchema>['body'];
