import { createHmac } from 'node:crypto';

const MAX_LOG_LINES = 400;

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

export function redact(text, secret) {
  let out = String(text);
  if (secret) out = out.split(secret).join('[redacted]');
  return out
    .replace(/(gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}/g, '[github-token]')
    .replace(/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '[aws-key]')
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g, '[jwt]')
    .replace(/(api[_-]?key|token|secret|password|passwd)(\s*[:=]\s*[\"']?)([^\s'"=&;]{6,})/gi, '$1$2[redacted]')
    .replace(/bearer\s+[A-Za-z0-9._-]{16,}/gi, 'bearer [redacted]');
}

const FAILURE_MARKERS = [
  { kind: 'dependency conflict', re: /ResolutionImpossible|conflict between|ERROR: Cannot install .* conflicting/i },
  { kind: 'test failure', re: /FAIL\s|AssertionError|tests? failed|✗/i },
  { kind: 'build error', re: /error:|Error [1-9]\d*[:.]/i },
  { kind: 'configuration error', re: /Configuration Error|Invalid (?:workflow|config)|did not match any files/i },
];
const IGNORE = /Cleaning up|cleanup|ACTIONS_STEP_DEBUG/i;

export function findFirstFailure(log) {
  const lines = String(log).split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (IGNORE.test(line)) continue;
    for (const marker of FAILURE_MARKERS) if (marker.re.test(line)) return { kind: marker.kind, line: line.trim().slice(0, 400), lineNumber: index + 1 };
  }
  const failed = lines.find((line) => /Process completed with exit code [1-9]/.test(line));
  return failed ? { kind: 'non-zero exit', line: failed.trim().slice(0, 400), lineNumber: lines.indexOf(failed) + 1 } : null;
}

const LOG_VERSION = /([A-Za-z0-9_.-]+)\s+(?:dependency|dependencies|from|requires?)\s+([0-9][0-9A-Za-z.*+!-]*)/g;
const CONFLICT_VERSION = /([A-Za-z0-9_.-]+)\s+([0-9][0-9A-Za-z.*+!-]*)/g;

/** Only a real version disagreement between the requirements file and the log is reported. */
export function dependencyConflict(requirements, logs) {
  const text = logs.join('\n');
  if (!/ResolutionImpossible|conflict between|ERROR: Cannot install/i.test(text)) return null;
  const pins = new Map();
  for (const line of String(requirements).split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_.-]+)\s*==\s*([0-9][0-9A-Za-z.*+!-]*)\s*$/.exec(line.split('#')[0]);
    if (match) pins.set(match[1].toLowerCase(), match[2]);
  }
  const found = new Map();
  for (const match of text.matchAll(LOG_VERSION)) found.set(match[1].toLowerCase(), match[2]);
  for (const line of text.split(/\r?\n/)) {
    if (/conflict|ResolutionImpossible|Cannot install/i.test(line)) {
      for (const match of line.matchAll(CONFLICT_VERSION)) found.set(match[1].toLowerCase(), match[2]);
    }
      }
  for (const [name, version] of pins) {
    if (!new RegExp(`\\b${name.replace(/[-.]/g, '[-.]')}\\b`).test(text)) continue;
    if (!found.has(name)) return { package: name, declared: version, found: null, uncertain: true };
    if (found.get(name) !== version) return { package: name, declared: version, found: found.get(name) };
    return { package: name, declared: version, found: version, disagreement: false };
  }
  return null;
}

export function diagnose({ log, requirements = '', runUrl = '', repeat = 'unknown' }) {
  const first = findFirstFailure(log);
  if (!first) {
    return { confidence: 'Low', rendered: `No failure line found in this log. Open the run to see where it stopped: ${runUrl || '(no run link)'}` };
  }
  const conflict = dependencyConflict(requirements, [log]);
  const repeatNote = repeat === 'unknown' ? 'unknown (not enough history)' : repeat;
  if (first.kind === 'dependency conflict' && (!conflict || conflict.disagreement === false)) {
    return {
      confidence: 'Low',
      rendered: `🔴 ROOT CAUSE: the log shows a dependency conflict, but the evidence does not show a package pair that the requirements file pins with different versions.\n\n📋 EVIDENCE: "${first.line}"\n\n🔧 SUGGESTED FIX: check the resolver output and the pinned versions. I am not naming a package or version because the evidence is incomplete.\n\n🧪 RECOMMENDED TEST: clean environment, then run the dependency install and resolver check for every supported Python version.\n\n🔁 RECURRING: ${repeatNote}`,
    };
  }
  let affected;
  let fix;
  if (first.kind === 'test failure') {
    const fromLog = [...new Set((log.match(/File "([^"]+)", line \d+/g) || []).map((line) => line.replace(/File "|, line \d+/g, '')))];
    affected = fromLog.slice(0, 5).length ? fromLog.slice(0, 5) : ['see failing test output'];
    fix = 'Read the assertion and failing test name before changing code; reproduce the step in a clean environment with the same command and runner.';
  } else if (first.kind === 'dependency conflict') {
    affected = ['requirements.txt'];
    fix = conflict.found
      ? `${conflict.package} is pinned at ${conflict.declared} but the log shows ${conflict.found}. Remove the pin and regenerate the lock, or change the dependent requirement, then verify with a clean install and dependency check.`
      : `${conflict.package} is pinned at ${conflict.declared} and appears in the resolver output; confirm the version it resolved to with a clean install and dependency check before changing anything.`;
  } else {
    affected = ['the failing CI step (inspect the log around the first error line)'];
    fix = 'Reproduce the failing step in a clean environment with the same command and runner. Read the first error line, not later cleanup messages.';
  }
  return {
    confidence: first.kind === 'dependency conflict' ? 'High' : 'Medium',
    rendered: [
      `🔴 ROOT CAUSE: ${first.kind}: ${first.line}`,
      '',
      `📊 CONFIDENCE: ${first.kind === 'dependency conflict' ? 'High' : 'Medium'}`,
      '',
      `📋 EVIDENCE: line ${first.lineNumber} — "${first.line}"`,
      '',
      `📁 AFFECTED FILES: ${affected.join('; ')}`,
      '',
      `🔧 SUGGESTED FIX: ${fix}`,
      '',
      '🧪 RECOMMENDED TEST: clean install or rerun the failing step, then confirm the first error line changes or disappears.',
      '',
      `🔁 RECURRING: ${repeatNote}`,
      '',
      'PatchPilot only reads logs. It does not change files or apply fixes.',
      runUrl ? `\nRun: ${runUrl}` : '',
    ].filter(Boolean).join('\n'),
  };
}

export function dedupeKey(repo, runId, attempt) {
  if (repo && typeof repo === 'object') {
    const run = repo.workflow_run || {};
    return [repo.repository?.full_name, run.id, run.run_attempt].join(':');
  }
  return [repo, runId, attempt].join(':');
}

export function trimLog(log) {
  const lines = String(log).split(/\r?\n/);
  return lines.length > MAX_LOG_LINES ? lines.slice(0, MAX_LOG_LINES).join('\n') : lines.join('\n');
}
