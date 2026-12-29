import assert from 'assert';
import { JobStatus } from '@prisma/client';
import {
  jobAwaitsTraderConfirmation,
  traderHasConfirmedJob,
} from '../../src/modules/jobs/job-trader-accept';

const traderId = 'trader-1';

export const runTraderAcceptFlowTests = () => {
  console.log('\n--- Running Trader Accept Flow Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  const marketplacePaid = {
    traderId: null,
    offerId: null,
    status: JobStatus.SCHEDULED,
    traderAcceptedAt: null,
    booking: { arrivedAt: null, finishedAt: null },
  };
  assert.strictEqual(traderHasConfirmedJob(marketplacePaid), false);
  assert.strictEqual(jobAwaitsTraderConfirmation(marketplacePaid, traderId), true);
  pass('Paid marketplace job still waits for View & Accept');

  const marketplaceAccepted = {
    traderId,
    offerId: null,
    status: JobStatus.SCHEDULED,
    traderAcceptedAt: null,
    booking: { arrivedAt: null, finishedAt: null },
  };
  assert.strictEqual(traderHasConfirmedJob(marketplaceAccepted), true);
  assert.strictEqual(jobAwaitsTraderConfirmation(marketplaceAccepted, traderId), false);
  pass('Marketplace job is confirmed after traderId is assigned');

  const offerPaid = {
    traderId,
    offerId: 'offer-1',
    status: JobStatus.SCHEDULED,
    traderAcceptedAt: null,
    booking: { arrivedAt: null, finishedAt: null },
  };
  assert.strictEqual(traderHasConfirmedJob(offerPaid), false);
  assert.strictEqual(jobAwaitsTraderConfirmation(offerPaid, traderId), true);
  pass('Paid offer job waits for View & Accept even when traderId is already set');

  const offerAccepted = {
    ...offerPaid,
    traderAcceptedAt: new Date('2026-12-29T10:40:00.000Z'),
  };
  assert.strictEqual(traderHasConfirmedJob(offerAccepted), true);
  assert.strictEqual(jobAwaitsTraderConfirmation(offerAccepted, traderId), false);
  pass('Offer job is confirmed only after View & Accept');

  const offerStarted = {
    ...offerPaid,
    status: JobStatus.IN_PROGRESS,
    booking: { arrivedAt: new Date('2026-12-29T10:45:00.000Z'), finishedAt: null },
  };
  assert.strictEqual(traderHasConfirmedJob(offerStarted), true);
  assert.strictEqual(jobAwaitsTraderConfirmation(offerStarted, traderId), false);
  pass('Started offer job stays confirmed');

  const otherTrader = {
    ...offerPaid,
    traderId: 'trader-2',
  };
  assert.strictEqual(jobAwaitsTraderConfirmation(otherTrader, traderId), false);
  pass('Another trader cannot take a preassigned offer job');

  return n;
};
