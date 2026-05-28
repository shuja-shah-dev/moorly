// Runs the whole test suite and writes docs/evidence/<date>/ : tap.txt (raw), results.json, index.html.
// Lines the tests print with "# " (race counts, authz cells, tamper result, DST zones) are kept as the measured evidence.
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';

const date = new Date().toISOString().slice(0, 10);
const dir = new URL(`../docs/evidence/${date}/`, import.meta.url);
await mkdir(dir, { recursive: true });
const run = spawnSync(process.execPath, ['--env-file=.env', '--test', '--test-concurrency=1', '--test-timeout=120000', '--test-reporter=tap', 'test/'], { encoding: 'utf8', maxBuffer: 64 * 2 ** 20 });
const tap = run.stdout;
const lines = tap.split('\n');
const tests = lines.flatMap((l) => { const m = /^(ok|not ok) \d+ - (.*)$/.exec(l); return m ? [{ name: m[2], passed: m[1] === 'ok' }] : []; });
const evidence = lines.filter((l) => /^# (naive|correct|API race|authz|tamper|[A-Z][A-Za-z_]+\/[A-Za-z_]+:)/.test(l)).map((l) => l.slice(2));
const total = (k) => Number(new RegExp(`^# ${k} ([0-9]+)`, "m").exec(tap)?.[1] ?? 0);
const result = { date, node: process.version, tests: total('tests'), pass: total('pass'), fail: total('fail'), evidence, cases: tests };
await writeFile(new URL('tap.txt', dir), tap);
await writeFile(new URL('results.json', dir), JSON.stringify(result, null, 1));
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
await writeFile(new URL('index.html', dir), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Moorly evidence ${date}</title>
<style>body{font:15px/1.5 system-ui;max-width:56rem;margin:2rem auto;padding:0 1rem}.ok{color:#1a7f37}.bad{color:#cf222e}code,pre{background:#f4f4f5;padding:.1em .3em;border-radius:4px}li{margin:.2rem 0}</style>
<h1>Moorly evidence, ${date}</h1>
<p><strong class="${result.fail ? 'bad' : 'ok'}">${result.pass} of ${result.tests} tests passed${result.fail ? `, ${result.fail} failed` : ''}</strong> on Node ${result.node}.</p>
<h2>Measured by the tests</h2><pre>${esc(evidence.join('\n'))}</pre>
<h2>Cases</h2><ul>${tests.map((t) => `<li class="${t.passed ? 'ok' : 'bad'}">${t.passed ? 'pass' : 'FAIL'} &mdash; ${esc(t.name)}</li>`).join('')}</ul>
<p>Raw output: <a href="tap.txt">tap.txt</a>. Reproduce with <code>npm run prove</code>.</p>`);
console.log(`${result.pass}/${result.tests} passed\n${evidence.join('\n')}\nwritten to docs/evidence/${date}/`);
process.exit(result.fail || run.status ? 1 : 0);
