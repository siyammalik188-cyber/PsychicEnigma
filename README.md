# PatchPilot

Evidence-first GitHub Actions failure analysis. PatchPilot receives failed `workflow_run` webhooks, identifies the first meaningful failure, redacts secrets, and posts a concise diagnosis to related pull requests. It never changes source code.

## Run locally

Requires Node.js 20+.

```bash
npm run build   # syntax check
npm test        # 9 tests: signatures, redaction, failure detection, conflict evidence, dedupe
npm start
```

Set `GITHUB_WEBHOOK_SECRET`, `GITHUB_TOKEN`, and `DRY_RUN=true` to test without posting comments. Endpoints: `POST /github` (webhook) and `GET /health`.

## What is implemented

- Verify `X-Hub-Signature-256` with a constant-time comparison; reject missing or wrong secrets.
- Ignore non-run events and non-failed conclusions; skip `gh-pages` pushes.
- Deduplicate on repository, run ID and attempt, in memory and in a JSONL log.
- Fetch run logs and the first failed job's logs.
- Skip cleanup noise and return the first real failure, not the last exit code.
- Report a dependency conflict only when the log shows a package pinned in `requirements.txt` with a different resolved version. Otherwise it says what evidence is missing instead of inventing versions.
- Redact known tokens, bearer credentials, common key formats and configured secrets.
- Post one comment per pull request, skip if PatchPilot already commented, and never modify files.

## Not yet implemented

- Persistent state beyond the JSONL file (use a database for production).
- A queue for load; processing is synchronous in the webhook handler.
- Marketplace entitlement metering and retention controls.
- Parsing non-pip dependency managers (package.json, poetry.lock).

## Tests

    node --test test

The tests use no network and no secrets.
