import test from 'node:test';
import assert from 'node:assert';
import { dependencyConflict, diagnose, findFirstFailure, redact, trimLog, verifySignature } from '../src/lib.js';
import { dedupeKey, isFailedRun, isValidEvent, verifySignature as verifyWebhook } from '../src/webhook.js';
import { createHmac } from 'node:crypto';

const CONFLICT_LOG = [
  'ERROR: Cannot install pydantic-settings==2.6.1 because these package versions have conflicting dependencies',
  'The conflict is caused by pydantic-settings 2.6.1 dependency pydantic 2.0',
].join('\n');

test('signature verification rejects wrong keys and malformed headers', () => {
  const body = '{"action":"completed"}';
  const good = 'sha256=' + createHmac('sha256', 's3cret').update(body).digest('hex');
  assert.equal(verifySignature(body, good, 's3cret'), true);
  assert.equal(verifySignature(body, good, 'wrong'), false);
  assert.equal(verifySignature(body, 'sha256=zz', 's3cret'), false);
  assert.equal(verifySignature(body, 'sha1=abc', 's3cret'), false);
  assert.equal(verifyWebhook(body, good, 's3cret'), true);
});

test('redaction never leaves a known secret and masks common tokens', () => {
  const out = redact('password=hunter2xyz api_key=abc123def ghp_abcdefghijklmnop12345 token=zzzyyyxxx123456', 'hunter2xyz');
  assert.ok(!/abc123def|zzzyyyxxx/.test(out), out);
  assert.equal((out.match(/\[redacted\]/g) || []).length, 3, out);
  assert.equal((out.match(/\[github-token\]/g) || []).length, 1, out);
  assert.ok(!out.includes('password=[redacted]=[redacted]'));
});

test('first real failure skips cleanup noise', () => {
  assert.equal(findFirstFailure('Cleaning up workspace\nPOST cleanup complete\nProcess completed with exit code 1\n').kind, 'non-zero exit');
  assert.equal(findFirstFailure('PASSED\ncleanup done\nAssertionError: boom\n').lineNumber, 3);
  assert.equal(findFirstFailure('no problems here'), null);
});

test('dependency conflict needs a real version disagreement', () => {
  const requirements = 'fastapi==0.115.0\npydantic==1.10.15\npydantic-settings==2.6.1\n';
  assert.deepEqual(dependencyConflict(requirements, [CONFLICT_LOG]), { package: 'pydantic', declared: '1.10.15', found: '2.0' });
  assert.equal(dependencyConflict('fastapi\npydantic\n', [CONFLICT_LOG]), null);
  assert.equal(dependencyConflict(requirements, ['nothing here']), null);
});

test('no invented versions when the log does not name a version', () => {
  const log = 'ERROR: Cannot install pydantic-settings==2.6.1 because these package versions have conflicting dependencies\n';
  const result = diagnose({ log, requirements: 'pydantic==1.10.15\npydantic-settings==2.6.1\n' });
  assert.ok(/confirm the version it resolved to/.test(result.rendered));
});

test('an unrelated first failure wins over later ones', () => {
  const log = 'FAIL tests/test_one.py::test_x\n1 failed\nERROR: Cannot install pydantic==2.0 because conflicting\n';
  assert.equal(findFirstFailure(log).kind, 'test failure');
});

test('dedupe keys and event rules', () => {
  assert.equal(dedupeKey({ repository: { full_name: 'o/r' }, workflow_run: { id: 1, run_attempt: 2 } }), 'o/r:1:2');
  assert.equal(dedupeKey('o/r', 1, 2), 'o/r:1:2');
  assert.equal(isFailedRun({ workflow_run: { conclusion: 'failure', id: 1 } }), true);
  assert.equal(isFailedRun({ workflow_run: { conclusion: 'success', id: 1 } }), false);
  assert.equal(isValidEvent({ action: 'completed', workflow_run: { id: 1 } }), true);
  assert.equal(isValidEvent({ action: 'completed' }), false);
});

test('trimLog caps length', () => {
  assert.equal(trimLog(Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n')).split('\n').length, 400);
});
