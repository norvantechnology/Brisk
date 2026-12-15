import assert from 'assert';
import {
  JOB_DURATION_OPTIONS,
  normalizeDurationLabel,
  resolveIncomingDurationLabel,
  resolveStoredDurationLabel,
} from '../../src/modules/jobs/jobs.form-config';

export const runDurationLabelTests = () => {
  console.log('\n--- Running Duration Label Tests ---');
  let n = 0;
  const pass = (name: string) => {
    n += 1;
    console.log(`  ✔ Test ${n}: ${name}`);
  };

  (() => {
    assert.ok(JOB_DURATION_OPTIONS.length >= 4);
    assert.ok(JOB_DURATION_OPTIONS.some((option) => option.label === '2 Hours'));
    pass('Post Job durationOptions are available');
  })();

  (() => {
    assert.strictEqual(normalizeDurationLabel('  2-3 hours  '), '2-3 hours');
    assert.strictEqual(normalizeDurationLabel(''), null);
    assert.strictEqual(normalizeDurationLabel(null), null);
    assert.strictEqual(normalizeDurationLabel('2_HOURS'), '2 Hours');
    pass('normalizeDurationLabel trims, maps empty to null, and maps option keys');
  })();

  (() => {
    assert.strictEqual(
      resolveIncomingDurationLabel({ durationLabel: '1 Hours' }),
      '1 Hours'
    );
    assert.strictEqual(
      resolveIncomingDurationLabel({ duration: 'Half Day' }),
      'Half Day'
    );
    assert.strictEqual(
      resolveIncomingDurationLabel({ estimatedDuration: '2-3 hours' }),
      '2-3 hours'
    );
    assert.strictEqual(
      resolveIncomingDurationLabel({
        durationLabel: '1 Hours',
        duration: 'Half Day',
      }),
      '1 Hours'
    );
    assert.strictEqual(
      resolveIncomingDurationLabel({
        durationLabel: '',
        duration: '2 Hours',
      }),
      '2 Hours'
    );
    assert.strictEqual(
      resolveIncomingDurationLabel({ durationKey: 'HALF_DAY' }),
      'Half Day'
    );
    assert.strictEqual(
      resolveIncomingDurationLabel({
        qaFormAnswers: { durationLabel: '3 Hours' },
      }),
      '3 Hours'
    );
    assert.strictEqual(resolveIncomingDurationLabel({}), undefined);
    pass('create/update accepts aliases, skips empty prefill, maps keys, reads QA');
  })();

  (() => {
    assert.strictEqual(
      resolveStoredDurationLabel({ durationLabel: '2 Hours' }),
      '2 Hours'
    );
    assert.strictEqual(
      resolveStoredDurationLabel({
        durationLabel: null,
        qaFormAnswers: { estimatedDuration: 'Half Day' },
      }),
      'Half Day'
    );
    assert.strictEqual(resolveStoredDurationLabel({ durationLabel: null }), null);
    pass('trader/customer display falls back to QA answers');
  })();

  return n;
};
