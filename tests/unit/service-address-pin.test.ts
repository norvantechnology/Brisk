import assert from 'assert';
import {
  SERVICE_PIN_MISMATCH_KM,
  buildServicePlaceQueries,
  distanceKm,
  geocodeResultMatchesPlace,
} from '../../src/modules/property/address-geocode';
import { compareFeaturedTraders, liveTraderRating, publicTraderRating } from '../../src/utils/trader-rating';

export const runServiceAddressPinTests = () => {
  console.log('\n--- Running Service Address Pin Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  (() => {
    const shankill = { latitude: 53.22668511657874, longitude: -6.126809424416317 };
    const rathnew = { latitude: 52.9872496, longitude: -6.077504 };
    const km = distanceKm(shankill, rathnew);
    assert.ok(km > SERVICE_PIN_MISMATCH_KM, `expected Rathnew vs Shankill to exceed ${SERVICE_PIN_MISMATCH_KM}km, got ${km}`);
    pass('Rathnew service address pin is far from a Shankill phone location');
  })();

  (() => {
    const queries = buildServicePlaceQueries({
      houseNumber: 'rathnew',
      addressLine1: '50 Wilton manor',
      city: 'Wicklow',
      county: 'Wicklow',
      eircode: 'A67 Ax97',
      country: 'Ireland',
    });
    assert.ok(queries[0].includes('50 Wilton manor'));
    assert.ok(queries[0].includes('rathnew'));
    assert.ok(queries[0].includes('Wicklow'));
    assert.ok(!queries[0].startsWith('rathnew,'), 'a place name in houseNumber must not hide the street');
    assert.ok(!queries.some((query) => query.startsWith('A67')), 'lookup should not use eircode alone');
    pass('Service address lookup uses the typed street and Rathnew locality');
  })();

  (() => {
    const place = {
      addressLine1: '25 Beech Rd, Old Connaught, Bray, Co. Wicklow, A98 N560, Ireland',
      city: 'Bray',
      country: 'Ireland',
    };
    assert.strictEqual(
      geocodeResultMatchesPlace(place, 'Dublin, County Dublin, Ireland'),
      false
    );
    assert.strictEqual(
      geocodeResultMatchesPlace(place, 'Beech Road, Old Connaught, Bray, County Wicklow, Ireland'),
      true
    );
    pass('A city-centre geocode is rejected when it does not match the service street');
  })();

  (() => {
    assert.strictEqual(publicTraderRating(5, 0), 0);
    assert.strictEqual(publicTraderRating(4.6, 5), 4.6);
    const unrated = liveTraderRating([]);
    const rated = liveTraderRating([5, 4, 5, 4, 5]);
    assert.strictEqual(unrated.avgRating, 0);
    assert.strictEqual(rated.avgRating, 4.6);
    const order = [
      { avgRating: 0, reviewsCount: 0, topRated: false, jobsDoneCount: 0, createdAt: new Date('2026-12-22') },
      { avgRating: 4.6, reviewsCount: 5, topRated: false, jobsDoneCount: 0, createdAt: new Date('2026-08-18') },
      { avgRating: 5, reviewsCount: 0, topRated: true, jobsDoneCount: 9, createdAt: new Date('2026-12-01') },
    ].sort(compareFeaturedTraders);
    assert.strictEqual(order[0].avgRating, 4.6);
    assert.strictEqual(order[1].reviewsCount, 0);
    pass('Featured ranking keeps rated traders ahead of zero-review traders');
  })();

  return n;
};
