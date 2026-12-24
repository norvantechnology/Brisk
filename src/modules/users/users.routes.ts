import { Router } from 'express';
import * as usersController from './users.controller';
import { validate } from '../../middlewares/validate.middleware';
import { authMiddleware } from '../../middlewares/auth.middleware';
import {
  updateProfileSchema,
  deactivateAccountSchema,
  requestContactUpdateOtpSchema,
  verifyContactUpdateOtpSchema,
} from './users.validation';

const router = Router();

router.use(authMiddleware);

/**
 * @swagger
 * /users/me:
 *   get:
 *     summary: Get full Customer or Trader user profile (email is read-only)
 *     tags: ['Customer / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       `data` is a flat profile object (not nested under `profile`).
 *
 *       **Deactivation:** when `isDeactivationInProgress` is `true`, disable the Deactivate Account button
 *       and show `deactivationMessage` (e.g. "Your account deactivation request is in progress.").
 *     responses:
 *       200:
 *         description: |
 *           Flat profile in `data`: id, fullName, email, mobileCountryCode (+353), mobileNumber (local digits only),
 *           profilePhotoUrl, city, country, preferredLanguage, preferredTimeSlot, preferredCurrency (ISO 4217),
 *           emailNotifications, smsAlerts,
 *           promoNotifications, isDeactivationInProgress, deactivationMessage, etc.
 *
 *           **Mobile:** stored as E.164 in DB; response splits into `mobileCountryCode` + `mobileNumber` (no + prefix on local part).
 *           **Update:** PATCH still sends full E.164 in `mobileNumber` body field (e.g. +353871234567).
 */
router.get('/me', usersController.getProfile);

/**
 * @swagger
 * /users/me/stats:
 *   get:
 *     summary: Get derived profile stats (jobs posted, saved traders count)
 *     tags: ['Customer / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       `data` is a flat stats object (not nested under `stats`).
 *     responses:
 *       200:
 *         description: |
 *           Flat stats in `data`: jobsPosted, savedTradersCount, reviewsGivenCount, avgRating.
 */
router.get('/me/stats', usersController.getStats);

/**
 * @swagger
 * /users/me:
 *   patch:
 *     summary: Update user profile and notification preferences (email cannot be changed)
 *     tags: ['Customer / Profile']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               fullName: { type: string, example: Jane Doe }
 *               mobileNumber: { type: string, example: "+353871234567" }
 *               alternatePhone: { type: string, example: "+353871234568" }
 *               city: { type: string, example: Dublin }
 *               country: { type: string, example: Ireland }
 *               profilePhotoUrl: { type: string, example: "https://cdn.example.com/photo.jpg" }
 *               preferredLanguage: { type: string, example: "English (UK)" }
 *               preferredCurrency: { type: string, example: "EUR", description: "ISO 4217 — affects new transactions only; order history keeps original currency." }
 *               preferredTimeSlot: { type: string, example: "Morning (09:00 - 12:00)" }
 *               emailNotifications: { type: boolean, example: true }
 *               smsAlerts: { type: boolean, example: true }
 *               promoNotifications: { type: boolean, example: false }
 *     responses:
 *       200:
 *         description: Profile updated. Same flat shape as GET /users/me (mobileCountryCode + local mobileNumber).
 */
router.patch('/me', validate(updateProfileSchema), usersController.updateProfile);

/**
 * @swagger
 * /users/me/contact-update/request-otp:
 *   post:
 *     summary: Request OTP to update email address or mobile number
 *     tags: ['Customer / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Sends a 6-digit OTP to the **new** email address (`type: "email"`).
 *       Call this same endpoint again after the 60-second cooldown to resend.
 *       **Note:** `type: "mobile"` is currently disabled (returns 400) until an SMS provider is wired.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [type, newValue]
 *             properties:
 *               type:
 *                 type: string
 *                 enum: [email, mobile]
 *                 example: email
 *               newValue:
 *                 type: string
 *                 example: newemail@example.com
 *     responses:
 *       200:
 *         description: OTP sent to the new email or mobile number.
 *       409:
 *         description: Email or mobile number is already registered to another account.
 *       429:
 *         description: Resend cooldown active.
 */
router.post(
  '/me/contact-update/request-otp',
  validate(requestContactUpdateOtpSchema),
  usersController.requestContactUpdateOtp
);

/**
 * @swagger
 * /users/me/contact-update/verify-otp:
 *   post:
 *     summary: Verify OTP and automatically update email address or mobile number
 *     tags: ['Customer / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Verifies the 6-digit OTP, updates the user's email or mobile number automatically in the database
 *       (no need to call `PATCH /users/me`), and returns the flat user profile object directly in `data`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [type, otp]
 *             properties:
 *               type:
 *                 type: string
 *                 enum: [email, mobile]
 *                 example: email
 *               otp:
 *                 type: string
 *                 example: "123456"
 *     responses:
 *       200:
 *         description: Email or mobile number updated. Flat user profile returned directly in `data`.
 *       400:
 *         description: Invalid or expired OTP.
 *       409:
 *         description: Email or mobile number is already registered to another account.
 */
router.post(
  '/me/contact-update/verify-otp',
  validate(verifyContactUpdateOtpSchema),
  usersController.verifyContactUpdateOtp
);

/**
 * @swagger
 * /users/deactivate:
 *   post:
 *     summary: Submit GDPR account deactivation request (processed in 24–48 hours)
 *     tags: ['Customer / Profile']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - reason
 *             properties:
 *               reason:
 *                 type: string
 *                 example: Privacy concerns
 *               additionalComments:
 *                 type: string
 *                 example: I no longer need the service.
 *     responses:
 *       201:
 *         description: Deactivation request submitted successfully.
 *       409:
 *         description: A deletion request is already in progress.
 */
router.post('/deactivate', validate(deactivateAccountSchema), usersController.deactivateAccount);

export default router;
