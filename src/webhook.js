import { createHmac } from 'node:crypto';

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let index = 0; index < a.length; index += 1) result |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return result === 0;
}

export function verifySignature(rawBody, signature, secret) {
  if (typeof signature !== 'string' || !signature.startsWith('sha256=')) return false;
  return safeEqual(signature, 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex'));
}

export function isValidEvent(payload) {
  const run = payload?.workflow_run;
  return (payload?.action === 'completed' || payload?.action === 'in_progress') && !!run && Number.isInteger(run.id);
}

export function isFailedRun(payload) {
  const run = payload?.workflow_run;
  return run?.conclusion === 'failure' && run?.head_branch !== 'gh-pages';
}

export function dedupeKey(repo, runId, attempt) {
  if (repo && typeof repo === 'object') {
    const run = repo.workflow_run || {};
    return [repo.repository?.full_name, run.id, run.run_attempt].join(':');
  }
  return [repo, runId, attempt].join(':');
}
