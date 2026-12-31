import assert from 'assert';
import {
  haversineKm,
  isCustomerInsideTraderRadius,
  parseQueryOrigin,
} from '../../src/modules/offers/offer-location';

const dublin = { lat: 53.3498, lng: -6.2603 };
const nearby = { lat: 53.36, lng: -6.27 };
const cork = { lat: 51.8985, lng: -8.4756 };

export const runOfferLocationTests = () => {
  console.log('\n--- Running Trader Offer Location Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  const trader = {
    serviceRadiusKm: 25,
    serviceCenterLat: dublin.lat,
    serviceCenterLng: dublin.lng,
  };

  assert.ok(haversineKm(dublin, nearby) < 5);
  pass('Nearby Dublin points are a short distance apart');

  assert.ok(haversineKm(dublin, cork) > 200);
  pass('Dublin to Cork is outside a 25km trader radius');

  assert.strictEqual(isCustomerInsideTraderRadius(nearby, trader), true);
  pass('Customer inside trader service radius can see the offer');

  assert.strictEqual(isCustomerInsideTraderRadius(cork, trader), false);
  pass('Customer outside trader service radius cannot see the offer');

  assert.strictEqual(isCustomerInsideTraderRadius(null, trader), false);
  pass('Missing customer coordinates hide trader offers');

  assert.strictEqual(
    isCustomerInsideTraderRadius(nearby, { serviceRadiusKm: 25 }),
    false
  );
  pass('Trader without a service center hides the offer');

  assert.deepStrictEqual(parseQueryOrigin({ lat: '53.3498', lng: '-6.2603' }), dublin);
  pass('Query lat/lng is parsed as customer origin');

  assert.throws(() => parseQueryOrigin({ lat: '53.3498' }));
  pass('lat without lng is rejected');

  return n;
};
