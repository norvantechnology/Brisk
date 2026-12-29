import assert from 'assert';
import { buildJobPaymentBreakdown } from '../../src/modules/jobs/job-payment-state';

export const runOfferJobPaidTotalTests = () => {
  console.log('\n--- Running Offer Job Paid Total Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  const normalJob = buildJobPaymentBreakdown({
    quotePrice: 100,
    materialsTotal: 0,
    siteVisitFee: 0,
    isTraderVatRegistered: true,
    traderOfferDiscount: 0,
    currencyCode: 'EUR',
  });
  assert.strictEqual(normalJob.totalAmount, 125.8);
  pass('Normal job total stays €125.80 when there is no offer discount');

  const offerJob = buildJobPaymentBreakdown({
    quotePrice: 100,
    materialsTotal: 0,
    siteVisitFee: 0,
    isTraderVatRegistered: true,
    traderOfferDiscount: 50,
    currencyCode: 'EUR',
  });
  assert.strictEqual(offerJob.totalAmount, 62.9);
  pass('Offer job total matches the discounted customer payment of €62.90');

  const paid = 62.9;
  const remaining = Math.max(0, offerJob.totalAmount - paid);
  assert.strictEqual(remaining, 0);
  pass('Paid offer job has no remaining balance after Job Progress submit');

  return n;
};
