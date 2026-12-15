import { Router } from 'express';
import { sendResponse } from '../utils/apiResponse';
import { RealtimeEvents } from './events';

const router = Router();

/**
 * @swagger
 * /realtime:
 *   get:
 *     summary: Realtime (Socket.IO) connection guide for mobile
 *     tags: ['Realtime']
 *     description: |
 *       **Existing REST job/payment APIs are unchanged.** Socket.IO is additive —
 *       listen for live events so the app updates without pull-to-refresh.
 *
 *       **Connect (same host as REST):**
 *       - URL: `http://<host>:3000` (path `/socket.io`)
 *       - Auth: `auth: { token: "<accessToken>" }` **or** header `Authorization: Bearer <accessToken>`
 *       - Same customer/trader JWT as REST (`type=user_access`)
 *
 *       **Auto-joined room:** `user:{userId}`
 *
 *       **Client → server:**
 *       - `job:subscribe` `{ "jobId": "..." }` (owner, assigned trader, or trader with quote/site-visit — same as chat)
 *       - `job:unsubscribe` `{ "jobId": "..." }`
 *       - `booking:subscribe` `{ "bookingId": "..." }`
 *
 *       **Server → client events:** see `data.events` in this response.
 *       Live chat: listen for `chat:message` after `job:subscribe` (inbox still uses `notification:new`).
 *       Read receipts: listen for `chat:read` — set `readAt` on your `isMine` messages (blue double tick).
 *     responses:
 *       200:
 *         description: Connection contract for mobile Socket.IO client.
 */
router.get('/', (_req, res) => {
  sendResponse({
    res,
    statusCode: 200,
    message: 'Realtime Socket.IO contract.',
    data: {
      transport: 'socket.io',
      path: '/socket.io',
      auth: {
        preferred: 'handshake.auth.token = accessToken',
        alternate: 'Authorization: Bearer <accessToken>',
        queryFallback: '?token=<accessToken>',
      },
      rooms: {
        autoJoin: 'user:{userId}',
        tradersDiscover:
          'traders:discover + traders:category:{categoryId} (verified traders only, on connect)',
        job: 'job:{jobId} via job:subscribe',
        booking: 'booking:{bookingId} via booking:subscribe',
      },
      clientEmits: ['job:subscribe', 'job:unsubscribe', 'booking:subscribe'],
      serverEmits: Object.values(RealtimeEvents),
      notes: [
        'REST APIs under /jobs and /payments are unchanged.',
        'When a customer publishes a marketplace job (PUBLISHED, no assigned trader), traders in matching category / service area receive `job:published` and `job:created` (same payload, source: marketplace).',
        'On those events, soft-refresh GET /traders/jobs/discover or upsert the card from payload.',
        'On event for own jobs, patch local state or soft-refresh GET /jobs/{id} / GET /invoices/{id}.',
        'After login, connect socket; on logout, disconnect. Reconnect after verification approval to join discover rooms.',
        'Open a chat thread → job:subscribe → listen for chat:message to append live; keep notification:new for inbox badges.',
        'Listen for chat:read to update blue double ticks on isMine messages (readAt). Optional: POST /chats/{jobId}/read when a chat:message arrives while the screen is already open.',
      ],
    },
  });
});

export default router;
