import assert from 'assert';
import { mapLoyaltyTransactionToHistoryItem } from '../../src/modules/loyalty/loyalty.service';

const jobId = '11111111-2222-3333-4444-555555555555';
const jobById = new Map([
  [jobId, { id: jobId, jobRef: 'BRK-1042', title: 'Boiler Repair Service' }],
]);
const createdAt = new Date('2027-01-01T10:30:00.000Z');

// 1. Job completion earned points
const earned = mapLoyaltyTransactionToHistoryItem(
  {
    id: 'txn_001',
    pointsChange: 50,
    reason: `Earned 50 BRISK loyalty points for completed job "Boiler Repair Service" [job:${jobId}]`,
    createdAt,
  },
  jobById
);
assert.deepStrictEqual(earned, {
  id: 'txn_001',
  jobId,
  jobRef: 'BRK-1042',
  jobTitle: 'Boiler Repair Service',
  points: 50,
  type: 'EARNED',
  description: 'Earned 50 BRISK loyalty points for completed job "Boiler Repair Service"',
  createdAt: '2027-01-01T10:30:00.000Z',
});

// 2. Loyalty offer redemption (negative pointsChange -> positive points + USED)
const used = mapLoyaltyTransactionToHistoryItem(
  {
    id: 'txn_002',
    pointsChange: -20,
    reason: 'Redeemed loyalty offer: 10% Off Plumbing Services',
    createdAt,
  },
  jobById
);
assert.deepStrictEqual(used, {
  id: 'txn_002',
  jobId: null,
  jobRef: null,
  jobTitle: '10% Off Plumbing Services',
  points: 20,
  type: 'USED',
  description: 'Redeemed loyalty offer: 10% Off Plumbing Services',
  createdAt: '2027-01-01T10:30:00.000Z',
});

// 3. Generic bonus transaction (no job, no offer)
const bonus = mapLoyaltyTransactionToHistoryItem(
  {
    id: 'txn_003',
    pointsChange: 100,
    reason: 'Lifetime points earned for completed job payments',
    createdAt,
  },
  jobById
);
assert.deepStrictEqual(bonus, {
  id: 'txn_003',
  jobId: null,
  jobRef: null,
  jobTitle: null,
  points: 100,
  type: 'EARNED',
  description: 'Lifetime points earned for completed job payments',
  createdAt: '2027-01-01T10:30:00.000Z',
});

console.log('ALL_LOYALTY_HISTORY_TESTS_PASSED');
