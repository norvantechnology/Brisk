import { z } from 'zod';

const currencyCodeSchema = z
  .string()
  .trim()
  .length(3)
  .transform((v) => v.toUpperCase());

const mobileNumberSchema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{1,14}$/, 'Mobile number must be in E.164 format (e.g. +353871234567)');

export const updateProfileSchema = z.object({
  body: z.object({
    fullName: z.string().trim().min(2, 'Name must be at least 2 characters long').optional(),
    alternatePhone: mobileNumberSchema.optional().or(z.literal('').transform(() => undefined)),
    city: z.string().trim().min(1).optional(),
    country: z.string().trim().min(1).optional(),
    profilePhotoUrl: z.string().url('Profile photo must be a valid URL').optional(),
    preferredLanguage: z.string().trim().min(1).optional(),
    preferredTimeSlot: z.string().trim().min(1).optional(),
    preferredCurrency: currencyCodeSchema.optional(),
    emailNotifications: z.boolean().optional(),
    smsAlerts: z.boolean().optional(),
    promoNotifications: z.boolean().optional(),
  }),
});

/** Accepts "phone" as an alias of "mobile". */
const contactUpdateTypeSchema = z.preprocess(
  (v) => (v === 'phone' ? 'mobile' : v),
  z.enum(['email', 'mobile'])
);

export const requestContactUpdateOtpSchema = z.object({
  body: z
    .object({
      type: contactUpdateTypeSchema,
      newValue: z.string().trim().min(1, 'New email or mobile number is required'),
    })
    .superRefine((data, ctx) => {
      if (data.type === 'email') {
        const parsed = z.string().email().safeParse(data.newValue);
        if (!parsed.success) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['newValue'],
            message: 'Please provide a valid email address.',
          });
        }
      } else {
        const parsed = mobileNumberSchema.safeParse(data.newValue);
        if (!parsed.success) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['newValue'],
            message: 'Mobile number must be in E.164 format (e.g. +353871234567).',
          });
        }
      }
    }),
});

export const verifyContactUpdateOtpSchema = z.object({
  body: z.object({
    type: contactUpdateTypeSchema,
    otp: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'OTP must be a 6-digit code.'),
  }),
});

export const deactivateAccountSchema = z.object({
  body: z.object({
    reason: z.string().trim().min(3, 'Please provide a reason for account deactivation.'),
    additionalComments: z.string().trim().optional(),
  }),
});

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>['body'];
export type RequestContactUpdateOtpInput = z.infer<typeof requestContactUpdateOtpSchema>['body'];
export type VerifyContactUpdateOtpInput = z.infer<typeof verifyContactUpdateOtpSchema>['body'];
export type DeactivateAccountInput = z.infer<typeof deactivateAccountSchema>['body'];
