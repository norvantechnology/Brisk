import assert from 'assert';
import { OfferStatus } from '@prisma/client';
import { isLiveOffer, isPromoRedeemable, livePromoWhere } from '../../src/modules/offers/promo-eligibility';

const now = new Date('2026-12-14T12:00:00.000Z');
const liveOffer = {
  status: OfferStatus.ACTIVE,
  validFrom: new Date('2026-01-01T00:00:00.000Z'),
  validUntil: new Date('2027-12-31T23:59:59.000Z'),
};

const livePromo = {
  active: true,
  validFrom: liveOffer.validFrom,
  validUntil: liveOffer.validUntil,
  offer: liveOffer,
};

export const runPromoEligibilityTests = () => {
  console.log('\n--- Running Promo Eligibility Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  (() => {
    assert.strictEqual(isLiveOffer(liveOffer, now), true);
    assert.strictEqual(isPromoRedeemable(livePromo, now), true);
    pass('active offer and active promo inside dates can be used');
  })();

  (() => {
    assert.strictEqual(isPromoRedeemable({ ...livePromo, offer: null }, now), false);
    pass('promo with no linked offer cannot be used');
  })();

  (() => {
    assert.strictEqual(
      isPromoRedeemable({ ...livePromo, offer: { ...liveOffer, status: OfferStatus.DISABLED } }, now),
      false
    );
    pass('disabled offer promo cannot be used even if the code stayed active');
  })();

  (() => {
    assert.strictEqual(
      isPromoRedeemable({ ...livePromo, offer: { ...liveOffer, status: OfferStatus.EXPIRED } }, now),
      false
    );
    pass('expired offer promo cannot be used');
  })();

  (() => {
    assert.strictEqual(
      isLiveOffer({ ...liveOffer, validUntil: new Date('2026-12-01T00:00:00.000Z') }, now),
      false
    );
    assert.strictEqual(
      isPromoRedeemable(
        {
          ...livePromo,
          offer: { ...liveOffer, validUntil: new Date('2026-12-01T00:00:00.000Z') },
        },
        now
      ),
      false
    );
    pass('offer past validUntil is not live');
  })();

  (() => {
    assert.strictEqual(isPromoRedeemable({ ...livePromo, active: false }, now), false);
    pass('inactive promo cannot be used');
  })();

  (() => {
    const where = livePromoWhere(now);
    assert.strictEqual(where.active, true);
    assert.deepStrictEqual(where.offer, {
      is: {
        status: OfferStatus.ACTIVE,
        validFrom: { lte: now },
        validUntil: { gte: now },
      },
    });
    pass('checkout query requires an active linked offer inside its dates');
  })();

  return n;
};
