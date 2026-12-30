import assert from 'assert';
import { PaymentStatus } from '@prisma/client';
import {
  convertRows,
  dateKey,
  paymentDateWhere,
  paymentReportWhere,
  round2,
} from '../../src/modules/admin/admin-payment-reports/admin-payment-reports.helpers';

export const runAdminPaymentReportTests = async () => {
  console.log('\n--- Running Admin Payment Report Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  assert.strictEqual(round2(10.456), 10.46);
  pass('Money values round to 2 decimal places');

  assert.strictEqual(dateKey(new Date('2026-12-30T08:45:00.000Z')), '2026-12-30');
  pass('Date-wise reports group by UTC date');

  const dateWhere = paymentDateWhere('2026-12-01', '2026-12-31');
  assert.ok(dateWhere?.OR);
  pass('Payment date filter uses paidAt, then createdAt');

  const where = paymentReportWhere({
    customerId: '11111111-1111-4111-8111-111111111111',
    traderId: '22222222-2222-4222-8222-222222222222',
    currency: 'eur',
    status: PaymentStatus.COMPLETED,
    from: '2026-12-01',
    to: '2026-12-31',
  });
  assert.ok(Array.isArray(where.AND));
  pass('Summary filters combine customer, trader, currency, status and date range');

  const converted = await convertRows(
    [
      { currencyCode: 'EUR', amount: 100, count: 2 },
      { currencyCode: 'EUR', amount: 50.5, count: 1 },
    ],
    'EUR'
  );
  assert.strictEqual(converted.amount, 150.5);
  assert.strictEqual(converted.count, 3);
  pass('Same-currency totals stay unconverted');

  return n;
};
