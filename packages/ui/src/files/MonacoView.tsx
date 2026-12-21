import { useEffect, useRef, useState } from "react";
import type * as Monaco from "virtual:monaco-core";
import { loadMonaco } from "./monaco";
import type { GutterMark } from "./model";

type M = typeof Monaco;
type Editor = Monaco.editor.IStandaloneCodeEditor | Monaco.editor.IStandaloneDiffEditor;

/**
 * A read-only Monaco view of one file (`text`), or of a change to it (`diff`: before → after). The language
 * comes from the file name. Reloading the same file keeps your scroll position and cursor.
 */
export function MonacoView({ path, text, diff, sideBySide = true, marks }: { path: string; text?: string; diff?: { before: string; after: string }; sideBySide?: boolean; marks?: GutterMark[] }) {
  const host = useRef<HTMLDivElement>(null);
  const [m, setM] = useState<M | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const editor = useRef<{ kind: "code" | "diff"; ed: Editor; path: string; marks?: Monaco.editor.IEditorDecorationsCollection } | null>(null);
  const mode = diff ? "diff" : "code";

  useEffect(() => {
    let live = true;
    loadMonaco().then(
      (s) => live && setM(s.monaco),
      (e: Error) => live && setFailed(e.message),
    );
    return () => void (live = false);
  }, []);

  // (Re)create the editor when Monaco arrives or the view switches between file and diff.
  useEffect(() => {
    if (!m || !host.current) return;
    const common = { readOnly: true, automaticLayout: true, scrollBeyondLastLine: false, fontSize: 12.5, fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono").trim() || undefined, renderWhitespace: "selection" as const, minimap: { enabled: true, renderCharacters: false }, stickyScroll: { enabled: true } };
    const ed =
      mode === "diff"
        ? m.editor.createDiffEditor(host.current, { ...common, originalEditable: false, renderSideBySide: sideBySide, useInlineViewWhenSpaceIsLimited: true, hideUnchangedRegions: { enabled: true }, renderOverviewRuler: true })
        : m.editor.create(host.current, common);
    editor.current = { kind: mode, ed, path: "" };
    if (mode === "code") (ed as Monaco.editor.IStandaloneCodeEditor).updateOptions({ lineDecorationsWidth: 12 });
    return () => {
      const models = mode === "diff" ? [(ed as Monaco.editor.IStandaloneDiffEditor).getModel()?.original, (ed as Monaco.editor.IStandaloneDiffEditor).getModel()?.modified] : [(ed as Monaco.editor.IStandaloneCodeEditor).getModel()];
      ed.dispose();
      for (const model of models) model?.dispose();
      editor.current = null;
    };
  }, [m, mode]);

  useEffect(() => {
    const cur = editor.current;
    if (cur?.kind === "diff") (cur.ed as Monaco.editor.IStandaloneDiffEditor).updateOptions({ renderSideBySide: sideBySide });
  }, [sideBySide, m, mode]);

  // Put the text in: same file → keep the view where it was; another file → fresh models, language from its name.
  useEffect(() => {
    const cur = editor.current;
    if (!m || !cur) return;
    const same = cur.path === path;
    const view = same ? cur.ed.saveViewState() : null;
    const model = (value: string, side: string) => m.editor.createModel(value, undefined, m.Uri.from({ scheme: "agenters", path: `/${side}/${Date.now()}/${path}` }));
    if (cur.kind === "diff" && diff) {
      const ed = cur.ed as Monaco.editor.IStandaloneDiffEditor;
      const old = ed.getModel();
      if (same && old) {
        if (old.original.getValue() !== diff.before) old.original.setValue(diff.before);
        if (old.modified.getValue() !== diff.after) old.modified.setValue(diff.after);
      } else {
        ed.setModel({ original: model(diff.before, "a"), modified: model(diff.after, "b") });
        old?.original.dispose();
        old?.modified.dispose();
      }
    } else if (cur.kind === "code" && text !== undefined) {
      const ed = cur.ed as Monaco.editor.IStandaloneCodeEditor;
      const old = ed.getModel();
      if (same && old) {
        if (old.getValue() !== text) old.setValue(text);
      } else {
        ed.setModel(model(text, "f"));
        old?.dispose();
      }
    }
    if (view) cur.ed.restoreViewState(view as never);
    cur.path = path;
  }, [m, mode, path, text, diff]);

  // Changed lines in the gutter (and the scrollbar), like VS Code's: added, modified, removed-here.
  useEffect(() => {
    const cur = editor.current;
    if (!m || cur?.kind !== "code") return;
    const ed = cur.ed as Monaco.editor.IStandaloneCodeEditor;
    const ruler = { add: "#2da44e", mod: "#d4a72c", del: "#cf222e" } as const;
    const decorations = (marks ?? []).map((g) => ({
      range: new m.Range(g.line, 1, g.line, 1),
      options: {
        isWholeLine: true,
        className: g.kind === "del" ? undefined : `gl-line gl-${g.kind}`,
        linesDecorationsClassName: `gl-bar gl-${g.kind}`,
        overviewRuler: { color: ruler[g.kind], position: m.editor.OverviewRulerLane.Left },
      },
    }));
    if (cur.marks) cur.marks.set(decorations);
    else cur.marks = ed.createDecorationsCollection(decorations);
  }, [m, mode, path, text, marks]);

  if (failed) return <div className="empty">Couldn't load the code viewer: {failed}</div>;
  return (
    <div className="monaco-wrap">
      <div className="monaco-host" ref={host} />
      {!m && <div className="empty monaco-loading">Loading viewer…</div>}
    </div>
  );
}
