// Run with: node --test reconcile-since-tags/SinceTool.test.mjs (needs jbang)
import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, 'SinceTool.java');

// Runs `SinceTool apply` for version 1.2 on p/<name>.java holding `source`,
// against an index that lists the keys in `released` as present in 1.0.0 and
// everything else as new. Returns the rewritten source and the report.
function apply(name, source, released) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'since-tool-'));
  const src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'p'), { recursive: true });
  const file = path.join(src, 'p', `${name}.java`);
  fs.writeFileSync(file, source);
  const idx = path.join(dir, 'idx');
  fs.mkdirSync(idx);
  fs.writeFileSync(path.join(idx, 'i.tsv'), released.map((k) => `${k}\t1.0.0\n`).join(''));
  const report = path.join(dir, 'report.txt');
  const r = spawnSync('jbang', ['--quiet', TOOL, 'apply', src, idx, '1.2', 'write', report], {
    encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return { out: fs.readFileSync(file, 'utf8'), report: fs.readFileSync(report, 'utf8') };
}

test('tags a Javadoc that comments, annotations or a blank line separate from its member', () => {
  const { out } = apply(
    'A',
    `package p;

/**
 * A.
 */
public interface A {
    /**
     * Attached.
     */
    void attached();

    /**
     * Line comment.
     */
    // why
    @SuppressWarnings("x")
    void lineComment();

    /**
     * Block comment.
     */
    /* why */
    void blockComment();

    /**
     * Blank line.
     */

    void blankLine();

    /**
     * Annotation, then a comment.
     */
    @Deprecated
    // why
    void annotationThenComment();
}
`,
    ['T:p.A'],
  );
  for (const doc of ['Attached.', 'Line comment.', 'Block comment.', 'Blank line.', 'Annotation, then a comment.']) {
    assert.ok(out.includes(`     * ${doc}\n     * @since 1.2\n     */`), `${doc}\n${out}`);
  }
  assert.strictEqual(out.match(/@since 1.2/g).length, 5, out);
});

test('corrects an existing @since in a detached Javadoc', () => {
  const { out } = apply(
    'B',
    `package p;

/**
 * B.
 */
public interface B {
    /**
     * Wrong.
     *
     * @since 0.1
     */
    // why
    void wrong();
}
`,
    ['T:p.B'],
  );
  assert.ok(out.includes('     * @since 1.2\n     */\n    // why\n    void wrong();'), out);
  assert.ok(!out.includes('0.1'), out);
});

test('tags a detached type Javadoc instead of adding a second one', () => {
  const { out } = apply(
    'C',
    `package p;

/**
 * C.
 */
// why
@Deprecated
public class C {
}
`,
    [],
  );
  assert.ok(out.includes('/**\n * C.\n * @since 1.2\n */\n// why\n@Deprecated\npublic class C {'), out);
  assert.strictEqual(out.match(/\/\*\*/g).length, 1, out);
});

test('does not take the Javadoc of a declaration that shares a line with code', () => {
  const { out, report } = apply(
    'D',
    `package p;

/**
 * D.
 */
public interface D {
    /**
     * First.
     */
    int FIRST = 1; // why
    int SECOND = 2;

    /**
     * Third.
     */ int THIRD = 3;
    int FOURTH = 4;

    /**
     * E.
     */
    public enum E {
        /** Red. */ RED,
        GREEN
    }
}
`,
    ['T:p.D', 'T:p.D.E'],
  );
  assert.ok(out.includes('     * First.\n     * @since 1.2\n     */'), out);
  assert.ok(out.includes('     * Third.\n     * @since 1.2\n     */ int THIRD'), out);
  assert.strictEqual(out.match(/@since 1.2/g).length, 2, out);
  for (const key of ['F:p.D#SECOND', 'F:p.D#FOURTH', 'F:p.D.E#GREEN']) {
    assert.ok(report.includes(`p/D.java  ${key} -> 1.2  [new]\n`), `${key}\n${report}`);
  }
});

test('tags types nested in an interface, which are implicitly public', () => {
  const { out } = apply(
    'F',
    `package p;

/**
 * F.
 */
public interface F {
    /**
     * Event.
     */
    class Event {
        /**
         * Source.
         */
        public void source() {
        }
    }

    /**
     * Mode.
     */
    enum Mode {
        /**
         * On.
         */
        ON
    }
}
`,
    ['T:p.F', 'T:p.F.Event', 'T:p.F.Mode'],
  );
  assert.ok(out.includes('         * Source.\n         * @since 1.2\n         */'), out);
  assert.ok(out.includes('         * On.\n         * @since 1.2\n         */'), out);

  const annotation = apply(
    'G',
    `package p;

/**
 * G.
 */
public @interface G {
    /**
     * Kind.
     */
    enum Kind {
        /**
         * X.
         */
        X
    }
}
`,
    ['T:p.G', 'T:p.G.Kind'],
  );
  assert.ok(annotation.out.includes('         * X.\n         * @since 1.2\n         */'), annotation.out);
});

test('leaves types nested in a class without a public or protected modifier alone', () => {
  const { out, report } = apply(
    'H',
    `package p;

/**
 * H.
 */
public class H {
    /**
     * Hidden.
     */
    static class Hidden {
        /**
         * Run.
         */
        public void run() {
        }
    }
}
`,
    ['T:p.H'],
  );
  assert.ok(!out.includes('@since 1.2'), out);
  assert.ok(!report.includes('Hidden'), report);
});
