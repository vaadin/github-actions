// Run with: node --test reconcile-since-tags/fetch.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FETCH = path.join(HERE, 'fetch.sh');
const MIRROR = 'http://mirror';
const CENTRAL = 'http://central';

// Sources fetch.sh and calls `fn` (since_fetch by default) for the given path
// against stub `curl` and `sleep` commands. `statuses` maps a repository URL to
// the HTTP statuses it answers in successive requests (the last one repeats).
// `metadata` (file name -> body) fills SINCE_METADATA_DIR, and the result then
// also carries the output file's body. Returns the exit status, the URLs
// requested in order, the sleep arguments and whether the output file exists.
function sinceFetch(repoPath, statuses, attempts = 3, { fn = 'since_fetch', metadata } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'since-fetch-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(dir, 'requests');
  const sleeps = path.join(dir, 'sleeps');
  const answers = path.join(dir, 'answers');
  fs.mkdirSync(answers);
  for (const [repo, codes] of Object.entries(statuses)) {
    fs.writeFileSync(path.join(answers, new URL(repo).host), codes.join('\n') + '\n');
  }
  // The stub writes a body even for an error status, as a real server does, so a
  // leftover output file after a failure is visible to the test.
  fs.writeFileSync(
    path.join(bin, 'curl'),
    `#!/bin/bash
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; --max-time|-w) shift ;; -*) ;; *) url="$1" ;; esac
  shift
done
echo "$url" >> '${log}'
host="\${url#http://}"; host="\${host%%/*}"
f='${answers}'/"$host"
code=$(head -n 1 "$f")
[ "$(wc -l < "$f")" -gt 1 ] && sed -i 1d "$f"
echo body > "$out"
printf '%s' "$code"
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(path.join(bin, 'sleep'), `#!/bin/sh\necho "$1" >> '${sleeps}'\n`, {
    mode: 0o755,
  });
  const out = path.join(dir, 'out');
  const metadataDir = path.join(dir, 'metadata');
  fs.mkdirSync(metadataDir);
  for (const [name, body] of Object.entries(metadata ?? {})) {
    fs.writeFileSync(path.join(metadataDir, name), body);
  }
  const result = spawnSync('bash', ['-c', `. '${FETCH}'; ${fn} "$1" "$2" 1`, 'x', repoPath, out], {
    env: {
      ...process.env,
      SINCE_METADATA_DIR: metadata ? metadataDir : '',
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      SINCE_REPOSITORIES: `${MIRROR} ${CENTRAL}`,
      SINCE_FETCH_ATTEMPTS: String(attempts),
      SINCE_FETCH_DELAY: '2',
    },
    encoding: 'utf8',
  });
  const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : []);
  const outcome = { status: result.status, requests: lines(log), sleeps: lines(sleeps), exists: fs.existsSync(out) };
  if (metadata) outcome.body = outcome.exists ? fs.readFileSync(out, 'utf8') : null;
  fs.rmSync(dir, { recursive: true, force: true });
  return outcome;
}

const JAR = 'g/a/1.0/a-1.0-sources.jar';
const META = 'g/a/maven-metadata.xml';

test('reads a release file from the mirror without asking Central', () => {
  const r = sinceFetch(JAR, { [MIRROR]: [200], [CENTRAL]: [200] });
  assert.deepStrictEqual(r, { status: 0, requests: [`${MIRROR}/${JAR}`], sleeps: [], exists: true });
});

test('falls back to Central in the same round when the mirror lacks or fails a release file', () => {
  for (const code of [404, 429, 503]) {
    const r = sinceFetch(JAR, { [MIRROR]: [code], [CENTRAL]: [200] });
    assert.deepStrictEqual(
      r,
      { status: 0, requests: [`${MIRROR}/${JAR}`, `${CENTRAL}/${JAR}`], sleeps: [], exists: true },
      `mirror answering ${code}`
    );
  }
});

test('reads maven-metadata.xml from Central first and from the mirror only when Central refuses', () => {
  assert.deepStrictEqual(sinceFetch(META, { [MIRROR]: [200], [CENTRAL]: [200] }).requests, [
    `${CENTRAL}/${META}`,
  ]);
  const r = sinceFetch(META, { [MIRROR]: [200], [CENTRAL]: [429] });
  assert.deepStrictEqual(r, {
    status: 0,
    requests: [`${CENTRAL}/${META}`, `${MIRROR}/${META}`],
    sleeps: [],
    exists: true,
  });
});

test('gives up at once when every repository answers 404', () => {
  const r = sinceFetch(JAR, { [MIRROR]: [404], [CENTRAL]: [404] });
  assert.deepStrictEqual(r, {
    status: 1,
    requests: [`${MIRROR}/${JAR}`, `${CENTRAL}/${JAR}`],
    sleeps: [],
    exists: false,
  });
});

test('retries with doubling backoff while any repository fails transiently', () => {
  const r = sinceFetch(JAR, { [MIRROR]: [429], [CENTRAL]: [404] }, 3);
  assert.deepStrictEqual(r, {
    status: 1,
    requests: Array(3).fill([`${MIRROR}/${JAR}`, `${CENTRAL}/${JAR}`]).flat(),
    sleeps: ['2', '4'],
    exists: false,
  });
});

test('succeeds once a retried repository recovers', () => {
  const r = sinceFetch(JAR, { [MIRROR]: [503, 200], [CENTRAL]: [403] }, 3);
  assert.deepStrictEqual(r, {
    status: 0,
    requests: [`${MIRROR}/${JAR}`, `${CENTRAL}/${JAR}`, `${MIRROR}/${JAR}`],
    sleeps: ['2'],
    exists: true,
  });
});

test('reuses the metadata the cache key was computed from instead of downloading it', () => {
  const r = sinceFetch('g/a', { [MIRROR]: [200], [CENTRAL]: [200] }, 3, {
    fn: 'since_fetch_metadata',
    metadata: { 'a.xml': 'key copy' },
  });
  assert.deepStrictEqual(r, { status: 0, requests: [], sleeps: [], exists: true, body: 'key copy' });
});

test('downloads the metadata from Central when no copy was passed', () => {
  for (const metadata of [{}, { 'a.xml': '' }, { 'other.xml': 'key copy' }]) {
    const r = sinceFetch('g/a', { [MIRROR]: [200], [CENTRAL]: [200] }, 3, { fn: 'since_fetch_metadata', metadata });
    assert.deepStrictEqual(
      r,
      { status: 0, requests: [`${CENTRAL}/g/a/maven-metadata.xml`], sleeps: [], exists: true, body: 'body\n' },
      JSON.stringify(metadata)
    );
  }
});
