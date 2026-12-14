import assert from 'assert';
import { QuoteMilestoneStatus, QuotePaymentType } from '@prisma/client';
import {
  buildMilestonePaymentFields,
  customerMilestoneSummary,
  emptyMilestonePaymentFields,
  isMilestonePaymentType,
  canEditAcceptedMilestoneQuote,
  shouldUseMilestonePartialPayment,
  allQuoteMilestonesPaid,
  sumPaidMilestoneAmount,
  sumCustomerInvoiceDisplayTotal,
  isUnpaidMilestoneBilled,
  resolveNextUnpaidMilestone,
  resolveTraderMilestoneRequestAmount,
  toMilestoneApiRow,
  validateMilestonePayload,
  resolveQuoteSummaryServiceCharge,
  resolveCustomerQuoteDueNowAmount,
  resolveMilestoneInstallmentTotals,
  MILESTONE_MIN,
  MILESTONE_MAX,
} from '../../src/modules/jobs/quote-milestones';
import { BadRequestError } from '../../src/utils/errors';
import { buildCustomerPaymentSummaryList, computeInvoiceBreakdown } from '../../src/modules/jobs/jobs.service';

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

  // ── Payment Summary base: FULL vs current milestone ───────────────────
  (() => {
    const plan = [
      { amount: 1000, status: QuoteMilestoneStatus.PENDING, isPaid: false },
      { amount: 1000, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
      { amount: 1000, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
    ];
    assert.strictEqual(resolveQuoteSummaryServiceCharge('FULL', 3000, plan), 3000);
    assert.strictEqual(resolveQuoteSummaryServiceCharge('MILESTONE', 3000, plan), 1000);
    pass('Payment Summary base: FULL keeps 3000, MILESTONE uses current M1 1000');
  })();

  (() => {
    const afterM1 = [
      { amount: 1000, status: QuoteMilestoneStatus.COMPLETED, isPaid: true },
      { amount: 1000, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
      { amount: 1000, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
    ];
    assert.strictEqual(resolveQuoteSummaryServiceCharge('MILESTONE', 3000, afterM1), 0);
    pass('Payment Summary base after M1 paid is 0 until next milestone is unlocked');
  })();

  (() => {
    const m2Due = [
      { amount: 1000, status: QuoteMilestoneStatus.COMPLETED, isPaid: true },
      { amount: 1000, status: QuoteMilestoneStatus.PENDING, isPaid: false },
      { amount: 1000, status: QuoteMilestoneStatus.LOCKED, isPaid: false },
    ];
    assert.strictEqual(resolveQuoteSummaryServiceCharge('MILESTONE', 3000, m2Due), 1000);
    pass('Payment Summary base after unlock uses current M2 amount');
  })();

  // ── Screenshot example: M1 Payment Summary must not use full €3000 ─────
  (() => {
    const full = computeInvoiceBreakdown({
      serviceCharge: 3000,
      traderOfferDiscount: 0,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
    });
    const m1 = computeInvoiceBreakdown({
      serviceCharge: 1000,
      traderOfferDiscount: 0,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
    });
    assert.strictEqual(full.serviceCharge, 3000);
    assert.strictEqual(full.traderVatAmount, 405);
    assert.strictEqual(full.platformFee, 300);
    assert.strictEqual(full.platformFeeVat, 69);
    assert.strictEqual(full.totalAmount, 3774);

    assert.strictEqual(m1.serviceCharge, 1000);
    assert.strictEqual(m1.traderVatAmount, 135);
    assert.strictEqual(m1.platformFee, 100);
    assert.strictEqual(m1.platformFeeVat, 23);
    assert.strictEqual(m1.totalAmount, 1258);

    const formatCur = (amt: number) => `€ ${Math.abs(amt).toFixed(2)}`;
    const rows = buildCustomerPaymentSummaryList({
      serviceFee: m1.serviceCharge,
      platformFee: m1.platformFee,
      platformFeeType: 'PERCENTAGE',
      platformFeePercentage: 10,
      traderVatAmount: m1.traderVatAmount,
      traderVatPercent: 13.5,
      platformFeeVat: m1.platformFeeVat,
      platformFeeVatPercent: 23,
      totalVat: m1.tax,
      formatCur,
    });
    assert.strictEqual(rows[0].label, 'Base Service Amount');
    assert.strictEqual(rows[0].amount, '€ 1000.00');
    assert.ok(rows.some((r) => r.label === 'Trader VAT (13.5%)' && r.amount === '€ 135.00'));
    assert.ok(rows.some((r) => r.label === 'Trader Subtotal' && r.amount === '€ 1135.00'));
    assert.ok(rows.some((r) => r.label === 'Platform Service Fee (10%)' && r.amount === '€ 100.00'));
    assert.ok(rows.some((r) => r.label === 'VAT on Platform Fee (23%)' && r.amount === '€ 23.00'));
    pass('Milestone Payment Summary breakdown uses M1 €1000 → €1258, not full €3774');
  })();

  // ── Later milestone uses existing partial-payment amount style ─────────
  (() => {
    const formatCur = (amt: number) => `€ ${Math.abs(amt).toFixed(2)}`;
    const rows = buildCustomerPaymentSummaryList({
      serviceFee: 1000,
      platformFee: 0,
      traderVatAmount: 0,
      platformFeeVat: 0,
      totalVat: 0,
      formatCur,
    });
    assert.strictEqual(rows[0].label, 'Base Service Amount');
    assert.strictEqual(rows[0].amount, '€ 1000.00');
    assert.ok(!rows.some((r) => r.label.startsWith('Platform Service Fee')));
    pass('Milestone 2/3 Payment Summary shows current stage €1000, not full job');
  })();

  // ── Accepted FULL stays locked; accepted MILESTONE stays editable ──────
  (() => {
    assert.strictEqual(
      canEditAcceptedMilestoneQuote({
        paymentType: 'FULL',
        quoteStatus: 'ACCEPTED',
        jobStatus: 'PAYMENT_PENDING',
      }),
      false
    );
    assert.strictEqual(
      canEditAcceptedMilestoneQuote({
        paymentType: 'MILESTONE',
        quoteStatus: 'PENDING',
        jobStatus: 'PUBLISHED',
      }),
      false
    );
    assert.strictEqual(
      canEditAcceptedMilestoneQuote({
        paymentType: 'MILESTONE',
        quoteStatus: 'ACCEPTED',
        jobStatus: 'PAYMENT_PENDING',
      }),
      true
    );
    assert.strictEqual(
      canEditAcceptedMilestoneQuote({
        paymentType: 'MILESTONE',
        quoteStatus: 'ACCEPTED',
        jobStatus: 'SCHEDULED',
      }),
      true
    );
    assert.strictEqual(
      canEditAcceptedMilestoneQuote({
        paymentType: 'MILESTONE',
        quoteStatus: 'ACCEPTED',
        jobStatus: 'IN_PROGRESS',
      }),
      true
    );
    assert.strictEqual(
      canEditAcceptedMilestoneQuote({
        paymentType: 'MILESTONE',
        quoteStatus: 'ACCEPTED',
        jobStatus: 'COMPLETED',
      }),
      false
    );
    assert.strictEqual(
      canEditAcceptedMilestoneQuote({
        paymentType: 'MILESTONE',
        quoteStatus: 'ACCEPTED',
        jobStatus: 'CANCELLED',
      }),
      false
    );
    pass('Accepted FULL stays locked; accepted MILESTONE unpaid stages stay editable');
  })();

  // ── Billed unpaid milestones stay locked; cancelled requests stay editable ─
  (() => {
    assert.strictEqual(
      isUnpaidMilestoneBilled({
        isPaid: false,
        status: QuoteMilestoneStatus.PENDING,
        paymentRequestId: null,
      }),
      false
    );
    assert.strictEqual(
      isUnpaidMilestoneBilled({
        isPaid: false,
        status: QuoteMilestoneStatus.PENDING,
        paymentRequestId: 'pr-1',
        paymentRequestStatus: 'SENT',
      }),
      true
    );
    assert.strictEqual(
      isUnpaidMilestoneBilled({
        isPaid: false,
        status: QuoteMilestoneStatus.PENDING,
        paymentRequestId: 'pr-1',
        paymentRequestStatus: 'CANCELLED',
      }),
      false
    );
    assert.strictEqual(
      isUnpaidMilestoneBilled({
        isPaid: true,
        status: QuoteMilestoneStatus.COMPLETED,
        paymentRequestId: 'pr-1',
        paymentRequestStatus: 'PAID',
      }),
      false
    );
    pass('Unpaid billed milestones stay locked until the payment request is cancelled');
  })();

  // ── After finish, unpaid milestone stages still use partial payment ─────
  (() => {
    assert.strictEqual(
      shouldUseMilestonePartialPayment({
        paymentType: 'FULL',
        milestones: [],
      }),
      false
    );
    assert.strictEqual(
      shouldUseMilestonePartialPayment({
        paymentType: 'MILESTONE',
        milestones: [
          { isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
          { isPaid: false, status: QuoteMilestoneStatus.LOCKED },
        ],
      }),
      true
    );
    assert.strictEqual(
      shouldUseMilestonePartialPayment({
        paymentType: 'MILESTONE',
        milestones: [
          { isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
          { isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
        ],
      }),
      false
    );
    pass('Unpaid milestone stages still require partial payment after work is finished');
  })();

  // ── request-payment compatibility stays milestone-only ─────────────────
  (() => {
    assert.strictEqual(
      shouldUseMilestonePartialPayment({
        paymentType: 'FULL',
        milestones: [
          { isPaid: false, status: QuoteMilestoneStatus.PENDING },
        ],
      }),
      false
    );
    assert.strictEqual(
      shouldUseMilestonePartialPayment({
        paymentType: 'MILESTONE',
        milestones: [
          { isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
          { isPaid: false, status: QuoteMilestoneStatus.LOCKED },
        ],
      }),
      true
    );
    pass('request-payment milestone routing does not apply to FULL jobs');
  })();

  // ── Trader Request Payment uses the current unpaid milestone amount ────
  (() => {
    const afterM1 = [
      { amount: 1000, status: QuoteMilestoneStatus.COMPLETED, isPaid: true, sortOrder: 0 },
      { amount: 1500, status: QuoteMilestoneStatus.LOCKED, isPaid: false, sortOrder: 1 },
      { amount: 500, status: QuoteMilestoneStatus.LOCKED, isPaid: false, sortOrder: 2 },
    ];
    const next = resolveNextUnpaidMilestone(afterM1);
    assert.strictEqual(next?.amount, 1500);
    assert.strictEqual(
      resolveTraderMilestoneRequestAmount({ paymentType: 'MILESTONE', milestones: afterM1 }),
      1500
    );
    assert.strictEqual(
      resolveTraderMilestoneRequestAmount({ paymentType: 'FULL', milestones: afterM1 }),
      null
    );
    assert.strictEqual(
      resolveTraderMilestoneRequestAmount({
        paymentType: 'MILESTONE',
        milestones: [
          { amount: 1000, status: QuoteMilestoneStatus.COMPLETED, isPaid: true, sortOrder: 0 },
          { amount: 1500, status: QuoteMilestoneStatus.COMPLETED, isPaid: true, sortOrder: 1 },
        ],
      }),
      null
    );
    pass('Trader Request Payment amount is current unpaid milestone €1500, FULL stays unused');
  })();

  (() => {
    assert.strictEqual(
      allQuoteMilestonesPaid({
        paymentType: 'FULL',
        milestones: [],
      }),
      false
    );
    assert.strictEqual(
      allQuoteMilestonesPaid({
        paymentType: 'MILESTONE',
        milestones: [
          { isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
          { isPaid: false, status: QuoteMilestoneStatus.LOCKED },
        ],
      }),
      false
    );
    assert.strictEqual(
      allQuoteMilestonesPaid({
        paymentType: 'MILESTONE',
        milestones: [
          { isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
          { isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
        ],
      }),
      true
    );
    pass('All-paid milestone plan is detected; FULL stays unused');
  })();

  (() => {
    assert.strictEqual(
      sumPaidMilestoneAmount({
        paymentType: 'FULL',
        milestones: [
          { amount: 100, isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
          { amount: 100, isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
        ],
      }),
      0
    );
    assert.strictEqual(
      sumPaidMilestoneAmount({
        paymentType: 'MILESTONE',
        milestones: [
          { amount: 100, isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
          { amount: 100, isPaid: false, status: QuoteMilestoneStatus.LOCKED },
        ],
      }),
      100
    );
    assert.strictEqual(
      sumPaidMilestoneAmount({
        paymentType: 'MILESTONE',
        milestones: [
          { amount: 100, isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
          { amount: 100, isPaid: true, status: QuoteMilestoneStatus.COMPLETED },
        ],
      }),
      200
    );
    pass('Paid milestone total is €200 after both stages; FULL stays unused');
  })();

  (() => {
    assert.strictEqual(
      sumCustomerInvoiceDisplayTotal({
        baseRate: 300,
        materialsTotal: 50,
        siteVisitFee: 30,
        platformFee: 20,
        vatAmount: 4.6,
      }),
      404.6
    );
    pass('Customer milestone invoice total matches displayed paid rows');
  })();

  (() => {
    assert.strictEqual(
      resolveCustomerQuoteDueNowAmount({
        isMilestoneQuote: true,
        stageDueAmount: 100,
        bookingInvoicePaid: false,
        payableTotal: 142.3,
        laterStageAmount: 100,
      }),
      142.3
    );
    assert.strictEqual(
      resolveCustomerQuoteDueNowAmount({
        isMilestoneQuote: true,
        stageDueAmount: 0,
        bookingInvoicePaid: true,
        payableTotal: 142.3,
        laterStageAmount: 100,
      }),
      0
    );
    assert.strictEqual(
      resolveCustomerQuoteDueNowAmount({
        isMilestoneQuote: true,
        stageDueAmount: 200,
        bookingInvoicePaid: true,
        payableTotal: 142.3,
        laterStageAmount: 200,
      }),
      200
    );
    assert.strictEqual(
      resolveCustomerQuoteDueNowAmount({
        isMilestoneQuote: false,
        stageDueAmount: 0,
        bookingInvoicePaid: false,
        payableTotal: 142.3,
        laterStageAmount: 300,
      }),
      0
    );
    pass('Customer Due Now matches Accept & Pay total, later milestone stays stage amount');
  })();

  (() => {
    const materialsDue = resolveMilestoneInstallmentTotals({
      isMilestoneJob: true,
      pendingCurrentTotal: 50,
      fullJobTotal: 416.9,
      amountPaid: 142.3,
    });
    assert.deepStrictEqual(materialsDue, { totalJobAmount: 50, dueBalance: 50 });

    const milestoneDue = resolveMilestoneInstallmentTotals({
      isMilestoneJob: true,
      pendingCurrentTotal: 200,
      fullJobTotal: 416.9,
      amountPaid: 142.3,
    });
    assert.deepStrictEqual(milestoneDue, { totalJobAmount: 200, dueBalance: 200 });

    const idle = resolveMilestoneInstallmentTotals({
      isMilestoneJob: true,
      pendingCurrentTotal: null,
      fullJobTotal: 416.9,
      amountPaid: 142.3,
    });
    assert.deepStrictEqual(idle, { totalJobAmount: 142.3, dueBalance: 0 });

    const fullMaterials = resolveMilestoneInstallmentTotals({
      isMilestoneJob: false,
      pendingCurrentTotal: 50,
      fullJobTotal: 416.9,
      amountPaid: 142.3,
    });
    assert.deepStrictEqual(fullMaterials, { totalJobAmount: 416.9, dueBalance: 274.6 });

    const formatCur = (amt: number) => `€ ${Math.abs(amt).toFixed(2)}`;
    const rows = buildCustomerPaymentSummaryList({
      serviceFee: 0,
      materialsTotal: 50,
      siteVisitFee: 0,
      platformFee: 0,
      traderVatAmount: 0,
      platformFeeVat: 0,
      totalVat: 0,
      formatCur,
    });
    assert.ok(rows.some((r) => r.label === 'Materials & Consumables' && r.amount === '€ 50.00'));
    assert.ok(!rows.some((r) => r.label === 'Base Service Amount'));
    assert.ok(!rows.some((r) => r.label === 'Site Visit Fee'));
    assert.ok(!rows.some((r) => r.label.startsWith('Platform Service Fee')));
    pass('Milestone materials Pay Now due and summary stay €50; FULL remaining balance unchanged');
  })();

  console.log(`\n  Quote milestone tests completed: ${n} passed`);
  return n;
};
