import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  EditorView, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { tags as t } from '@lezer/highlight';

/**
 * The guest page's code editor (CodeMirror 6). Languages load on demand, each as its own small file, picked by the
 * file name. Colours come from the three-colour palette only (ink, violet, aqua and their mixes); no gradients.
 */

const LANGS: { re: RegExp; load: () => Promise<Extension> }[] = [
  { re: /\.(m|c)?tsx?$/i, load: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true, typescript: true }) },
  { re: /\.(m|c)?jsx?$/i, load: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }) },
  { re: /\.(json|jsonc|json5)$|(^|\/)\.(babelrc|eslintrc|prettierrc)$/i, load: async () => (await import('@codemirror/lang-json')).json() },
  { re: /\.(css|scss|less)$/i, load: async () => (await import('@codemirror/lang-css')).css() },
  { re: /\.(html?|vue|svelte)$/i, load: async () => (await import('@codemirror/lang-html')).html() },
  { re: /\.(md|markdown|mdx)$/i, load: async () => (await import('@codemirror/lang-markdown')).markdown() },
  { re: /\.pyi?$/i, load: async () => (await import('@codemirror/lang-python')).python() },
  { re: /\.ya?ml$/i, load: async () => (await import('@codemirror/lang-yaml')).yaml() },
  { re: /\.rs$/i, load: async () => (await import('@codemirror/lang-rust')).rust() },
  { re: /\.go$/i, load: async () => (await import('@codemirror/lang-go')).go() },
  { re: /\.java$/i, load: async () => (await import('@codemirror/lang-java')).java() },
  { re: /\.(c|h|cc|cpp|cxx|hh|hpp|hxx)$/i, load: async () => (await import('@codemirror/lang-cpp')).cpp() },
  { re: /\.sql$/i, load: async () => (await import('@codemirror/lang-sql')).sql() },
  { re: /\.(xml|svg|plist|xsd|xaml|csproj)$/i, load: async () => (await import('@codemirror/lang-xml')).xml() },
];

const INK = '#0c0d14', VIOLET = '#8b7cff', AQUA = '#4fd1c5';
const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: INK, color: '#e9e9f2', fontSize: '13px' },
  '.cm-scroller': { fontFamily: 'ui-monospace, Menlo, Consolas, monospace', lineHeight: '1.5' },
  '.cm-content': { caretColor: VIOLET },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: VIOLET },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: '#8b7cff44' },
  '.cm-gutters': { backgroundColor: 'transparent', color: '#5d5f75', border: 'none', borderRight: '1px solid #20222c' },
  '.cm-activeLine': { backgroundColor: '#ffffff07' },
  '.cm-activeLineGutter': { backgroundColor: '#ffffff07', color: '#9a9db3' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: '#4fd1c533', outline: 'none' },
  '.cm-selectionMatch': { backgroundColor: '#4fd1c522' },
  '.cm-searchMatch': { backgroundColor: '#4fd1c533', outline: 'none' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: '#8b7cff66' },
  '.cm-foldPlaceholder': { backgroundColor: '#1c1f30', border: 'none', color: '#9a9db3' },
  '.cm-panels': { backgroundColor: '#141623', color: '#e9e9f2' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid #2a2e44' },
  '.cm-panel.cm-search': { padding: '6px 8px' },
  '.cm-panel.cm-search label': { fontSize: '12px' },
  '.cm-textfield': { backgroundColor: '#1c1f30', border: '1px solid #2a2e44', borderRadius: '6px', color: 'inherit' },
  // CodeMirror's own buttons have a gradient; the palette rule says none
  '.cm-button': { backgroundImage: 'none', backgroundColor: '#1c1f30', border: '1px solid #2a2e44', borderRadius: '6px', color: 'inherit' },
  '.cm-panel.cm-search [name=close]': { color: '#9a9db3' },
}, { dark: true });

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.modifier, t.self], color: '#a99dff' },
  { tag: [t.string, t.special(t.string), t.character, t.regexp, t.escape], color: AQUA },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit], color: '#c4bcff' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#6c6f88', fontStyle: 'italic' },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: '#8fe3da' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: '#ffffff' },
  { tag: [t.propertyName, t.attributeName, t.labelName], color: '#c9cadb' },
  { tag: [t.tagName, t.angleBracket], color: '#a99dff' },
  { tag: [t.heading], color: '#a99dff', fontWeight: '700' },
  { tag: [t.link, t.url], color: AQUA, textDecoration: 'underline' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '700' },
  { tag: [t.meta, t.processingInstruction, t.documentMeta, t.annotation], color: '#9a9db3' },
  { tag: t.invalid, color: '#ff6b7a' },
]);

/** Tabs if the file indents with tabs, else the smallest space indent seen (2 or 4). */
function indentOf(text: string): string {
  const lines = text.split('\n', 400);
  if (lines.some((l) => l.startsWith('\t'))) return '\t';
  let min = 0;
  for (const l of lines) { const n = /^ +/.exec(l)?.[0].length ?? 0; if (n > 0 && (min === 0 || n < min)) min = n; }
  return min >= 4 ? '    ' : '  ';
}

export class CodeEditor {
  readonly dom = document.createElement('div');
  private view: EditorView;
  private lang = new Compartment();
  private ro = new Compartment();
  private readOnly = false;
  private seq = 0;

  constructor(private on: { change: () => void; save: () => void }) {
    this.dom.className = 'cm-host';
    this.view = new EditorView({ parent: this.dom, state: this.state('', '') });
  }

  private state(doc: string, unit: string): EditorState {
    return EditorState.create({
      doc,
      extensions: [
        lineNumbers(), highlightActiveLineGutter(), foldGutter(), highlightSpecialChars(), history(), drawSelection(), dropCursor(),
        EditorState.allowMultipleSelections.of(true), indentOnInput(), bracketMatching(), rectangularSelection(), highlightActiveLine(),
        highlightSelectionMatches(), search({ top: true }), syntaxHighlighting(highlight), theme,
        indentUnit.of(unit || '  '), EditorState.tabSize.of(unit === '\t' ? 4 : unit.length || 2),
        keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { this.on.save(); return true; } }, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...defaultKeymap, indentWithTab]),
        this.lang.of([]),
        this.ro.of(EditorState.readOnly.of(this.readOnly)),
        EditorView.contentAttributes.of({ 'aria-label': 'File contents', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
        EditorView.updateListener.of((u) => { if (u.docChanged) this.on.change(); }),
      ],
    });
  }

  /** Show a file: a fresh state, so undo never crosses files. */
  load(text: string, path: string) {
    this.view.setState(this.state(text, indentOf(text)));
    const seq = ++this.seq;
    const lang = LANGS.find((l) => l.re.test(path));
    if (lang) void lang.load().then((ext) => { if (seq === this.seq) this.view.dispatch({ effects: this.lang.reconfigure(ext) }); }).catch(() => { /* plain text then */ });
  }
  get text(): string { return this.view.state.doc.toString(); }
  setReadOnly(on: boolean) {
    this.readOnly = on;
    this.view.dispatch({ effects: this.ro.reconfigure(EditorState.readOnly.of(on)) });
    this.dom.classList.toggle('ro', on);
  }
  focus() { this.view.focus(); }
  destroy() { this.view.destroy(); }
}
