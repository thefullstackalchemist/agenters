/** Line diff (LCS) for showing Edit / Write changes. Falls back to remove-all/add-all for huge inputs. */
export type DiffLine = { kind: "same" | "add" | "del"; text: string };

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  if (a.length * b.length > 4_000_000) return [...a.map((t) => ({ kind: "del" as const, text: t })), ...b.map((t) => ({ kind: "add" as const, text: t }))];
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) (out.push({ kind: "same", text: a[i]! }), i++, j++);
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ kind: "del", text: a[i++]! });
    else out.push({ kind: "add", text: b[j++]! });
  }
  while (i < n) out.push({ kind: "del", text: a[i++]! });
  while (j < m) out.push({ kind: "add", text: b[j++]! });
  return out;
}

/** One file change extracted from a tool call. */
export interface FileChange {
  id: string;
  tool: string;
  file: string;
  ts?: string;
  before: string;
  after: string;
  /** Write replaces the whole file; Edit changes a fragment. */
  whole: boolean;
}

/** Recognises Claude Code's Edit / Write / MultiEdit / NotebookEdit tool inputs. */
export function changesFromToolUse(id: string, name: string, input: Record<string, unknown>, ts?: string): FileChange[] {
  const file = String(input.file_path ?? input.notebook_path ?? "");
  if (!file) return [];
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  if (name === "Edit") return [{ id, tool: name, file, ts, before: s(input.old_string), after: s(input.new_string), whole: false }];
  if (name === "Write") return [{ id, tool: name, file, ts, before: "", after: s(input.content), whole: true }];
  if (name === "MultiEdit" && Array.isArray(input.edits))
    return (input.edits as Record<string, unknown>[]).map((e, i) => ({ id: `${id}:${i}`, tool: name, file, ts, before: s(e.old_string), after: s(e.new_string), whole: false }));
  if (name === "NotebookEdit") return [{ id, tool: name, file, ts, before: "", after: s(input.new_source), whole: false }];
  return [];
}

export function DiffView({ before, after, maxLines = 400 }: { before: string; after: string; maxLines?: number }) {
  const lines = diffLines(before, after);
  const shown = lines.slice(0, maxLines);
  return (
    <pre className="diff">
      {shown.map((l, i) => (
        <div key={i} className={`dl ${l.kind}`}>
          <span className="sign">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
          {l.text || " "}
        </div>
      ))}
      {lines.length > maxLines && <div className="dl more">… {lines.length - maxLines} more lines</div>}
    </pre>
  );
}

export function diffStats(before: string, after: string): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const l of diffLines(before, after)) l.kind === "add" ? add++ : l.kind === "del" ? del++ : 0;
  return { add, del };
}

/**
 * A whole file's diff the way git shows it: old and new line numbers, `context` lines around each change,
 * and the unchanged stretches between changes folded into one line.
 */
export function HunkDiff({ before, after, context = 3, maxLines = 2000 }: { before: string; after: string; context?: number; maxLines?: number }) {
  const lines = diffLines(before, after);
  const rows: ({ kind: DiffLine["kind"]; text: string; old?: number; now?: number } | { kind: "fold"; n: number })[] = [];
  let o = 0;
  let n = 0;
  const near = (i: number) => lines.slice(Math.max(0, i - context), i + context + 1).some((l) => l.kind !== "same");
  let folded = 0;
  lines.forEach((l, i) => {
    if (l.kind !== "del") n++;
    if (l.kind !== "add") o++;
    if (l.kind === "same" && !near(i)) return void folded++;
    if (folded) rows.push({ kind: "fold", n: folded }), (folded = 0);
    rows.push({ kind: l.kind, text: l.text, old: l.kind === "add" ? undefined : o, now: l.kind === "del" ? undefined : n });
  });
  if (folded) rows.push({ kind: "fold", n: folded });
  const shown = rows.slice(0, maxLines);
  return (
    <pre className="diff hunks">
      {shown.map((r, i) =>
        r.kind === "fold" ? (
          <div key={i} className="dl fold">
            ⋯ {r.n} unchanged line{r.n === 1 ? "" : "s"}
          </div>
        ) : (
          <div key={i} className={`dl ${r.kind}`}>
            <span className="ln">{r.old ?? ""}</span>
            <span className="ln">{r.now ?? ""}</span>
            <span className="sign">{r.kind === "add" ? "+" : r.kind === "del" ? "−" : " "}</span>
            {r.text || " "}
          </div>
        ),
      )}
      {rows.length > maxLines && <div className="dl more">… {rows.length - maxLines} more lines</div>}
    </pre>
  );
}
