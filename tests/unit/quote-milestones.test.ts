import assert from 'assert';
import { QuoteMilestoneStatus, QuotePaymentType } from '@prisma/client';
import {
  buildMilestonePaymentFields,
  customerMilestoneSummary,
  emptyMilestonePaymentFields,
  isMilestonePaymentType,
  toMilestoneApiRow,
  validateMilestonePayload,
  MILESTONE_MIN,
  MILESTONE_MAX,
} from '../../src/modules/jobs/quote-milestones';
import { BadRequestError } from '../../src/utils/errors';

/**
 * Milestone payment helpers — validation, API shaping, customer summary math.
 * Pure unit tests (no DB).
 */
export const runQuoteMilestoneTests = () => {
  console.log('\n--- Running Quote Milestone Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  // ── paymentType detection ──────────────────────────────────────────────
  (() => {
    assert.strictEqual(isMilestonePaymentType('MILESTONE'), true);
    assert.strictEqual(isMilestonePaymentType(QuotePaymentType.MILESTONE), true);
    assert.strictEqual(isMilestonePaymentType('milestone'), true);
    assert.strictEqual(isMilestonePaymentType('FULL'), false);
    assert.strictEqual(isMilestonePaymentType(null), false);
    assert.strictEqual(isMilestonePaymentType(undefined), false);
    pass('isMilestonePaymentType detects MILESTONE only');
  })();

  // ── FULL / empty API fields ────────────────────────────────────────────
  (() => {
    const empty = emptyMilestonePaymentFields();
    assert.strictEqual(empty.paymentType, 'FULL');
    assert.deepStrictEqual(empty.milestones, []);

    const built = buildMilestonePaymentFields('FULL', [
      {
        id: 'x',
        title: 'A',
        description: null,
        amount: 100,
        status: QuoteMilestoneStatus.PENDING,
        isPaid: false,
        sortOrder: 0,
      },
    ]);
    assert.strictEqual(built.paymentType, 'FULL');
    assert.strictEqual(built.milestones.length, 0);
    pass('FULL paymentType returns empty milestones (backward compatible)');
  })();

  // ── MILESTONE API fields sorted ────────────────────────────────────────
  (() => {
    const built = buildMilestonePaymentFields('MILESTONE', [
      {
        id: 'm2',
        title: 'Second',
        description: 'b',
        amount: 700,
        status: QuoteMilestoneStatus.LOCKED,
        isPaid: false,
        sortOrder: 1,
      },
      {
        id: 'm1',
        title: 'First',
        description: 'a',
        amount: 300,
        status: QuoteMilestoneStatus.PENDING,
        isPaid: false,
        sortOrder: 0,
      },
    ]);
    assert.strictEqual(built.paymentType, 'MILESTONE');
    assert.strictEqual(built.milestones.length, 2);
    assert.strictEqual(built.milestones[0].id, 'm1');
    assert.strictEqual(built.milestones[0].status, 'PENDING');
    assert.strictEqual(built.milestones[1].id, 'm2');
    assert.strictEqual(built.milestones[1].amount, 700);
    pass('MILESTONE fields sorted by sortOrder');
  })();

  // ── toMilestoneApiRow marks COMPLETED as paid ──────────────────────────
  (() => {
    const row = toMilestoneApiRow({
      id: 'm1',
      title: 'Done',
      description: null,
      amount: 400,
      status: QuoteMilestoneStatus.COMPLETED,
      isPaid: false,
    });
    assert.strictEqual(row.isPaid, true);
    assert.strictEqual(row.status, 'COMPLETED');
    pass('COMPLETED status forces isPaid true in API row');
  })();

  // ── validate FULL passthrough ──────────────────────────────────────────
  (() => {
    const res = validateMilestonePayload({
      paymentType: 'FULL',
      amount: 1500,
      milestones: undefined,
    });
    assert.strictEqual(res.paymentType, QuotePaymentType.FULL);
    assert.strictEqual(res.amount, 1500);
    assert.strictEqual(res.milestones.length, 0);
    pass('FULL validate ignores milestones and keeps amount');
  })();

  // ── validate MILESTONE happy path (amount = sum) ─────────────────────
  (() => {
    const res = validateMilestonePayload({
      paymentType: 'MILESTONE',
      amount: 1000,
      milestones: [
        { title: 'Advance Deposit', amount: 300, description: 'start' },
        { title: 'Final Handover', amount: 700 },
      ],
    });
    assert.strictEqual(res.paymentType, QuotePaymentType.MILESTONE);
    assert.strictEqual(res.amount, 1000);
    assert.strictEqual(res.milestones.length, 2);
    assert.strictEqual(res.milestones[0].title, 'Advance Deposit');
    assert.strictEqual(res.milestones[1].description, null);
    pass('MILESTONE validate accepts 2 milestones when sum matches amount');
  })();

  // ── validate MILESTONE amount omitted → use sum ────────────────────────
  (() => {
    const res = validateMilestonePayload({
      paymentType: 'MILESTONE',
      milestones: [
        { title: 'A', amount: 250.5 },
        { title: 'B', amount: 249.5 },
      ],
    });
    assert.strictEqual(res.amount, 500);
    pass('MILESTONE validate derives amount from sum when omitted');
  })();

  // ── validate rejects < 2 milestones ────────────────────────────────────
  (() => {
    let threw = false;
    try {
      validateMilestonePayload({
        paymentType: 'MILESTONE',
        amount: 100,
        milestones: [{ title: 'Only one', amount: 100 }],
      });
    } catch (e) {
      threw = e instanceof BadRequestError;
    }
    assert.strictEqual(threw, true);
    pass(`MILESTONE rejects fewer than ${MILESTONE_MIN} milestones`);
  })();

  // ── validate rejects > 10 milestones ───────────────────────────────────
  (() => {
    let threw = false;
    try {
      validateMilestonePayload({
        paymentType: 'MILESTONE',
        milestones: Array.from({ length: MILESTONE_MAX + 1 }, (_, i) => ({
          title: `M${i + 1}`,
          amount: 10,
        })),
      });
    } catch (e) {
      threw = e instanceof BadRequestError;
    }
    assert.strictEqual(threw, true);
    pass(`MILESTONE rejects more than ${MILESTONE_MAX} milestones`);
  })();

  // ── validate rejects sum mismatch ──────────────────────────────────────
  (() => {
    let threw = false;
    try {
      validateMilestonePayload({
        paymentType: 'MILESTONE',
        amount: 999,
        milestones: [
          { title: 'A', amount: 300 },
          { title: 'B', amount: 700 },
        ],
      });
    } catch (e) {
      threw = e instanceof BadRequestError;
      assert.ok(String((e as Error).message).includes('must equal'));
    }
    assert.strictEqual(threw, true);
    pass('MILESTONE rejects amount not equal to milestone sum');
  })();

  // ── validate rejects empty title / zero amount ─────────────────────────
  (() => {
    let titleFail = false;
    try {
      validateMilestonePayload({
        paymentType: 'MILESTONE',
        milestones: [
          { title: '   ', amount: 50 },
          { title: 'B', amount: 50 },
        ],
      });
    } catch (e) {
      titleFail = e instanceof BadRequestError;
    }
    let amountFail = false;
    try {
      validateMilestonePayload({
        paymentType: 'MILESTONE',
        milestones: [
          { title: 'A', amount: 0 },
          { title: 'B', amount: 50 },
        ],
      });
    } catch (e) {
      amountFail = e instanceof BadRequestError;
    }
    assert.strictEqual(titleFail, true);
    assert.strictEqual(amountFail, true);
    pass('MILESTONE rejects blank title and amount <= 0');
  })();

  // ── customer summary: nothing paid ─────────────────────────────────────
  (() => {
    const s = customerMilestoneSummary('MILESTONE', [
      { amount: 400, status: QuoteMilestoneStatus.PENDING, isPaid: false },
      { amount: 300, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
      { amount: 300, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
    ]);
    assert.strictEqual(s.amountPaid, 0);
    assert.strictEqual(s.dueNowAmount, 400);
    assert.strictEqual(s.fundedPercentage, 0);
    pass('Customer summary: dueNow = PENDING M1, funded 0%');
  })();

  // ── customer summary: M1 paid, M2 still LOCKED ─────────────────────────
  (() => {
    const s = customerMilestoneSummary('MILESTONE', [
      { amount: 400, status: QuoteMilestoneStatus.COMPLETED, isPaid: true },
      { amount: 300, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
      { amount: 300, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
    ]);
    assert.strictEqual(s.amountPaid, 400);
    assert.strictEqual(s.dueNowAmount, 0); // next not PENDING until unlock
    assert.strictEqual(s.fundedPercentage, 40);
    pass('Customer summary: after M1 paid, dueNow=0 until M2 PENDING');
  })();

  // ── customer summary: M2 PENDING after unlock ──────────────────────────
  (() => {
    const s = customerMilestoneSummary('MILESTONE', [
      { amount: 400, status: QuoteMilestoneStatus.COMPLETED, isPaid: true },
      { amount: 300, status: QuoteMilestoneStatus.PENDING, isPaid: false },
      { amount: 300, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
    ]);
    assert.strictEqual(s.amountPaid, 400);
    assert.strictEqual(s.dueNowAmount, 300);
    assert.strictEqual(s.fundedPercentage, 40);
    pass('Customer summary: after unlock, dueNow = M2 amount');
  })();

  // ── customer summary: all paid → 100% ──────────────────────────────────
  (() => {
    const s = customerMilestoneSummary('MILESTONE', [
      { amount: 500, status: QuoteMilestoneStatus.COMPLETED, isPaid: true },
      { amount: 500, status: QuoteMilestoneStatus.COMPLETED, isPaid: true },
    ]);
    assert.strictEqual(s.amountPaid, 1000);
    assert.strictEqual(s.dueNowAmount, 0);
    assert.strictEqual(s.fundedPercentage, 100);
    pass('Customer summary: all paid → fundedPercentage 100');
  })();

  // ── customer summary: FULL → zeros ─────────────────────────────────────
  (() => {
    const s = customerMilestoneSummary('FULL', [
      { amount: 400, status: QuoteMilestoneStatus.PENDING, isPaid: false },
    ]);
    assert.deepStrictEqual(s, { amountPaid: 0, dueNowAmount: 0, fundedPercentage: 0 });
    pass('Customer summary for FULL returns zeros (hide milestone UI)');
  })();

  // ── Dipen example numbers (400/300/300) ────────────────────────────────
  (() => {
    const plan = validateMilestonePayload({
      paymentType: 'MILESTONE',
      amount: 1000,
      milestones: [
        { title: 'Initial Materials & Contractor Booking', amount: 400 },
        { title: 'Hardware Mounting & Wiring', amount: 300 },
        { title: 'Grid Connection & Sign-off', amount: 300 },
      ],
    });
    assert.strictEqual(plan.amount, 1000);
    const afterM1 = customerMilestoneSummary('MILESTONE', [
      { amount: 400, status: QuoteMilestoneStatus.COMPLETED, isPaid: true },
      { amount: 300, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
      { amount: 300, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
    ]);
    assert.strictEqual(afterM1.fundedPercentage, 40);
    pass('Dipen sample plan 400+300+300 and 40% funded after M1');
  })();

  console.log(`\n  Quote milestone tests completed: ${n} passed`);
  return n;
};
