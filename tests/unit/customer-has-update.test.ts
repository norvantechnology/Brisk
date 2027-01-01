import assert from 'assert';
import { computeCustomerHasUpdate } from '../../src/modules/jobs/jobs.service';

const t = (offsetSec: number) => new Date(Date.UTC(2026, 11, 1, 12, 0, offsetSec));

// 1. Freshly created job with no updates -> false
assert.strictEqual(
  computeCustomerHasUpdate({
    createdAt: t(0),
    updatedAt: t(1),
    customerLastViewedAt: null,
  }),
  false,
  'fresh job with no updates should have hasUpdate=false'
);

// 2. Job status updated (no view yet) -> true
assert.strictEqual(
  computeCustomerHasUpdate({
    createdAt: t(0),
    updatedAt: t(10),
    customerLastViewedAt: null,
  }),
  true,
  'updated job with no view yet should have hasUpdate=true'
);

// 3. New quote received (even if job.updatedAt unchanged) -> true
assert.strictEqual(
  computeCustomerHasUpdate({
    createdAt: t(0),
    updatedAt: t(0),
    customerLastViewedAt: null,
    latestQuoteUpdatedAt: t(5),
  }),
  true,
  'job with new quote should have hasUpdate=true'
);

// 4. Customer opened Job Details after update -> false
assert.strictEqual(
  computeCustomerHasUpdate({
    createdAt: t(0),
    updatedAt: t(10),
    customerLastViewedAt: t(20),
    latestQuoteUpdatedAt: t(5),
  }),
  false,
  'viewed job with no newer updates should have hasUpdate=false'
);

// 5. Repeat: another update arrives after viewing -> true
assert.strictEqual(
  computeCustomerHasUpdate({
    createdAt: t(0),
    updatedAt: t(10),
    customerLastViewedAt: t(20),
    latestQuoteUpdatedAt: t(5),
    latestSiteVisitUpdatedAt: t(25),
  }),
  true,
  'reschedule/site-visit update after view should set hasUpdate=true again'
);

// 6. Payment request arrives after viewing -> true
assert.strictEqual(
  computeCustomerHasUpdate({
    createdAt: t(0),
    updatedAt: t(10),
    customerLastViewedAt: t(30),
    latestPaymentRequestUpdatedAt: t(35),
  }),
  true,
  'payment request after view should set hasUpdate=true'
);

// 7. Booking update (e.g. reschedule/arrived) after viewing -> true
assert.strictEqual(
  computeCustomerHasUpdate({
    createdAt: t(0),
    updatedAt: t(10),
    customerLastViewedAt: t(30),
    bookingUpdatedAt: t(40),
  }),
  true,
  'booking update after view should set hasUpdate=true'
);

// 8. Viewed after all updates -> false
assert.strictEqual(
  computeCustomerHasUpdate({
    createdAt: t(0),
    updatedAt: t(10),
    customerLastViewedAt: t(50),
    bookingUpdatedAt: t(40),
    latestQuoteUpdatedAt: t(5),
    latestSiteVisitUpdatedAt: t(25),
    latestPaymentRequestUpdatedAt: t(35),
  }),
  false,
  'viewing after all updates resets hasUpdate back to false'
);

console.log('ALL_HAS_UPDATE_TESTS_PASSED');
