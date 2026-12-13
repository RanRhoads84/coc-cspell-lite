// SPDX-License-Identifier: GPL-2.0-only
// Copyright (C) 2026 RanRhoads84

import {
  commands,
  Diagnostic,
  DiagnosticCollection,
  DiagnosticSeverity,
  Disposable,
  Document,
  ExtensionContext,
  languages,
  Position,
  Range,
  TextEdit,
  window,
  workspace,
  CodeAction,
  CodeActionKind,
  ConfigurationTarget,
} from 'coc.nvim';
import { ChildProcess, fork } from 'child_process';
import * as path from 'path';

const SECTION = 'cspellLite';
const SOURCE = 'cspell';

// Vim filetype -> cspell language id, so cspell picks the right dictionaries.
const LANGUAGE_MAP: Record<string, string> = {
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  text: 'plaintext',
  gitcommit: 'git-commit',
  gitrebase: 'git-rebase',
  make: 'makefile',
  cs: 'csharp',
};

interface Config {
  enabled: boolean;
  enableFiletypes: string[];
  proseFiletypes: string[];
  codeScope: 'all' | 'commentsAndStrings' | 'commentsOnly';
  language: string;
  words: string[];
  ignoreWords: string[];
  minWordLength: number;
  numSuggestions: number;
  diagnosticLevel: 'Error' | 'Warning' | 'Information' | 'Hint';
  checkDelay: number;
  maxFileSizeKb: number;
  useProjectConfig: boolean;
  dictionaries: string[];
  dictionaryDefinitions: { name: string; path: string }[];
}

function getConfig(): Config {
  const c = workspace.getConfiguration(SECTION);
  return {
    enabled: c.get('enabled', true),
    enableFiletypes: c.get('enableFiletypes', ['*']),
    proseFiletypes: c.get('proseFiletypes', ['markdown', 'text', 'gitcommit', 'mail', 'rst', 'tex', 'plaintext']),
    codeScope: c.get('codeScope', 'commentsAndStrings'),
    language: c.get('language', 'en'),
    words: c.get('words', []),
    ignoreWords: c.get('ignoreWords', []),
    minWordLength: c.get('minWordLength', 4),
    numSuggestions: c.get('numSuggestions', 8),
    diagnosticLevel: c.get('diagnosticLevel', 'Information'),
    checkDelay: c.get('checkDelay', 400),
    maxFileSizeKb: c.get('maxFileSizeKb', 500),
    useProjectConfig: c.get('useProjectConfig', true),
    dictionaries: c.get('dictionaries', []),
    dictionaryDefinitions: (c.get('dictionaryDefinitions', []) as { name: string; path: string }[]).map((d) => ({
      name: d.name,
      path: workspace.expand(d.path),
    })),
  };
}

/** Item 1: "*" enables all, a plain name enables one, "!name" disables one. Later entries win. */
function filetypeEnabled(filetype: string, list: string[]): boolean {
  let enabled = false;
  for (const entry of list) {
    if (entry === '*') enabled = true;
    else if (entry === '!*') enabled = false;
    else if (entry === filetype) enabled = true;
    else if (entry === `!${filetype}`) enabled = false;
  }
  return enabled;
}

class Worker implements Disposable {
  private proc: ChildProcess | undefined;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  constructor(private readonly script: string) {}

  private start(): ChildProcess {
    if (this.proc && this.proc.connected) return this.proc;
    const proc = fork(this.script, [], { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    proc.stderr?.on('data', (d) => console.error(`[cspell-lite worker] ${d}`));
    proc.on('message', (msg: { id: number; result?: any; error?: string }) => {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    });
    proc.on('exit', () => {
      for (const p of this.pending.values()) p.reject(new Error('cspell-lite worker exited'));
      this.pending.clear();
      this.proc = undefined;
    });
    this.proc = proc;
    return proc;
  }

  request<T>(method: string, params: unknown): Promise<T> {
    const proc = this.start();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      proc.send({ id, method, params });
    });
  }

  dispose(): void {
    this.proc?.kill();
    this.proc = undefined;
  }
}

export async function activate(context: ExtensionContext): Promise<void> {
  const worker = new Worker(path.join(context.extensionPath, 'worker', 'worker.mjs'));
  const collection: DiagnosticCollection = languages.createDiagnosticCollection(SOURCE);
  const timers = new Map<string, NodeJS.Timeout>();
  const versions = new Map<string, number>();
  const disabledBuffers = new Set<number>();
  let config = getConfig();

  const languageIdOf = (doc: Document): string => LANGUAGE_MAP[doc.filetype] ?? doc.languageId ?? doc.filetype;

  const shouldCheck = (doc: Document | null | undefined): boolean => {
    if (!doc || !doc.attached || !config.enabled) return false;
    if (disabledBuffers.has(doc.bufnr)) return false;
    if (!doc.uri.startsWith('file:') && !doc.uri.startsWith('untitled:')) return false;
    return filetypeEnabled(doc.filetype, config.enableFiletypes);
  };

  const severity = (): DiagnosticSeverity =>
    ({
      Error: DiagnosticSeverity.Error,
      Warning: DiagnosticSeverity.Warning,
      Information: DiagnosticSeverity.Information,
      Hint: DiagnosticSeverity.Hint,
    })[config.diagnosticLevel] ?? DiagnosticSeverity.Information;

  async function validate(doc: Document): Promise<void> {
    if (!shouldCheck(doc)) {
      collection.delete(doc.uri);
      return;
    }
    const text = doc.textDocument.getText();
    if (text.length > config.maxFileSizeKb * 1024) {
      collection.delete(doc.uri);
      return;
    }
    const version = doc.version;
    versions.set(doc.uri, version);
    try {
      const res = await worker.request<{ issues: { offset: number; length: number; text: string }[]; errors: string[] }>(
        'check',
        {
          uri: doc.uri,
          text,
          languageId: languageIdOf(doc),
          isProse: config.proseFiletypes.includes(doc.filetype),
          config,
        },
      );
      // Drop stale results if the buffer changed while checking.
      if (versions.get(doc.uri) !== version) return;
      const td = doc.textDocument;
      const sev = severity();
      const diags = res.issues.map((i) => {
        const range = Range.create(td.positionAt(i.offset), td.positionAt(i.offset + i.length));
        const d = Diagnostic.create(range, `Unknown word: "${i.text}"`, sev, undefined, SOURCE);
        d.data = { word: i.text };
        return d;
      });
      collection.set(doc.uri, diags);
      for (const e of res.errors) console.error(`[cspell-lite] ${e}`);
    } catch (e) {
      console.error(`[cspell-lite] check failed: ${e}`);
    }
  }

  function schedule(uri: string): void {
    const prev = timers.get(uri);
    if (prev) clearTimeout(prev);
    timers.set(
      uri,
      setTimeout(() => {
        timers.delete(uri);
        const doc = workspace.getDocument(uri);
        if (doc) void validate(doc);
      }, config.checkDelay),
    );
  }

  const revalidateAll = () => workspace.documents.forEach((d) => void validate(d));

  /** The misspelled word at the cursor: prefer the diagnostic there (handles snake_case parts). */
  async function wordAtCursor(doc: Document): Promise<{ word: string; range: Range } | undefined> {
    const pos: Position = await window.getCursorPosition();
    const diags = collection.get(doc.uri) ?? [];
    const hit = diags.find(
      (d) =>
        d.range.start.line === pos.line &&
        d.range.start.character <= pos.character &&
        pos.character <= d.range.end.character,
    );
    if (hit) return { word: (hit.data as { word: string })?.word ?? doc.textDocument.getText(hit.range), range: hit.range };
    const range = doc.getWordRangeAtPosition(pos);
    if (!range) return undefined;
    return { word: doc.textDocument.getText(range), range };
  }

  async function addToUserWords(word: string): Promise<void> {
    const words = new Set(getConfig().words);
    words.add(word);
    await workspace.getConfiguration(SECTION).update('words', [...words].sort(), ConfigurationTarget.Global);
    window.showInformationMessage(`cspell-lite: added "${word}" to your dictionary`);
  }

  /** Item 4: popup menu of suggestions at the cursor. */
  async function suggest(): Promise<void> {
    const doc = await workspace.document;
    if (!doc?.attached) return;
    const target = await wordAtCursor(doc);
    if (!target) return;
    let suggestions: string[] = [];
    try {
      suggestions = await worker.request<string[]>('suggest', {
        word: target.word,
        languageId: languageIdOf(doc),
        config,
      });
    } catch (e) {
      window.showErrorMessage(`cspell-lite: ${e}`);
      return;
    }
    const addLabel = `+ Add "${target.word}" to dictionary`;
    const items = [...suggestions, addLabel];
    const idx = await window.showMenuPicker(items, { title: `Spelling: ${target.word}` });
    if (idx < 0) return;
    if (idx === suggestions.length) {
      await addToUserWords(target.word);
      return;
    }
    await doc.applyEdits([TextEdit.replace(target.range, matchCase(target.word, suggestions[idx]))]);
  }

  context.subscriptions.push(
    worker,
    collection,
    workspace.onDidOpenTextDocument((e) => schedule(e.uri)),
    workspace.onDidChangeTextDocument((e) => schedule(e.textDocument.uri)),
    workspace.onDidCloseTextDocument((e) => {
      collection.delete(e.uri);
      versions.delete(e.uri);
    }),
    workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration(SECTION)) return;
      config = getConfig();
      revalidateAll();
    }),
    commands.registerCommand('cspellLite.suggest', suggest),
    workspace.registerKeymap(['n'], 'cspell-suggest', suggest, { sync: false }),
    commands.registerCommand('cspellLite.addWord', async () => {
      const doc = await workspace.document;
      const target = doc && (await wordAtCursor(doc));
      if (target) await addToUserWords(target.word);
    }),
    commands.registerCommand('cspellLite.toggleBuffer', async () => {
      const doc = await workspace.document;
      if (!doc) return;
      if (disabledBuffers.delete(doc.bufnr)) {
        window.showInformationMessage('cspell-lite: on for this buffer');
      } else {
        disabledBuffers.add(doc.bufnr);
        window.showInformationMessage('cspell-lite: off for this buffer');
      }
      void validate(doc);
    }),
    commands.registerCommand('cspellLite.recheck', revalidateAll),
    // Keep coc's code-action menu working too (e.g. <leader>a mappings).
    languages.registerCodeActionProvider(
      [{ scheme: 'file' }, { scheme: 'untitled' }],
      {
        provideCodeActions: async (document, _range, context) => {
          const doc = workspace.getDocument(document.uri);
          const mine = context.diagnostics.filter((d) => d.source === SOURCE);
          if (!doc || mine.length === 0) return [];
          const actions: CodeAction[] = [];
          for (const d of mine) {
            const word = (d.data as { word: string })?.word ?? document.getText(d.range);
            const suggestions = await worker
              .request<string[]>('suggest', { word, languageId: languageIdOf(doc), config })
              .catch(() => [] as string[]);
            for (const s of suggestions) {
              actions.push({
                title: `Change to "${matchCase(word, s)}"`,
                kind: CodeActionKind.QuickFix,
                diagnostics: [d],
                edit: { changes: { [document.uri]: [TextEdit.replace(d.range, matchCase(word, s))] } },
              });
            }
            actions.push({
              title: `Add "${word}" to dictionary`,
              kind: CodeActionKind.QuickFix,
              diagnostics: [d],
              command: { title: 'add word', command: 'cspellLite.addWordValue', arguments: [word] },
            });
          }
          return actions;
        },
      },
      'cspell-lite',
      [CodeActionKind.QuickFix],
    ),
    commands.registerCommand('cspellLite.addWordValue', (word: string) => addToUserWords(word), null, true),
    Disposable.create(() => timers.forEach((t) => clearTimeout(t))),
  );

  revalidateAll();
}

/** Keep the original word's capitalization style when replacing it. */
function matchCase(original: string, suggestion: string): string {
  if (original.length > 1 && original === original.toUpperCase()) return suggestion.toUpperCase();
  if (original[0] && original[0] === original[0].toUpperCase() && original[0] !== original[0].toLowerCase()) {
    return suggestion[0].toUpperCase() + suggestion.slice(1);
  }
  return suggestion;
}
