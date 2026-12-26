import test from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';

const SECRET = 'test-secret';
const body = JSON.stringify({ action: 'completed', workflow_run: { id: 999999, run_attempt: 1, conclusion: 'failure', head_branch: 'main', html_url: 'x', pull_requests: [] }, repository: { full_name: 'o/r' } });
const good = 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex');

function startServer() {
  const child = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, GITHUB_WEBHOOK_SECRET: SECRET, GITHUB_TOKEN: 'x', PORT: '3911', DRY_RUN: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start')), 5000);
    child.stdout.on('data', (chunk) => { if (/listening on 3911/.test(String(chunk))) { clearTimeout(timer); resolve(); } });
    child.on('exit', (code) => reject(new Error('server exited: ' + code)));
  });
  return { child, ready };
}

test('rejects bad signatures and ignores non-run events', async () => {
  const { child, ready } = startServer();
  try {
    await ready;
    const base = 'http://127.0.0.1:3911';
    assert.equal((await fetch(base + '/health')).status, 200);
    assert.equal((await fetch(base + '/github', { method: 'POST', body })).status, 401);
    assert.equal((await fetch(base + '/github', { method: 'POST', body, headers: { 'x-hub-signature-256': good } })).status, 202);
    assert.equal((await fetch(base + '/nope')).status, 404);
  } finally {
    child.kill();
  }
});
