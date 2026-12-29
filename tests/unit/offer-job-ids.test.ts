import assert from 'assert';
import { createJobSchema, jobFormConfigSchema } from '../../src/modules/jobs/jobs.validation';

const categoryId = '5970bb98-a91d-45e2-9752-fa732c12072d';
const offerId = '18aaf75b-1fc8-472f-90eb-5a66664c2b56';

export const runOfferJobIdTests = () => {
  console.log('\n--- Running Offer Job ID Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  const parsed = createJobSchema.parse({
    body: {
      categoryId,
      subcategoryId: '',
      offerId,
      claimId: '',
      traderId: '',
      title: 'test plumbing job offer',
    },
  });
  assert.strictEqual(parsed.body.subcategoryId, null);
  assert.strictEqual(parsed.body.claimId, null);
  assert.strictEqual(parsed.body.traderId, null);
  assert.strictEqual(parsed.body.offerId, offerId);
  pass('Empty offer IDs are accepted as not provided');

  const query = jobFormConfigSchema.parse({
    query: { categoryId, subcategoryId: '', offerId },
  });
  assert.strictEqual(query.query.subcategoryId, undefined);
  pass('Empty form-config subcategory is ignored');

  assert.throws(() =>
    createJobSchema.parse({
      body: { categoryId, subcategoryId: 'plumbing' },
    })
  );
  pass('A real invalid subcategory ID is still rejected');

  return n;
};
