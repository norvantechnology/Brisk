import 'dotenv/config';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.join(__dirname, '../.env') });
dotenv.config();

if (!process.env.DATABASE_URL) {
  console.error('\n❌ DATABASE_URL is not defined in your .env file.');
  console.error('Run with: $env:DATABASE_URL="postgresql://..."; npx ts-node scripts/recalculate-ratings.ts\n');
  process.exit(1);
}

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Rebuilds the cached `avgRating` on traders (from RatingReview) and customers
 * (from TraderCustomerReview). Safe to re-run; pass --dry-run to only report drift.
 */
async function main() {
  const dryRun = process.argv.includes('--dry-run');

  const traderAgg = await prisma.ratingReview.groupBy({
    by: ['traderId'],
    _avg: { stars: true },
  });
  const traderAvg = new Map(traderAgg.map((r) => [r.traderId, round2(r._avg.stars ?? 0)]));
  const traders = await prisma.trader.findMany({ select: { id: true, businessName: true, avgRating: true } });

  let traderFixed = 0;
  for (const t of traders) {
    const expected = traderAvg.get(t.id) ?? 0;
    if (Number(t.avgRating) === expected) continue;
    console.log(`Trader ${t.businessName ?? t.id}: ${Number(t.avgRating)} → ${expected}`);
    traderFixed++;
    if (!dryRun) await prisma.trader.update({ where: { id: t.id }, data: { avgRating: expected } });
  }

  const customerAgg = await prisma.traderCustomerReview.groupBy({
    by: ['customerId'],
    _avg: { stars: true },
  });
  const customerAvg = new Map(customerAgg.map((r) => [r.customerId, round2(r._avg.stars ?? 0)]));
  const users = await prisma.user.findMany({
    where: { OR: [{ avgRating: { not: 0 } }, { id: { in: [...customerAvg.keys()] } }] },
    select: { id: true, avgRating: true },
  });

  let customerFixed = 0;
  for (const u of users) {
    const expected = customerAvg.get(u.id) ?? 0;
    if (Number(u.avgRating) === expected) continue;
    customerFixed++;
    if (!dryRun) await prisma.user.update({ where: { id: u.id }, data: { avgRating: expected } });
  }

  console.log(
    `\n${dryRun ? '[dry-run] ' : ''}Traders out of sync: ${traderFixed}, customers out of sync: ${customerFixed}`
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
