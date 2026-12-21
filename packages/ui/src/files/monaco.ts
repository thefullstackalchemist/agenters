/** Monaco is ~4 MB: load it only when a file is first shown. */
type Setup = typeof import("./monaco-setup");
let loading: Promise<Setup> | undefined;

export function loadMonaco(): Promise<Setup> {
  loading ??= import("./monaco-setup").then((m) => (m.followTheme(), m));
  return loading;
}
