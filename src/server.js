import http from 'node:http';
import { appendFileSync, readFileSync, existsSync } from 'node:fs';
import { diagnose } from './lib.js';
import { dedupeKey, isFailedRun, isValidEvent, verifySignature } from './webhook.js';

const SECRET = process.env.GITHUB_WEBHOOK_SECRET || '';
const DRY_RUN = process.env.DRY_RUN === 'true';
const PORT = Number(process.env.PORT || 3000);
const LOG_PATH = process.env.SEEN_PATH || 'seen.jsonl';
const TOKEN = process.env.GITHUB_TOKEN || '';

const seen = new Set(existsSync(LOG_PATH) ? readFileSync(LOG_PATH, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).key) : []);
const inFlight = new Set();

function api(path) {
  return fetch(`https://api.github.com${path}`, {
    headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
  });
}

function readRequirements() {
  try { return readFileSync('requirements.txt', 'utf8'); } catch { return ''; }
}

export async function handle(payload) {
  const repo = payload?.repository?.full_name;
  const run = payload?.workflow_run;
  if (!repo || !run || !isFailedRun(payload)) return { skipped: 'not a failed workflow run' };
  const key = dedupeKey(payload);
  if (seen.has(key)) return { skipped: 'already processed' };
  if (inFlight.has(key)) return { skipped: 'already in progress' };
  inFlight.add(key);
  try {
    if (!TOKEN) throw new Error('GITHUB_TOKEN is not set');
    const prNumber = run.pull_requests?.[0]?.number;
    if (!prNumber) return { skipped: 'no pull request' };
    const logs = await api(`/repos/${repo}/actions/runs/${run.id}/logs`);
    if (!logs.ok) throw new Error(`logs ${logs.status}`);
    const combined = Buffer.from(await logs.arrayBuffer()).toString('latin1');
    const jobs = await (await api(`/repos/${repo}/actions/runs/${run.id}/jobs`)).json().catch(() => ({ jobs: [] }));
    const failed = (jobs.jobs || []).find((job) => job.conclusion === 'failure') || (jobs.jobs || [])[0];
    let logText = combined;
    if (failed?.id) {
      const jobLog = await api(`/repos/${repo}/actions/runs/${run.id}/jobs/${failed.id}/logs`);
      if (jobLog.ok) logText = Buffer.from(await jobLog.arrayBuffer()).toString('latin1');
    }
    const comments = await api(`/repos/${repo}/pulls/${prNumber}/comments`).then((response) => response.ok ? response.json() : []).catch(() => []);
    if (comments.some((comment) => comment.body?.includes('PatchPilot'))) {
      seen.add(key);
      return { skipped: 'already commented' };
    }
    const result = diagnose({ log: logText, requirements: readRequirements(), runUrl: run.html_url });
    if (!DRY_RUN) {
      const posted = await fetch(`https://api.github.com/repos/${repo}/issues/${prNumber}/comments`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json' },
        body: JSON.stringify({ body: result.rendered }),
      });
      if (!posted.ok) throw new Error(`comment ${posted.status}: ${await posted.text()}`);
    }
    seen.add(key);
    appendFileSync(LOG_PATH, JSON.stringify({ key, at: new Date().toISOString() }) + '\n');
    return { ok: true, confidence: result.confidence };
  } finally {
    inFlight.delete(key);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = http.createServer(async (request, response) => {
    const send = (status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
    if (request.method === 'GET' && request.url === '/health') return send(200, { ok: true });
    if (request.method === 'POST' && request.url === '/github') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      if (!SECRET || !verifySignature(raw, request.headers['x-hub-signature-256'], SECRET)) return send(401, { error: 'invalid signature' });
      let payload;
      try { payload = JSON.parse(raw.toString('utf8')); } catch { return send(400, { error: 'invalid json' }); }
      if (!isValidEvent(payload)) return send(202, { skipped: 'event ignored' });
      handle(payload).then((result) => send(result.skipped ? 202 : 200, result)).catch((error) => send(500, { error: error.message }));
      return;
    }
    send(404, { error: 'not found' });
  });
  server.listen(PORT, () => {
    if (process.env.PATCHPORT) process.env.PATCHPORT = String(server.address().port);
    console.log(`PatchPilot listening on ${server.address().port}`);
  });
}
