import assert from 'assert';
import {
  formatPaymentMethodLabel,
  isKlarnaMethod,
  resolveJobPaymentDetails,
} from '../../src/modules/jobs/job-payment-details';

/**
 * BRISK Job Payment Details & Method Serializer Test Suite
 */
export const runPaymentDetailsTests = () => {
  console.log('\n--- Running Payment Details & Formatting Tests ---');

  // Test 1: formatPaymentMethodLabel
  (() => {
    assert.strictEqual(formatPaymentMethodLabel('KLARNA'), 'Klarna');
    assert.strictEqual(formatPaymentMethodLabel('CARD'), 'Credit / Debit Card');
    assert.strictEqual(formatPaymentMethodLabel('APPLE_PAY'), 'Apple Pay');
    assert.strictEqual(formatPaymentMethodLabel('GOOGLE_PAY'), 'Google Pay');
    assert.strictEqual(formatPaymentMethodLabel('STRIPE_DIRECT'), 'Stripe direct');
    assert.strictEqual(formatPaymentMethodLabel(null), null);
    assert.strictEqual(formatPaymentMethodLabel(undefined), null);
    console.log('  ✔ Test 1: formatPaymentMethodLabel mapping passed');
  })();

  // Test 2: isKlarnaMethod
  (() => {
    assert.strictEqual(isKlarnaMethod('KLARNA'), true);
    assert.strictEqual(isKlarnaMethod('klarna'), true);
    assert.strictEqual(isKlarnaMethod(' Klarna '), true);
    assert.strictEqual(isKlarnaMethod('CARD'), false);
    assert.strictEqual(isKlarnaMethod('APPLE_PAY'), false);
    assert.strictEqual(isKlarnaMethod(null), false);
    assert.strictEqual(isKlarnaMethod(undefined), false);
    console.log('  ✔ Test 2: isKlarnaMethod detection passed');
  })();

  // Test 3: resolveJobPaymentDetails with null job
  (() => {
    const res = resolveJobPaymentDetails(null);
    assert.strictEqual(res.paymentStatus, 'NOT_INVOICED');
    assert.strictEqual(res.amountPaid, 0);
    assert.strictEqual(res.totalAmount, 0);
    assert.strictEqual(res.isKlarna, false);
    assert.deepStrictEqual(res.payments, []);
    console.log('  ✔ Test 3: resolveJobPaymentDetails null job fallback passed');
  })();

  // Test 4: resolveJobPaymentDetails with Upfront Booking Invoice (Klarna)
  (() => {
    const res = resolveJobPaymentDetails({
      id: 'job-123',
      booking: {
        invoice: {
          id: 'inv-1',
          totalAmount: 125.80,
          currencyCode: 'EUR',
          payments: [
            {
              id: 'pay-1',
              transactionRef: 'TXN-KLARNA-99',
              method: 'KLARNA',
              amount: 125.80,
              currencyCode: 'EUR',
              status: 'COMPLETED',
              paidAt: '2026-11-20T10:00:00.000Z',
            },
          ],
        },
      },
    });

    assert.strictEqual(res.isKlarna, true, 'isKlarna should be true');
    assert.strictEqual(res.paymentMethod, 'KLARNA');
    assert.strictEqual(res.paymentMethodLabel, 'Klarna');
    assert.strictEqual(res.paymentStatus, 'PAID');
    assert.strictEqual(res.amountPaid, 125.80);
    assert.strictEqual(res.totalAmount, 125.80);
    assert.strictEqual(res.transactionRef, 'TXN-KLARNA-99');
    assert.strictEqual(res.payments.length, 1);
    console.log('  ✔ Test 4: resolveJobPaymentDetails Upfront Klarna payment passed');
  })();

  // Test 5: resolveJobPaymentDetails with Multiple Payments (Upfront Card + Trader Payment Request)
  (() => {
    const res = resolveJobPaymentDetails({
      id: 'job-456',
      booking: {
        invoice: {
          id: 'inv-1',
          totalAmount: 50.00,
          currencyCode: 'EUR',
          payments: [
            {
              id: 'pay-1',
              transactionRef: 'TXN-CARD-1',
              method: 'CARD',
              amount: 50.00,
              currencyCode: 'EUR',
              status: 'COMPLETED',
              cardBrand: 'visa',
              cardLast4: '4242',
              paidAt: '2026-11-20T08:00:00.000Z',
            },
          ],
        },
      },
      paymentRequests: [
        {
          id: 'req-1',
          status: 'PAID',
          totalAmount: 75.80,
          currencyCode: 'EUR',
          paymentMethod: 'APPLE_PAY',
          cardBrand: 'mastercard',
          cardLast4: '5555',
          paidAt: '2026-11-20T12:00:00.000Z',
        },
      ],
    });

    assert.strictEqual(res.amountPaid, 125.80, 'Total paid should be 50 + 75.80 = 125.80');
    assert.strictEqual(res.payments.length, 2, 'Should aggregate 2 distinct payments');
    // Latest payment should be Apple Pay (at 12:00)
    assert.strictEqual(res.paymentMethod, 'APPLE_PAY');
    assert.strictEqual(res.paymentMethodLabel, 'Apple Pay');
    assert.strictEqual(res.cardBrand, 'mastercard');
    assert.strictEqual(res.cardLast4, '5555');
    console.log('  ✔ Test 5: resolveJobPaymentDetails Multiple aggregated payments passed');
  })();
};
