// Run with: node --test code-review/check-reviewed.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REVIEW_MARKER } from './review-marker.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'check-reviewed.mjs');
const HEAD = 'a'.repeat(40);
const OLDER = 'b'.repeat(40);

function review(overrides) {
  return {
    viewerDidAuthor: true,
    state: 'COMMENTED',
    body: `✅ Nothing to flag — the changes look good.\n\n${REVIEW_MARKER}`,
    url: 'https://github.com/o/r/pull/1#pullrequestreview-1',
    commit: { oid: HEAD },
    ...overrides,
  };
}

// Runs check-reviewed.mjs against a stub `gh` that answers the reviews query
// with the given reviews, triggered by the given event, and returns the `skip`
// step output and the arguments the stub received (null when not called).
function checkReviewed(reviews, event = { name: 'pull_request', action: 'ready_for_review' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-reviewed-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const response = path.join(dir, 'response.json');
  fs.writeFileSync(
    response,
    JSON.stringify({
      data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: reviews } } } },
    })
  );
  const argsFile = path.join(dir, 'args');
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/bin/sh\nprintf '%s\\0' "$@" > '${argsFile}'\ncat '${response}'\n`,
    { mode: 0o755 }
  );
  const outputFile = path.join(dir, 'output');
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_OUTPUT: outputFile,
    EVENT_NAME: event.name,
    EVENT_ACTION: event.action,
  };
  const result = spawnSync(process.execPath, [SCRIPT, '1'], { env, encoding: 'utf8' });
  const output = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, 'utf8') : '';
  const args = fs.existsSync(argsFile)
    ? fs.readFileSync(argsFile, 'utf8').split('\0').slice(0, -1)
    : null;
  fs.rmSync(dir, { recursive: true, force: true });
  assert.strictEqual(result.status, 0, result.stderr);
  return { output, args };
}

test('skips when the token identity already reviewed the head commit', () => {
  const { output, args } = checkReviewed([review({ commit: { oid: OLDER } }), review()]);
  assert.strictEqual(output, 'skip=true\n');
  const vars = args.slice(args.indexOf('-f', 3));
  assert.deepStrictEqual(vars, ['-f', 'owner=o', '-f', 'name=r', '-F', 'number=1']);
});

test('reviews when no submitted review by the token identity covers the head commit', () => {
  for (const [label, reviews] of [
    ['no reviews', []],
    ['older commit', [review({ commit: { oid: OLDER } })]],
    ['someone else', [review({ viewerDidAuthor: false })]],
    ['pending', [review({ state: 'PENDING' })]],
    ['other review by the same identity', [review({ body: 'Formatter suggestions' })]],
    ['commit no longer exists', [review({ commit: null })]],
  ]) {
    assert.strictEqual(checkReviewed(reviews).output, 'skip=false\n', label);
  }
});

test('reviews an explicitly requested review without checking earlier reviews', () => {
  for (const event of [
    { name: 'pull_request', action: 'review_requested' },
    { name: 'issue_comment', action: 'created' },
    { name: 'workflow_dispatch', action: '' },
  ]) {
    const { output, args } = checkReviewed([review()], event);
    assert.strictEqual(output, 'skip=false\n', `${event.name} ${event.action}`);
    assert.strictEqual(args, null, `${event.name} ${event.action}`);
  }
});

test('skips on every automatic pull request trigger', () => {
  for (const name of ['pull_request', 'pull_request_target']) {
    for (const action of ['opened', 'reopened', 'ready_for_review', 'synchronize']) {
      assert.strictEqual(checkReviewed([review()], { name, action }).output, 'skip=true\n', `${name} ${action}`);
    }
  }
});

// Renders the summary body post-review.mjs would post for the given findings.
function postedBody(findings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'post-review-'));
  const findingsFile = path.join(dir, 'findings.json');
  fs.writeFileSync(findingsFile, JSON.stringify({ findings }));
  const result = spawnSync(process.execPath, [path.join(HERE, 'post-review.mjs'), '1'], {
    env: { ...process.env, DRY_RUN: '1', FINDINGS_FILE: findingsFile, GITHUB_REPOSITORY: 'o/r' },
    encoding: 'utf8',
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.strictEqual(result.status, 0, result.stderr);
  return result.stdout.split('--- summary body ---\n')[1];
}

test('recognizes the reviews post-review.mjs posts', () => {
  const finding = {
    file: 'src/a.js',
    line: 3,
    summary: 'Off by one',
    explanation: 'The loop skips the last item.',
    category: 'correctness',
    judgement: 'Real bug.',
    value: 'high',
  };
  for (const findings of [[], [finding]]) {
    const body = postedBody(findings);
    assert.strictEqual(checkReviewed([review({ body })]).output, 'skip=true\n', `${findings.length} findings`);
  }
});
