import assert from 'assert';
import { isPaidMaterialLocked, latestPaidMaterialsAt } from '../../src/modules/traders/jobs/material-delete-lock';

export const runMaterialDeleteLockTests = () => {
  console.log('\n--- Running Material Delete Lock Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  (() => {
    const paidAt = latestPaidMaterialsAt({
      paymentRequests: [
        {
          status: 'SENT',
          materialsTotal: 100,
          paidAt: null,
          createdAt: '2026-12-14T10:00:00.000Z',
        },
      ],
    });
    assert.strictEqual(paidAt, null);
    assert.strictEqual(isPaidMaterialLocked('2026-12-14T09:00:00.000Z', paidAt), false);
    pass('unpaid materials stay deletable');
  })();

  (() => {
    const paidAt = latestPaidMaterialsAt({
      paymentRequests: [
        {
          status: 'PAID',
          materialsTotal: 100,
          paidAt: '2026-12-14T12:00:00.000Z',
          createdAt: '2026-12-14T11:00:00.000Z',
        },
      ],
    });
    assert.ok(paidAt);
    assert.strictEqual(isPaidMaterialLocked('2026-12-14T11:30:00.000Z', paidAt), true);
    pass('material paid with the materials payment cannot be deleted');
  })();

  (() => {
    const paidAt = latestPaidMaterialsAt({
      paymentRequests: [
        {
          status: 'PAID',
          materialsTotal: 100,
          paidAt: '2026-12-14T12:00:00.000Z',
          createdAt: '2026-12-14T11:00:00.000Z',
        },
      ],
    });
    assert.strictEqual(isPaidMaterialLocked('2026-12-14T13:00:00.000Z', paidAt), false);
    pass('material added after payment can still be deleted until it is paid');
  })();

  (() => {
    const paidAt = latestPaidMaterialsAt({
      bookingInvoice: {
        status: 'PAID',
        materialsTotal: 50,
        updatedAt: '2026-12-14T08:00:00.000Z',
      },
      bookingPaidAt: '2026-12-14T08:05:00.000Z',
    });
    assert.strictEqual(isPaidMaterialLocked('2026-12-14T07:00:00.000Z', paidAt), true);
    assert.strictEqual(isPaidMaterialLocked('2026-12-14T09:00:00.000Z', paidAt), false);
    pass('booking materials payment locks only materials already on the job');
  })();

  return n;
};
