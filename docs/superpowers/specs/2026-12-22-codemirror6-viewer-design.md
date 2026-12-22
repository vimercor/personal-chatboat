# CodeMirror 6 viewer + diff parity — design

Date: 2026-12-22
Status: awaiting approval
Scope: `frontend/` only. No backend change. No editing.

## Intent

The editor pane is a hand-built renderer: `FileViewer` highlights with
`highlight.js` and re-implements line numbers, a sticky gutter, line-height
maths and scroll-to-line; `DiffView` renders a parsed unified patch as
`div`s. Both are read-only and both re-invent what CodeMirror 6 ships.

This change replaces the *rendering* of one file and one diff with CM6 while
keeping every wire format, component prop and header button as they are.
Editing is deliberately out of scope; the point is to make the pane a real
editor surface first, so that an editable mode later is a small change rather
than a rewrite.

## Goals

- One CM6 document view replacing `FileViewer`'s `CodeBody`.
- Line anchor and scroll-to-line work from the line number we already get
  (`openFile(path, line)`), without rem/px arithmetic.
- `DiffView` renders with `@codemirror/merge`'s `unifiedMergeView`, fed from
  the same patch the backend already sends.
- Colours come only from `index.css` tokens (the `noRawColors` guard must stay
  green).
- Tests keep asserting behaviour, not pixels: line count, language applied,
  anchor line marked, changed chunks present.
- `highlight.js` remains in use for chat code blocks (`CodeBlock.tsx`).

## Non-goals

- Editing, saving, dirty state, `PUT /workspace/file`.
- Split (side-by-side) diff, accept/reject chunk controls.
- Search, folding, minimap, multiple cursors, autocomplete.
- Replacing `parsePatch` or changing `/api/opencode/git/diff`.
- Touching `ChatView`, the rail, tabs or quick-open.

## Anti-goals (this would mean the change failed)

- Two code renderers for the same file (old `<pre>` path left reachable).
- A theme that bypasses tokens, or `basicSetup` imported "just to get going".
- jsdom tests that pass by mocking the editor out entirely, so nothing about
  line numbering or diff rendering is actually covered.
- Weaker diff fidelity than today for truncated patches.

## Constraints

- `unifiedMergeView` needs *two documents* (original and current). We have one
  unified patch. Sides are reconstructed from the patch, so a patch truncated
  at 512 KiB cannot be reconstructed — that case keeps today's renderer.
- CM6 measures text in a `requestAnimationFrame`; jsdom has no layout and no
  `Range#getClientRects`, so an unhandled `TypeError` is thrown *after* the
  test body. A setup-file polyfill is required.
- `frontend/src/lib/noRawColors.test.ts` scans every non-test `.ts`/`.tsx`
  under `src` for `#hex`/`rgb(`. Any CM6 theme file must be `var(--token)` only.
- Versions verified 2026-12-22: `@codemirror/view` 6.44.4,
  `@codemirror/state` 6.7.6, `@codemirror/language` 6.12.x,
  `@codemirror/merge` 6.13.0 (all MIT). Unified API is the **function**
  `unifiedMergeView({ original })`; the old `new UnifiedMergeView({ originalDoc })`
  shape in blog posts no longer compiles.

## Approaches considered

1. **CM6 viewer + CM6 unified diff, vanilla (chosen).** No React wrapper. Direct
   extensions, one theme module, patch → two documents for the merge view.
   Smallest dependency surface, full control of tokens, testable headlessly
   via the exported `diff()`/`presentableDiff()`.
2. **CM6 behind `@uiw/react-codemirror` (+ `react-codemirror-merge`).** Less
   glue code, but pulls `codemirror` meta, `codemirror-extensions-basic-setup`,
   `@babel/runtime` and an unconditional `theme-one-dark` (+~46 KB gzip in a
   measured build), reconfigures the whole extension set on every identity
   change, and its controlled `value` is a full-document replace (known
   cursor-jump issue while typing). Wrong trade for a read-only viewer.
3. **Shiki for the file view, keep the patch renderer for diffs.** Keeps the
   viewer simple but leaves the diff hand-rolled, gives no line gutter/scroll
   API, and abandons the "one engine for file and diff" property.
4. **Monaco.** Diff editor built in, but ~2.8–4.7 MB JS plus a 6.8 MB TS worker,
   mandatory worker plumbing under Vite, and no jsdom path at all. Rejected.

Chosen: **1**. It is the only option that gives a real unified diff, a real
scroll API and a token-driven theme inside the current test setup.

## The design

### New modules

- `frontend/src/lib/cmTheme.ts` — `cmTheme` (`EditorView.theme`) and
  `cmHighlight` (`HighlightStyle.define`) built from `--surface`, `--ink`,
  `--ink-faint`, `--sidebar`, `--edge`, `--accent-soft`, `--syntax-*`,
  `--diff-add*`, `--diff-del*`. No `dark: true` flag: colour lives in the
  variables, which `data-theme` already switches.
- `frontend/src/lib/cmLanguage.ts` — `languageForPath(path): Extension`. Direct
  `@codemirror/lang-*` imports for the extensions we already claim
  (js/ts/jsx/tsx, py, json, css, md, rs, sql, go, java, html/xml, yaml), plus
  `StreamLanguage.define(shell)` from `@codemirror/legacy-modes` for
  `sh`/`bash`/`Dockerfile`. Unknown extension → `[]`. No
  `@codemirror/language-data` (23 grammar packages, async `load()` races when
  the user clicks files quickly, and a large metadata index).
- `frontend/src/components/CodeMirrorView.tsx` — the one mount point. Owns the
  `EditorView`, the language `Compartment`, the anchor `StateField`, and the
  `file.path`/`file.content` → state sync.

### Extension set for a read-only file

```ts
const extensions = [
  lineNumbers(),
  highlightActiveLineGutter(),
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
  syntaxHighlighting(cmHighlight),
  languageConf.of([]),
  anchorField,
  cmTheme,
]
```

Deliberately absent: `basicSetup` (it re-adds `defaultHighlightStyle`,
autocompletion, fold gutter and `drawSelection`, i.e. a caret in a read-only
view), `history`, `drawSelection`.

Wrapping: today the viewer does **not** wrap (`whitespace-pre` + horizontal
scroll). Keep that: no `lineWrapping` extension; the base theme already scrolls
horizontally when wrapping is off.

### Line anchor and scroll

Replaces `lineHeightPx()` and the absolute-positioned band:

```ts
export const setAnchor = StateEffect.define<number | null>()

const anchorField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes)
    for (const e of tr.effects) if (e.is(setAnchor)) {
      deco = Decoration.none
      if (e.value != null) {
        const line = tr.state.doc.line(Math.min(e.value, tr.state.doc.lines))
        deco = Decoration.set([Decoration.line({ class: 'cm-anchorLine' }).range(line.from)])
      }
    }
    return deco
  },
  provide: f => EditorView.decorations.from(f),
})

view.dispatch({
  effects: [setAnchor.of(line), EditorView.scrollIntoView(view.state.doc.line(line).from, { y: 'center' })],
})
```

`.cm-anchorLine` is styled with `--accent-soft` in `cmTheme`.

### DiffView

The header, `File`/`Diff` toggle, loading/error/deleted states and the
truncation banner stay. `DiffBody`'s `div` rows are replaced by a CM6 view
whose only extra extension is:

```ts
unifiedMergeView({ original, mergeControls: false, gutter: true, highlightChanges: true })
```

`lib/diff.ts` grows `buildSides(patch): { original: string; current: string } | null`
— pure, tested first. It returns `null` when the patch is truncated, when a
hunk's context does not reach the edges, or when the patch has no textual
lines. `DiffView` keeps today's row renderer as the fallback for `null`, so
binary/rename/truncated diffs read exactly as they do now.

Styling targets the classes this version emits: `.cm-insertedLine`,
`.cm-deletedLine`, `.cm-changedLine`, `.cm-changedText`, `.cm-deletedText`,
`.cm-changedLineGutter` → `--diff-add-soft` / `--diff-del-soft` /
`--diff-add` / `--diff-del`.

`diffConfig.scanLimit` stays at the merge default (500) for the first pass;
chunks that are not `precise` are acceptable because the fallback covers the
pathological cases.

### Component contracts

Unchanged: `FileViewerProps`, `FileViewerFile`, `DiffViewProps`, `CodePane`.
`CodePane` keeps owning load, tabs, anchor state and the `Diff | File` toggle;
it passes the same `line` prop it passes today.

### Tests

- `frontend/vitest.setup.ts` + `test.setupFiles` in `vite.config.ts`:

  ```ts
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)
  ```

- `lib/diff.buildSides.test.ts` — added/removed/context-only/truncated/multi-hunk.
- `lib/diff.merge.test.ts` — `diff(a, b)` / `presentableDiff` from
  `@codemirror/merge` run headless in jsdom; asserts word-level chunks for a
  known pair. This is the fidelity check that does not need layout.
- `CodeMirrorView.test.tsx` — `.cm-editor` present, `.cm-line` count equals the
  file's line count, unknown/served extension gets no `.ͼ`-classed language
  tokens, anchor dispatch puts `cm-anchorLine` on the requested line.
- `FileViewer.test.tsx` — the 4 `hljs`/`line-number`/`line-highlight`
  assertions become `.cm-line` / `cm-anchorLine`; scroll-position assertions
  are dropped (no layout in jsdom) and replaced by the anchor-decoration
  assertion.
- `CodePane.test.tsx` — the 5 `.hljs` assertions become `.cm-editor` /
  `.cm-line` text assertions.
- `DiffView.test.tsx` — currently couples to nothing; add the truncated-patch
  fallback case and one unified-chunk case.

### Order of work (TDD, one commit per step)

1. `vitest.setup.ts` + config (suite still green).
2. `buildSides` tests → implementation.
3. `cmTheme` + `cmLanguage` (guarded by a small unit test that the theme
   contains no colour literal — `noRawColors` already covers it).
4. `CodeMirrorView` tests → component; `FileViewer` switched to it.
5. `DiffView` tests → `unifiedMergeView` + fallback.
6. Full frontend suite, then `npm run build`.

## Risks

- **jsdom flake.** The polyfill is global; any future layout-dependent
  assertion silently asserts nothing. Mitigated by keeping geometry assertions
  out of the suite and saying so in the test file headers.
- **Diff regression.** `buildSides` reconstruction must handle `\ No newline at
  eof` and CRLF patches; the fallback keeps today's output when it cannot.
- **Bundle.** +~85 KB gzip measured for viewer + merge; acceptable for a
  desktop-first local app, and grammar packages are per-language, not bundled
  together.
- **Theme drift.** CM6's base theme has its own active-line/selection colours;
  any rule we forget shows a non-token colour. Covered by eyeballing all three
  themes and by `noRawColors` only for literals we write, not base-theme ones.

## Left to the builder

- Exact package list to install (state, view, language, merge, lang-*,
  legacy-modes) and whether `@lezer/highlight` needs to be a direct dependency
  for `tags`.
- Whether `.cm-anchorLine` should also mark the gutter.
- Whether `buildSides` belongs in `lib/diff.ts` or its own module.
