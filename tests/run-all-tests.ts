import { runPaymentBreakdownTests } from './unit/payment-breakdown.test';
import { runPaymentDetailsTests } from './unit/payment-details.test';
import { runQuoteMilestoneTests } from './unit/quote-milestones.test';
import { runPromoEligibilityTests } from './unit/promo-eligibility.test';
import { runMaterialDeleteLockTests } from './unit/material-delete-lock.test';
import { runDurationLabelTests } from './unit/duration-label.test';
import { runServiceAddressPinTests } from './unit/service-address-pin.test';
import { runOfferJobIdTests } from './unit/offer-job-ids.test';
import { runTraderPricedOfferTests } from './unit/trader-priced-offer.test';
import { runTraderAcceptFlowTests } from './unit/trader-accept-flow.test';
import { runOfferJobPaidTotalTests } from './unit/offer-job-paid-total.test';
import { runAdminRbacTests } from './unit/admin-rbac.test';
import { runAdminModulePermissionTests } from './unit/admin-module-permissions.test';
import { runAdminPaymentReportTests } from './unit/admin-payment-reports.test';
import { runTraderOfferClaimsTests } from './unit/trader-offer-claims.test';
import { runOfferRevenueTests } from './unit/offer-revenue.test';
import { runLoyaltyDefaultBalanceTests } from './unit/loyalty-default-balance.test';
import { runOfferLocationTests } from './unit/offer-location.test';

async function main() {
  const startTime = Date.now();
  console.log('====================================================');
  console.log('   BRISK AUTOMATED PAYMENT TEST SUITE              ');
  console.log('   Tax Compliance, Custom Pricing & Checkout Tests  ');
  console.log('====================================================');

  let passed = 0;
  let failed = 0;

  try {
    runPaymentBreakdownTests();
    passed += 20;
  } catch (err: any) {
    console.error('❌ Payment Breakdown Test Failed:', err.message);
    failed += 1;
  }

  try {
    runPaymentDetailsTests();
    passed += 5;
  } catch (err: any) {
    console.error('❌ Payment Details Test Failed:', err.message);
    failed += 1;
  }

  try {
    const milestoneCount = runQuoteMilestoneTests();
    passed += milestoneCount;
  } catch (err: any) {
    console.error('❌ Quote Milestone Test Failed:', err.message);
    failed += 1;
  }

  try {
    const promoCount = runPromoEligibilityTests();
    passed += promoCount;
  } catch (err: any) {
    console.error('❌ Promo Eligibility Test Failed:', err.message);
    failed += 1;
  }

  try {
    const materialLockCount = runMaterialDeleteLockTests();
    passed += materialLockCount;
  } catch (err: any) {
    console.error('❌ Material Delete Lock Test Failed:', err.message);
    failed += 1;
  }

  try {
    const durationCount = runDurationLabelTests();
    passed += durationCount;
  } catch (err: any) {
    console.error('❌ Duration Label Test Failed:', err.message);
    failed += 1;
  }

  try {
    const pinCount = runServiceAddressPinTests();
    passed += pinCount;
  } catch (err: any) {
    console.error('❌ Service Address Pin Test Failed:', err.message);
    failed += 1;
  }

  try {
    const offerIdCount = runOfferJobIdTests();
    passed += offerIdCount;
  } catch (err: any) {
    console.error('❌ Offer Job ID Test Failed:', err.message);
    failed += 1;
  }

  try {
    const traderPriceCount = runTraderPricedOfferTests();
    passed += traderPriceCount;
  } catch (err: any) {
    console.error('❌ Trader Priced Offer Test Failed:', err.message);
    failed += 1;
  }

  try {
    const traderAcceptCount = runTraderAcceptFlowTests();
    passed += traderAcceptCount;
  } catch (err: any) {
    console.error('❌ Trader Accept Flow Test Failed:', err.message);
    failed += 1;
  }

  try {
    const offerPaidCount = runOfferJobPaidTotalTests();
    passed += offerPaidCount;
  } catch (err: any) {
    console.error('❌ Offer Job Paid Total Test Failed:', err.message);
    failed += 1;
  }

  try {
    const adminRbacCount = runAdminRbacTests();
    passed += adminRbacCount;
  } catch (err: any) {
    console.error('❌ Admin RBAC Test Failed:', err.message);
    failed += 1;
  }

  try {
    const adminModulePermissionCount = runAdminModulePermissionTests();
    passed += adminModulePermissionCount;
  } catch (err: any) {
    console.error('❌ Admin Module Permission Test Failed:', err.message);
    failed += 1;
  }

  try {
    const paymentReportCount = await runAdminPaymentReportTests();
    passed += paymentReportCount;
  } catch (err: any) {
    console.error('❌ Admin Payment Report Test Failed:', err.message);
    failed += 1;
  }

  try {
    const traderOfferClaimsCount = runTraderOfferClaimsTests();
    passed += traderOfferClaimsCount;
  } catch (err: any) {
    console.error('❌ Trader Offer Claims Test Failed:', err.message);
    failed += 1;
  }

  try {
    const offerRevenueCount = runOfferRevenueTests();
    passed += offerRevenueCount;
  } catch (err: any) {
    console.error('❌ Offer Revenue Test Failed:', err.message);
    failed += 1;
  }

  try {
    const loyaltyDefaultCount = runLoyaltyDefaultBalanceTests();
    passed += loyaltyDefaultCount;
  } catch (err: any) {
    console.error('❌ Loyalty Default Balance Test Failed:', err.message);
    failed += 1;
  }

  try {
    const offerLocationCount = runOfferLocationTests();
    passed += offerLocationCount;
  } catch (err: any) {
    console.error('❌ Trader Offer Location Test Failed:', err.message);
    failed += 1;
  }

  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log('\n====================================================');
  console.log(`   TEST SUMMARY: ${passed} Passed, ${failed} Failed (${duration}s)`);
  if (failed === 0) {
    console.log('   STATUS: ALL PAYMENT TEST CASES PASSED SUCCESSFULLY ✔');
  } else {
    console.log('   STATUS: SOME TESTS FAILED ✖');
  }
  console.log('====================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
