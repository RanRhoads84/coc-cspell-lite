// SPDX-License-Identifier: GPL-2.0-only
// Copyright (C) 2026 RanRhoads84

// Spell-check worker. Runs as a plain Node ESM child process so the current,
// ESM-only cspell-lib can be used without bundling it into the coc extension.
// Protocol: parent sends { id, method, params }, worker replies { id, result } or { id, error }.

import { spellCheckDocument, suggestionsForWord } from 'cspell-lib';

// Regexes that select the parts of a code file to check when scope is limited.
const PATTERNS = {
  HashComment: /#.*/g,
  CStyleComment: /\/\/.*|\/\*[\s\S]*?\*\//g,
  DashComment: /--.*/g,
  HtmlComment: /<!--[\s\S]*?-->/g,
  VimComment: /^\s*".*/gm,
  TripleString: /"""[\s\S]*?"""|'''[\s\S]*?'''/g,
  String: /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g,
  HtmlText: />[^<>]+</g,
};

// Comment style per Vim filetype / coc languageId.
const COMMENT_STYLE = {
  python: ['HashComment'], sh: ['HashComment'], bash: ['HashComment'], zsh: ['HashComment'],
  shellscript: ['HashComment'], ruby: ['HashComment'], perl: ['HashComment'], r: ['HashComment'],
  yaml: ['HashComment'], toml: ['HashComment'], conf: ['HashComment'], dockerfile: ['HashComment'],
  make: ['HashComment'], makefile: ['HashComment'], cmake: ['HashComment'], ini: ['HashComment'],
  c: ['CStyleComment'], cpp: ['CStyleComment'], cs: ['CStyleComment'], csharp: ['CStyleComment'],
  java: ['CStyleComment'], javascript: ['CStyleComment'], typescript: ['CStyleComment'],
  javascriptreact: ['CStyleComment'], typescriptreact: ['CStyleComment'], go: ['CStyleComment'],
  rust: ['CStyleComment'], swift: ['CStyleComment'], kotlin: ['CStyleComment'], php: ['CStyleComment', 'HashComment'],
  css: ['CStyleComment'], scss: ['CStyleComment'], less: ['CStyleComment'], jsonc: ['CStyleComment'],
  lua: ['DashComment'], sql: ['DashComment', 'CStyleComment'], haskell: ['DashComment'],
  html: ['HtmlComment'], xml: ['HtmlComment'], vue: ['HtmlComment', 'CStyleComment'],
  vim: ['VimComment'],
};

const MARKUP = new Set(['html', 'xml', 'vue']);

function includePatterns(languageId, scope) {
  const comments = COMMENT_STYLE[languageId] ?? ['HashComment', 'CStyleComment'];
  const names = [...comments];
  if (scope === 'commentsAndStrings') {
    if (languageId === 'python') names.push('TripleString');
    if (MARKUP.has(languageId)) names.push('HtmlText');
    else names.push('String');
  }
  return names.map((n) => PATTERNS[n]);
}

function buildSettings(cfg, languageId, isProse) {
  const settings = {
    language: cfg.language || 'en',
    words: cfg.words || [],
    ignoreWords: cfg.ignoreWords || [],
    minWordLength: cfg.minWordLength ?? 4,
    numSuggestions: cfg.numSuggestions ?? 8,
    dictionaries: cfg.dictionaries || [],
    dictionaryDefinitions: (cfg.dictionaryDefinitions || []).map((d) => ({ name: d.name, path: d.path })),
  };
  if (!isProse && cfg.codeScope && cfg.codeScope !== 'all') {
    settings.includeRegExpList = includePatterns(languageId, cfg.codeScope);
  }
  return settings;
}

async function check({ uri, text, languageId, isProse, config }) {
  const settings = buildSettings(config, languageId, isProse);
  const result = await spellCheckDocument(
    { uri, text, languageId, locale: settings.language },
    { generateSuggestions: false, noConfigSearch: !config.useProjectConfig },
    settings,
  );
  return {
    issues: result.issues.map((i) => ({ offset: i.offset, length: i.length ?? i.text.length, text: i.text })),
    errors: (result.errors || []).map((e) => String(e?.message ?? e)),
  };
}

async function suggest({ word, languageId, config }) {
  const settings = buildSettings(config, languageId, true);
  const result = await suggestionsForWord(
    word,
    { numSuggestions: settings.numSuggestions, languageId, locale: settings.language, includeTies: false },
    settings,
  );
  // Drop case-only duplicates (e.g. "comment" and "COMMENT"); the extension re-applies the original case.
  const seen = new Set();
  const words = [];
  for (const { word: w } of result.suggestions) {
    const key = w.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    words.push(w);
  }
  return words.slice(0, settings.numSuggestions);
}

const methods = { check, suggest };

process.on('message', async ({ id, method, params }) => {
  try {
    const result = await methods[method](params);
    process.send({ id, result });
  } catch (err) {
    process.send({ id, error: String(err?.stack ?? err) });
  }
});

process.on('disconnect', () => process.exit(0));
