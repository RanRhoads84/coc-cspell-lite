import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const workerPath = fileURLToPath(new URL('../worker/worker.mjs', import.meta.url));
const proc = fork(workerPath, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
let id = 0;
const call = (method, params) => new Promise((res, rej) => {
  const my = ++id;
  const onMsg = (m) => { if (m.id !== my) return; proc.off('message', onMsg); m.error ? rej(new Error(m.error)) : res(m.result); };
  proc.on('message', onMsg);
  proc.send({ id: my, method, params });
});
const base = { language: 'en', words: [], ignoreWords: [], minWordLength: 4, numSuggestions: 8, useProjectConfig: false };
const words = (r) => r.issues.map((i) => i.text).sort();

const py = `# This coment has a typo
import pandas as pd
jobs_datafrme = pd.DataFrame()  # recieve
msg = "the quik brown fox"
def scrape_jbos(): pass
`;

test('python: comments and strings only', async () => {
  const r = await call('check', { uri: 'file:///t.py', text: py, languageId: 'python', isProse: false, config: { ...base, codeScope: 'commentsAndStrings' } });
  assert.deepEqual(words(r), ['coment', 'quik', 'recieve']);
});

test('python: comments only', async () => {
  const r = await call('check', { uri: 'file:///t.py', text: py, languageId: 'python', isProse: false, config: { ...base, codeScope: 'commentsOnly' } });
  assert.deepEqual(words(r), ['coment', 'recieve']);
});

test('python: all checks identifiers too', async () => {
  const r = await call('check', { uri: 'file:///t.py', text: py, languageId: 'python', isProse: false, config: { ...base, codeScope: 'all' } });
  assert.ok(words(r).includes('datafrme') && words(r).includes('jbos'));
});

test('rust: C-style comments', async () => {
  const rs = `// A comentary here\nfn mian() { let x = "helo wrold"; /* blcok comment */ }\n`;
  const r = await call('check', { uri: 'file:///t.rs', text: rs, languageId: 'rust', isProse: false, config: { ...base, codeScope: 'commentsAndStrings' } });
  assert.deepEqual(words(r), ["blcok", "comentary", "helo", "wrold"]);
});

test('markdown: whole file is checked', async () => {
  const md = `# Notes\nThis paragrah has a mistke.\n`;
  const r = await call('check', { uri: 'file:///t.md', text: md, languageId: 'markdown', isProse: true, config: { ...base, codeScope: 'commentsAndStrings' } });
  assert.deepEqual(words(r), ['mistke', 'paragrah']);
});

test('user words are respected', async () => {
  const md = `Allen uses vimrc and jobspy daily.\n`;
  const r = await call('check', { uri: 'file:///t.md', text: md, languageId: 'markdown', isProse: true, config: { ...base, words: ['jobspy'] } });
  assert.ok(!words(r).includes('jobspy'));
});

test('suggestions', async () => {
  const s = await call('suggest', { word: 'recieve', languageId: 'python', config: base });
  assert.equal(s[0], 'receive');
  assert.ok(s.length <= 8);
});

test('extra and custom dictionaries', async () => {
  const fs = await import('node:fs');
  fs.writeFileSync('/tmp/cspell-lite-mywords.txt', 'zorbleflux\n');
  const md = `I ran nproc and the zorbleflux tool.\n`;
  const plain = await call('check', { uri: 'file:///t.md', text: md, languageId: 'markdown', isProse: true, config: base });
  assert.ok(words(plain).includes('zorbleflux'));
  const extra = await call('check', { uri: 'file:///t.md', text: md, languageId: 'markdown', isProse: true,
    config: { ...base, dictionaries: ['bash', 'mine'], dictionaryDefinitions: [{ name: 'mine', path: '/tmp/cspell-lite-mywords.txt' }] } });
  assert.deepEqual(words(extra), []);
});

test.after(() => proc.kill());
