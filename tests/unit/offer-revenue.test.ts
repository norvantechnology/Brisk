import assert from 'assert';
import { groupOfferRevenue } from '../../src/modules/offers/offer-revenue';

export const runOfferRevenueTests = () => {
  console.log('\n--- Running Offer Revenue Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  const flat = groupOfferRevenue(
    ['offer-a', 'offer-b'],
    [
      { offerId: 'offer-a', discount: 10 },
      { offerId: 'offer-a', discount: 10 },
      { offerId: 'offer-a', discount: 10 },
      { offerId: 'offer-a', discount: 10 },
      { offerId: 'offer-a', discount: 10 },
    ]
  );
  assert.strictEqual(flat.get('offer-a'), 50);
  assert.strictEqual(flat.get('offer-b'), 0);
  pass('Flat €10 used by 5 customers returns revenueGenerated 50');

  const capped = groupOfferRevenue(
    ['offer-c'],
    [
      { offerId: 'offer-c', discount: 40 },
      { offerId: 'offer-c', discount: 12.5 },
    ]
  );
  assert.strictEqual(capped.get('offer-c'), 52.5);
  pass('Uses the actual invoice discount, including capped or percentage amounts');

  return n;
};
