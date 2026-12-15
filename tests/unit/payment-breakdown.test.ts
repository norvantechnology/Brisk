import assert from 'assert';
import { buildCustomerPaymentSummaryList, computeInvoiceBreakdown } from '../../src/modules/jobs/jobs.service';
import {
  buildExtraMaterialsCharge,
  isSiteVisitFeeSettled,
  resolveDisplayedTraderVatPercent,
} from '../../src/modules/jobs/job-payment-state';

/**
 * BRISK Payment Calculation Test Suite
 * Validates Irish Tax (Revenue.ie), Custom Category/Subcategory Pricing,
 * UK Standard Tax, Discounts, and Checkout Breakdown Consistency.
 */
export const runPaymentBreakdownTests = () => {
  console.log('\n--- Running Payment Breakdown Tests (computeInvoiceBreakdown) ---');

  // Test 1: Standard Service Job (Labour Only, Default 10% Fee, Irish VAT)
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 100,
      traderOfferDiscount: 0,
      materialsTotal: 0,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
    });

    assert.strictEqual(res.serviceCharge, 100, 'Service charge should be 100');
    assert.strictEqual(res.traderNet, 100, 'Trader net should be 100');
    assert.strictEqual(res.twoThirdsRuleTriggered, false, 'Two thirds rule should not trigger');
    assert.strictEqual(res.traderVatRate, 0.135, 'Trader VAT rate should be 13.5%');
    assert.strictEqual(res.traderVatAmount, 13.5, 'Trader VAT should be 13.50 EUR');
    assert.strictEqual(res.platformFee, 10, 'Platform fee (10%) should be 10.00 EUR');
    assert.strictEqual(res.platformFeeVat, 2.3, 'Platform fee VAT (23%) should be 2.30 EUR');
    assert.strictEqual(res.tax, 15.8, 'Total tax should be 15.80 EUR (13.50 + 2.30)');
    assert.strictEqual(res.totalAmount, 125.8, 'Total customer amount should be 125.80 EUR');
    console.log('  ✔ Test 1: Standard Service Job (10% Fee, 13.5% Trader VAT, 23% Platform VAT) passed');
  })();

  // Test 2: Custom Subcategory Pricing (Percentage Override: 5% Window Cleaning)
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 100,
      traderOfferDiscount: 0,
      materialsTotal: 0,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
      pricingRule: {
        type: 'PERCENTAGE',
        percentage: 5,
      },
    });

    assert.strictEqual(res.platformFee, 5, 'Platform fee should be 5% of 100 = 5.00 EUR');
    assert.strictEqual(res.platformFeeVat, 1.15, 'Platform VAT should be 23% of 5 = 1.15 EUR');
    assert.strictEqual(res.totalAmount, 119.65, 'Total should be 100 + 13.50 + 5.00 + 1.15 = 119.65 EUR');
    console.log('  ✔ Test 2: Custom Percentage Pricing (5% Subcategory Override) passed');
  })();

  // Test 3: Custom Category Pricing (Fixed Amount: Skip Hire / Waste Removal Flat €10 Fee)
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 250,
      traderOfferDiscount: 0,
      materialsTotal: 50,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
      pricingRule: {
        type: 'FIXED',
        fixedEur: 10,
        fixedGbp: 10,
      },
    });

    assert.strictEqual(res.traderNet, 300, 'Trader net should be 250 + 50 = 300 EUR');
    assert.strictEqual(res.platformFee, 10, 'Platform fee should be fixed 10.00 EUR');
    assert.strictEqual(res.platformFeeVat, 2.3, 'Platform VAT should be 2.30 EUR');
    assert.strictEqual(res.twoThirdsRuleTriggered, false, '50/300 is 16.7% <= 66.7%');
    assert.strictEqual(res.traderVatAmount, 40.5, 'Trader VAT (13.5% on 300) should be 40.50 EUR');
    assert.strictEqual(res.totalAmount, 352.8, 'Total customer amount should be 300 + 40.50 + 10 + 2.30 = 352.80 EUR');
    console.log('  ✔ Test 3: Custom Fixed Pricing (Flat €10 Fee regardless of job value) passed');
  })();

  // Test 4: Irish Revenue Two-Thirds Rule Triggered (Materials > 67% -> 23% Standard VAT)
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 100,
      traderOfferDiscount: 0,
      materialsTotal: 300, // 300 / 400 = 75% > 66.67%
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
    });

    assert.strictEqual(res.traderNet, 400, 'Trader net should be 400 EUR');
    assert.strictEqual(res.twoThirdsRuleTriggered, true, 'Two thirds rule MUST trigger');
    assert.strictEqual(res.traderVatRate, 0.23, 'Trader VAT rate should bump up to 23%');
    assert.strictEqual(res.traderVatAmount, 92, 'Trader VAT should be 23% of 400 = 92.00 EUR');
    assert.strictEqual(res.platformFee, 40, 'Platform fee (10% of 400) should be 40.00 EUR');
    assert.strictEqual(res.platformFeeVat, 9.2, 'Platform VAT (23% of 40) should be 9.20 EUR');
    assert.strictEqual(res.totalAmount, 541.2, 'Total amount should be 400 + 92 + 40 + 9.20 = 541.20 EUR');
    console.log('  ✔ Test 4: Revenue.ie Two-Thirds Rule (Materials > 67% -> 23% VAT) passed');
  })();

  // Test 5: Non-VAT Registered Trader (Zero Trader VAT)
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 150,
      traderOfferDiscount: 0,
      materialsTotal: 0,
      isTraderVatRegistered: false,
      currencyCode: 'EUR',
    });

    assert.strictEqual(res.traderVatRate, 0, 'Trader VAT rate should be 0');
    assert.strictEqual(res.traderVatAmount, 0, 'Trader VAT amount should be 0');
    assert.strictEqual(res.platformFee, 15, 'Platform fee should be 15.00 EUR');
    assert.strictEqual(res.platformFeeVat, 3.45, 'Platform VAT (23% of 15) should be 3.45 EUR');
    assert.strictEqual(res.totalAmount, 168.45, 'Total should be 150 + 0 + 15 + 3.45 = 168.45 EUR');
    console.log('  ✔ Test 5: Non-VAT Registered Trader (0% Trader VAT + 23% Platform VAT) passed');
  })();

  // Test 6: Trader Offer Discount Applied to Labour Only
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 100,
      traderOfferDiscount: 20, // 20 EUR off labour
      materialsTotal: 50,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
    });

    // Discounted labour = 100 - 20 = 80; Trader net = 80 + 50 = 130
    assert.strictEqual(res.traderOfferDiscount, 20, 'Trader discount should be 20 EUR');
    assert.strictEqual(res.traderNet, 130, 'Trader net should be 80 + 50 = 130 EUR');
    assert.strictEqual(res.platformFee, 13, 'Platform fee (10% of 130) should be 13.00 EUR');
    assert.strictEqual(res.platformFeeVat, 2.99, 'Platform VAT (23% of 13) should be 2.99 EUR');
    assert.strictEqual(res.traderVatAmount, 17.55, 'Trader VAT (13.5% of 130) should be 17.55 EUR');
    assert.strictEqual(res.totalAmount, 163.54, 'Total should be 130 + 17.55 + 13 + 2.99 = 163.54 EUR');
    console.log('  ✔ Test 6: Trader Discount on Base Labour Only passed');
  })();

  // Test 7: Promo Code Deduction at Customer Checkout
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 100,
      traderOfferDiscount: 0,
      promoDiscount: 15, // 15 EUR promo code discount
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
    });

    // Base total = 100 + 13.50 + 10 + 2.30 = 125.80; Minus 15.00 promo = 110.80
    assert.strictEqual(res.promoDiscount, 15, 'Promo discount should be recorded as 15 EUR');
    assert.strictEqual(res.totalAmount, 110.8, 'Customer total should be 125.80 - 15 = 110.80 EUR');
    console.log('  ✔ Test 7: Customer Checkout Promo Code Deduction passed');
  })();

  // Test 8: Site Visit Fee Purpose (No platform fee markup)
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 20,
      traderOfferDiscount: 0,
      siteVisitFee: 20,
      purpose: 'SITE_VISIT_FEE',
      currencyCode: 'EUR',
    });

    assert.strictEqual(res.purpose, 'SITE_VISIT_FEE', 'Purpose should be SITE_VISIT_FEE');
    assert.strictEqual(res.platformFee, 0, 'Platform fee markup MUST be 0 for site visits');
    assert.strictEqual(res.platformFeeVat, 0, 'Platform fee VAT MUST be 0 for site visits');
    assert.strictEqual(res.serviceCharge, 0, 'Service charge row must be 0');
    assert.strictEqual(res.siteVisitFee, 20, 'Site visit fee should be 20 EUR');
    console.log('  ✔ Test 8: Site Visit Fee Invoice (Zero platform fee markup) passed');
  })();

  // Test 9: UK / GBP Currency Job (20% UK VAT)
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 100,
      traderOfferDiscount: 0,
      materialsTotal: 0,
      isTraderVatRegistered: true,
      currencyCode: 'GBP',
    });

    assert.strictEqual(res.currencyCode, 'GBP', 'Currency should be GBP');
    assert.strictEqual(res.traderVatRate, 0.2, 'UK Trader VAT rate should be 20%');
    assert.strictEqual(res.traderVatAmount, 20, 'UK Trader VAT should be 20.00 GBP');
    assert.strictEqual(res.platformFee, 10, 'Platform fee (10%) should be 10.00 GBP');
    assert.strictEqual(res.platformFeeVat, 2, 'UK Platform VAT (20%) should be 2.00 GBP');
    assert.strictEqual(res.totalAmount, 132, 'Total should be 100 + 20 + 10 + 2 = 132.00 GBP');
    console.log('  ✔ Test 9: UK / GBP Currency (20% UK VAT Rate) passed');
  })();

  // Test 10: Fixed Platform Fee in GBP (£8.50)
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 200,
      traderOfferDiscount: 0,
      materialsTotal: 0,
      isTraderVatRegistered: true,
      currencyCode: 'GBP',
      pricingRule: {
        type: 'FIXED',
        fixedEur: 10,
        fixedGbp: 8.5,
      },
    });

    assert.strictEqual(res.platformFee, 8.5, 'Fixed GBP platform fee should be 8.50 GBP');
    assert.strictEqual(res.platformFeeVat, 1.7, 'Platform VAT (20% of 8.5) should be 1.70 GBP');
    assert.strictEqual(res.totalAmount, 250.2, 'Total should be 200 + 40 + 8.50 + 1.70 = 250.20 GBP');
    console.log('  ✔ Test 10: Fixed GBP Fee (£8.50 + 20% VAT) passed');
  })();

  // Test 11: Boundary & Clamping Edge Cases
  (() => {
    // Discount exceeds service charge
    const res = computeInvoiceBreakdown({
      serviceCharge: 50,
      traderOfferDiscount: 100, // Should be clamped to 50
      materialsTotal: 0,
      isTraderVatRegistered: false,
      currencyCode: 'EUR',
    });

    assert.strictEqual(res.traderOfferDiscount, 50, 'Discount must be clamped to serviceCharge');
    assert.strictEqual(res.traderNet, 0, 'Trader net must not go below 0');
    assert.strictEqual(res.totalAmount, 0, 'Total amount must not be negative');
    console.log('  ✔ Test 11: Boundary & Clamping Edge Cases passed');
  })();

  // Test 12: Solar Installation Job (0% Job VAT, 23% Platform Fee VAT, 13.5% Site Visit VAT)
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 1000,
      traderOfferDiscount: 0,
      materialsTotal: 4000, // Even with >67% materials, 0% Solar VAT overrides 2/3 rule
      siteVisitFee: 100,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
      pricingRule: {
        type: 'PERCENTAGE',
        percentage: 10,
        customVatRate: 0,
      },
    });

    assert.strictEqual(res.twoThirdsRuleTriggered, false, '0% Solar VAT should not trigger 2/3 rule');
    assert.strictEqual(res.traderVatRate, 0, 'Solar job VAT rate should be 0%');
    // Job supply (1000 + 4000) @ 0% = 0; Site visit (100) @ 13.5% = 13.50
    assert.strictEqual(res.traderVatAmount, 13.5, 'Only site visit fee carries 13.5% VAT');
    // Platform fee = 10% of 5100 = 510; Platform VAT = 23% of 510 = 117.30
    assert.strictEqual(res.platformFee, 510, 'Platform fee (10% of 5100) should be 510.00 EUR');
    assert.strictEqual(res.platformFeeVat, 117.3, 'Platform VAT (23% of 510) should be 117.30 EUR');
    assert.strictEqual(res.tax, 130.8, 'Total tax should be 13.50 + 117.30 = 130.80 EUR');
    assert.strictEqual(res.totalAmount, 5740.8, 'Total should be 5100 + 13.50 + 510 + 117.30 = 5740.80 EUR');
    console.log('  ✔ Test 12: Solar Installation (0% Job VAT + 13.5% Site Visit + 23% Platform VAT) passed');
  })();

  // Test 13: Standalone Site Visit on Solar Installation (Normal 13.5% VAT Obligation)
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 50,
      traderOfferDiscount: 0,
      siteVisitFee: 50,
      purpose: 'SITE_VISIT_FEE',
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
      pricingRule: {
        type: 'PERCENTAGE',
        percentage: 10,
        customVatRate: 0,
      },
    });

    assert.strictEqual(res.traderVatRate, 0.135, 'Standalone site visit must still use 13.5% VAT');
    assert.strictEqual(res.traderVatAmount, 6.75, 'Site visit VAT (13.5% of 50) should be 6.75 EUR');
    assert.strictEqual(res.platformFee, 0, 'Platform fee is 0 for standalone site visit');
    assert.strictEqual(res.totalAmount, 56.75, 'Total should be 50 + 6.75 = 56.75 EUR');
    console.log('  ✔ Test 13: Standalone Solar Site Visit (Normal 13.5% VAT) passed');
  })();

  // Test 14: Regression - Window Cleaning (€123 @ 5%) pre-accept & post-accept consistency
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 123,
      traderOfferDiscount: 0,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
      pricingRule: {
        type: 'PERCENTAGE',
        percentage: 5,
      },
    });

    assert.strictEqual(res.serviceCharge, 123, 'Service charge should be 123.00 EUR');
    assert.strictEqual(res.platformFee, 6.15, 'Platform fee (5% of 123) must stay 6.15 EUR');
    assert.strictEqual(res.tax, 18.02, 'Total VAT (16.61 + 1.41) must be 18.02 EUR');
    assert.strictEqual(res.totalAmount, 147.17, 'Total paid must stay 147.17 EUR (not revert to 154.74)');
    console.log('  ✔ Test 14: Regression Window Cleaning (€123 @ 5% = €6.15 fee, €147.17 total) passed');
  })();

  // Test 15: Regression - Man with a Van (€200 @ Fixed €5) pre-accept & post-accept consistency
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 200,
      traderOfferDiscount: 0,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
      pricingRule: {
        type: 'FIXED',
        fixedEur: 5,
        fixedGbp: 5,
      },
    });

    assert.strictEqual(res.serviceCharge, 200, 'Service charge should be 200.00 EUR');
    assert.strictEqual(res.platformFee, 5, 'Platform fee must stay fixed at 5.00 EUR');
    assert.strictEqual(res.tax, 28.15, 'Total VAT (27.00 + 1.15) must be 28.15 EUR');
    assert.strictEqual(res.totalAmount, 233.15, 'Total paid must stay 233.15 EUR (not revert to 251.60)');
    console.log('  ✔ Test 15: Regression Man with a Van (€200 @ Fixed €5 = €233.15 total) passed');
  })();

  // Test 16: Skip Hire (€10 / £10 Fixed) in both EUR & GBP
  (() => {
    const eurRes = computeInvoiceBreakdown({
      serviceCharge: 250,
      traderOfferDiscount: 0,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
      pricingRule: { type: 'FIXED', fixedEur: 10, fixedGbp: 10 },
    });
    assert.strictEqual(eurRes.platformFee, 10, 'Skip Hire EUR fee must be 10.00 EUR');
    assert.strictEqual(eurRes.platformFeeVat, 2.3, 'Skip Hire EUR platform VAT must be 2.30 EUR');

    const gbpRes = computeInvoiceBreakdown({
      serviceCharge: 250,
      traderOfferDiscount: 0,
      isTraderVatRegistered: true,
      currencyCode: 'GBP',
      pricingRule: { type: 'FIXED', fixedEur: 10, fixedGbp: 10 },
    });
    assert.strictEqual(gbpRes.platformFee, 10, 'Skip Hire GBP fee must be 10.00 GBP');
    assert.strictEqual(gbpRes.platformFeeVat, 2, 'Skip Hire GBP platform VAT (20%) must be 2.00 GBP');
    console.log('  ✔ Test 16: Skip Hire Fixed €10 / £10 in EUR & GBP passed');
  })();

  // Test 17: Custom Subcategory Pricing + Trader Offer Discount + Promo Code Combined
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 200,
      traderOfferDiscount: 20, // Labour after discount = 180
      promoDiscount: 10,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
      pricingRule: { type: 'PERCENTAGE', percentage: 5 },
    });

    assert.strictEqual(res.traderNet, 180, 'Trader net after discount should be 180 EUR');
    assert.strictEqual(res.platformFee, 9, 'Platform fee (5% of 180) should be 9.00 EUR');
    assert.strictEqual(res.platformFeeVat, 2.07, 'Platform VAT (23% of 9) should be 2.07 EUR');
    assert.strictEqual(res.traderVatAmount, 24.3, 'Trader VAT (13.5% of 180) should be 24.30 EUR');
    assert.strictEqual(res.totalAmount, 205.37, 'Total = 180 + 24.30 + 9 + 2.07 - 10 = 205.37 EUR');
    console.log('  ✔ Test 17: Custom 5% + Trader Discount + Promo Code combined passed');
  })();

  // Test 18: Painting category 12% must not fall back to the global 10% fee
  (() => {
    const res = computeInvoiceBreakdown({
      serviceCharge: 100,
      traderOfferDiscount: 0,
      materialsTotal: 100,
      isTraderVatRegistered: true,
      currencyCode: 'EUR',
      pricingRule: { type: 'PERCENTAGE', percentage: 12 },
    });

    assert.strictEqual(res.platformFeePercentage, 12, 'Painting platform fee label must be 12%');
    assert.strictEqual(res.platformFee, 12, 'Painting platform fee must be 12% of €100');
    assert.strictEqual(res.platformFeeVat, 2.76, 'VAT on 12% platform fee must be €2.76');
    assert.strictEqual(res.traderVatAmount, 27, 'Trader VAT 13.5% of €200 must be €27');
    assert.strictEqual(res.totalAmount, 241.76, 'Painting total must be €241.76, not the 10% total €239.30');
    console.log('  ✔ Test 18: Painting 12% platform fee matches Job Details total €241.76');
  })();

  // Test 19: Materials VAT rate must stay 13.5%, not round to 14%
  (() => {
    const charge = buildExtraMaterialsCharge({
      unpaidMaterialsNet: 100,
      traderVatRate: 0.135,
    });
    assert.strictEqual(charge.traderVat, 13.5, 'Materials VAT on €100 must stay €13.50');
    assert.strictEqual(charge.totalAmount, 113.5, 'Materials total must stay €113.50');
    assert.strictEqual(charge.vatRate, 0.135, 'Materials VAT rate must stay 0.135, not round to 0.14');
    console.log('  ✔ Test 19: Materials charge keeps 13.5% VAT rate and €13.50 VAT');
  })();

  // Test 20: Old materials invoices stored as 0.14 must still label 13.5%
  (() => {
    const percent = resolveDisplayedTraderVatPercent({
      storedRate: 0.14,
      vatAmount: 13.5,
      taxableBase: 100,
      standardPercent: 13.5,
    });
    assert.strictEqual(percent, 13.5, 'Rounded stored rate 0.14 must display as 13.5%');

    const rows = buildCustomerPaymentSummaryList({
      serviceFee: 0,
      materialsTotal: 100,
      platformFee: 0,
      traderVatAmount: 13.5,
      traderVatPercent: percent,
      platformFeeVat: 0,
      totalVat: 13.5,
      formatCur: (amt: number) => `€ ${Math.abs(amt).toFixed(2)}`,
    });
    assert.ok(rows.some((row) => row.label === 'Trader VAT (13.5%)' && row.amount === '€ 13.50'));
    assert.ok(!rows.some((row) => row.label.includes('14%')));
    console.log('  ✔ Test 20: Materials Payment Details and Checkout label stays Trader VAT (13.5%)');
  })();

  // Test 21: Site visit settled via PAID request or visit-only paid invoice
  (() => {
    assert.strictEqual(
      isSiteVisitFeeSettled({
        siteVisitRequested: true,
        siteVisitFee: 51,
        paymentRequests: [{ type: 'SITE_VISIT_FEE', status: 'PAID' }],
        bookingInvoice: null,
      }),
      true
    );
    assert.strictEqual(
      isSiteVisitFeeSettled({
        siteVisitRequested: true,
        siteVisitFee: 51,
        paymentRequests: [],
        bookingInvoice: {
          status: 'PAID',
          platformFee: 0,
          siteVisitFee: 0,
          serviceCharge: 51,
        },
      }),
      true
    );
    assert.strictEqual(
      isSiteVisitFeeSettled({
        siteVisitRequested: true,
        siteVisitFee: 51,
        paymentRequests: [],
        bookingInvoice: {
          status: 'PAID',
          platformFee: 50,
          siteVisitFee: 0,
          serviceCharge: 1000,
        },
      }),
      false
    );
    console.log('  ✔ Test 21: isSiteVisitFeeSettled covers request + visit-only invoice');
  })();
};
