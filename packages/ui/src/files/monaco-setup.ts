/** Loaded on demand (see monaco.ts): Monaco, its editor worker, and a theme that follows the app's. */
import * as monaco from "virtual:monaco-core";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = { getWorker: () => new EditorWorker() };

const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
};

/** Light or dark like the app, on the app's surface colour so the editor doesn't look pasted in. */
function applyTheme() {
  const surface = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim();
  const colors: Record<string, string> = surface ? { "editor.background": surface, "editorGutter.background": surface, "minimap.background": surface } : {};
  monaco.editor.defineTheme("agenters", { base: isDark() ? "vs-dark" : "vs", inherit: true, rules: [], colors });
  monaco.editor.setTheme("agenters");
}

/** Once: theme now, and again whenever the app's theme (or the system's) changes. */
export function followTheme() {
  applyTheme();
  new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
}

export { monaco };
