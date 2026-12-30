import assert from 'assert';
import fs from 'fs';
import path from 'path';

export const runLoyaltyDefaultBalanceTests = () => {
  console.log('\n--- Running Loyalty Default Balance Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  const source = fs.readFileSync(
    path.join(__dirname, '../../src/modules/loyalty/loyalty.service.ts'),
    'utf8'
  );

  assert.ok(source.includes('pointsBalance: 0'));
  assert.ok(!source.includes('pointsBalance: 500'));
  assert.ok(!source.includes('auto-grant 500'));
  pass('New loyalty accounts start at 0 and do not auto-grant 500');

  return n;
};
