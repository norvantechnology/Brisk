import assert from 'assert';
import {
  groupTraderOfferClaims,
  serializeTraderOfferClaim,
} from '../../src/modules/traders/offers/trader-offers.claims';

export const runTraderOfferClaimsTests = () => {
  console.log('\n--- Running Trader Offer Claims Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  const serialized = serializeTraderOfferClaim({
    id: 'bf0ba20f-6875-46e6-b928-ac9478573774',
    claimedAt: new Date('2026-12-30T07:28:20.646Z'),
    user: {
      id: '3033aa30-eb21-403e-bf38-276bbbbc9b08',
      email: 'customer@example.com',
      profilePhotoUrl: null,
    },
  });

  assert.deepStrictEqual(serialized, {
    id: 'bf0ba20f-6875-46e6-b928-ac9478573774',
    claimedAt: '2026-12-30T07:28:20.646Z',
    customer: {
      id: '3033aa30-eb21-403e-bf38-276bbbbc9b08',
      email: 'customer@example.com',
      profilePhotoUrl: null,
    },
  });
  pass('Claim serializer returns Dipen popup fields');

  const grouped = groupTraderOfferClaims(
    ['offer-a', 'offer-b'],
    [
      {
        id: 'claim-1',
        offerId: 'offer-a',
        claimedAt: new Date('2026-12-30T07:28:20.646Z'),
        user: {
          id: 'cust-1',
          email: 'a@example.com',
          profilePhotoUrl: 'https://cdn.example.com/a.jpg',
        },
      },
    ]
  );

  assert.strictEqual(grouped.get('offer-a')?.length, 1);
  assert.deepStrictEqual(grouped.get('offer-b'), []);
  pass('Offers with no claims return an empty claims array');

  return n;
};
