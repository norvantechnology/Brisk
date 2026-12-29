import assert from 'assert';
import { JobQuoteType } from '@prisma/client';
import {
  buildJobFormConfig,
  customerEntersJobPrice,
} from '../../src/modules/jobs/jobs.form-config';

export const runTraderPricedOfferTests = () => {
  console.log('\n--- Running Trader Priced Offer Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  assert.strictEqual(
    customerEntersJobPrice({ priceEnabled: true, priceEnteredBy: 'TRADER' }),
    false
  );
  pass('Trader-priced subcategory does not ask the customer for a price');

  assert.strictEqual(
    customerEntersJobPrice({ priceEnabled: true, priceEnteredBy: 'CUSTOMER' }),
    true
  );
  pass('Customer-priced subcategory still requires the customer price');

  const traderPriced = buildJobFormConfig({
    offerApplied: true,
    subcategory: {
      siteVisitEnabled: false,
      priceEnabled: true,
      priceEnteredBy: 'TRADER',
    },
  });
  assert.strictEqual(traderPriced.showBudgetRange, false);
  assert.strictEqual(traderPriced.defaultQuoteType, JobQuoteType.REMOTE);
  assert.strictEqual(traderPriced.nextAfterLocation, 'WAITING_FOR_QUOTES');
  pass('Trader-priced offer waits for a quote after location');

  const customerPriced = buildJobFormConfig({
    offerApplied: true,
    subcategory: {
      siteVisitEnabled: false,
      priceEnabled: true,
      priceEnteredBy: 'CUSTOMER',
    },
  });
  assert.strictEqual(customerPriced.showBudgetRange, true);
  assert.strictEqual(customerPriced.nextAfterLocation, 'SITE_VISIT_PAY_FEE');
  pass('Customer-priced offer still goes to payment after location');

  return n;
};
