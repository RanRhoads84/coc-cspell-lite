# coc-cspell-lite

A small spell checker for [coc.nvim](https://github.com/neoclide/coc.nvim) built on the current
[cspell-lib](https://www.npmjs.com/package/cspell-lib). Written as a lighter replacement for
coc-spell-checker, which is pinned to a 2019 copy of the VS Code spell checker.

## Features

- **Per-filetype on/off** with `cspellLite.enableFiletypes` (`"*"`, `"name"`, `"!name"`).
- **Current spell engine**: current cspell-lib with its bundled dictionaries (English plus
  language dictionaries like Python, Rust, C++).
- **Fewer false positives in code**: by default only comments and strings are checked in code
  files. Writing files (Markdown, text, git commits) are checked in full.
- **Suggestion popup** at the cursor, mapped to any key you like.
- coc code actions still work (`<Plug>(coc-codeaction-cursor)` and friends).

## Requirements

- Vim 9 or Neovim with coc.nvim
- Node.js 22.18 or newer (required by cspell-lib 10)

## Install (local, no npm account needed)

```bash
git clone https://github.com/RanRhoads84/coc-cspell-lite.git ~/.config/vim/plugged/coc-cspell-lite
cd ~/.config/vim/plugged/coc-cspell-lite
npm install
npm run build
```

Then in your Vim config (after coc.nvim is loaded):

```vim
set runtimepath^=~/.config/vim/plugged/coc-cspell-lite
nmap z= <Plug>(coc-cspell-suggest)
```

If you had coc-spell-checker installed, remove it first so the two don't both run:

```vim
:CocUninstall coc-spell-checker
```

## Settings (`:CocConfig`)

| Setting | Default | What it does |
|---|---|---|
| `cspellLite.enabled` | `true` | Master switch |
| `cspellLite.enableFiletypes` | `["*"]` | Filetypes to check. `"*"` all, `"name"` on, `"!name"` off. Later entries win |
| `cspellLite.proseFiletypes` | markdown, text, gitcommit, mail, rst, tex, plaintext | Always checked in full |
| `cspellLite.codeScope` | `"commentsAndStrings"` | In code files: `all`, `commentsAndStrings`, or `commentsOnly` |
| `cspellLite.language` | `"en"` | Locale, e.g. `en-US`, `en-GB` |
| `cspellLite.words` | `[]` | Your dictionary. "Add to dictionary" writes here |
| `cspellLite.ignoreWords` | `[]` | Never flagged |
| `cspellLite.minWordLength` | `4` | Shorter words are skipped |
| `cspellLite.numSuggestions` | `8` | Items in the popup |
| `cspellLite.diagnosticLevel` | `"Information"` | `Error`, `Warning`, `Information`, `Hint` |
| `cspellLite.checkDelay` | `400` | ms after typing stops |
| `cspellLite.maxFileSizeKb` | `500` | Skip bigger files |
| `cspellLite.useProjectConfig` | `true` | Also read `cspell.json` files in the project |
| `cspellLite.dictionaries` | `[]` | Extra dictionaries for every checked file, e.g. `["softwareTerms", "bash", "lua"]` |
| `cspellLite.dictionaryDefinitions` | `[]` | Your own word-list files: `[{"name": "mine", "path": "~/words.txt"}]`, then add `"mine"` to `dictionaries` |

Example:

```json
{
  "cspellLite.enableFiletypes": ["*", "!json", "!html"],
  "cspellLite.codeScope": "commentsOnly",
  "cspellLite.words": ["jobspy", "vimrc"]
}
```

## Commands

| Command | |
|---|---|
| `:CocCommand cspellLite.suggest` | Suggestion popup for the word under the cursor |
| `:CocCommand cspellLite.addWord` | Add the word under the cursor to `cspellLite.words` |
| `:CocCommand cspellLite.toggleBuffer` | Turn checking off/on for the current buffer |
| `:CocCommand cspellLite.recheck` | Re-check all open buffers |

Mapping target: `<Plug>(coc-cspell-suggest)`.

## How it works

The coc side (`src/index.ts`, bundled to `lib/index.js`) handles buffers, diagnostics, the popup
and code actions. Spell checking runs in a separate Node process (`worker/worker.mjs`) because
cspell-lib is ESM-only. The worker starts on first use and exits with coc.

## Development

```bash
npm run build      # bundle src/ to lib/
npm run typecheck  # tsc --noEmit
npm test           # worker tests (node --test)
```

After a rebuild, run `:CocRestart` in Vim.

## License

GPL-2.0-only. See `LICENSE`.
