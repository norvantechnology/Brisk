import assert from 'assert';
import { jobAddressMatchesSaved, jobServiceAddress, savedAddressLine } from '../../src/utils/job-service-address';
import { compareFeaturedTraders, liveTraderRating, publicTraderRating } from '../../src/utils/trader-rating';

export const runServiceAddressPinTests = () => {
  console.log('\n--- Running Service Address Pin Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  (() => {
    const saved = { houseNumber: '12', addressLine1: 'Main Street', addressLine2: null, city: 'Wicklow', county: 'Wicklow', eircode: 'A67 X123', latitude: 53.1, longitude: -6.1 };
    const job = { addressLine: '12 Main Street', city: 'Wicklow', postcode: 'A67 X123', latitude: 52.98, longitude: -6.07 };
    const shown = jobServiceAddress(job, saved);
    assert.strictEqual(shown.houseNumber, '12');
    assert.strictEqual(shown.latitude, 52.98);
    assert.strictEqual(shown.longitude, -6.07);
    pass('Job shows the pin it was posted with');
  })();

  (() => {
    const edited = { houseNumber: '5', addressLine1: 'Other Road', addressLine2: null, city: 'Dublin', county: 'Dublin', eircode: 'D01 X123', latitude: 53.3, longitude: -6.2 };
    const job = { addressLine: '12 Main Street', city: 'Wicklow', postcode: 'A67 X123', latitude: 52.98, longitude: -6.07 };
    assert.strictEqual(jobAddressMatchesSaved(job, edited), false);
    const shown = jobServiceAddress(job, edited);
    assert.strictEqual(savedAddressLine(shown), '12 Main Street');
    assert.strictEqual(shown.city, 'Wicklow');
    assert.strictEqual(shown.eircode, 'A67 X123');
    assert.strictEqual(shown.latitude, 52.98);
    pass('Editing a saved address does not change the job address');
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
