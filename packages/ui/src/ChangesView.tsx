import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChangesScope, ChatChanges, FileChangeView } from "@agenters/shared";
import type { Api, ChatMessage } from "./api";
import { DiffView, HunkDiff, changesFromToolUse, diffStats, type FileChange } from "./diff";
import { clock, shortPath } from "./format";

const STATUS_LABEL: Record<FileChangeView["status"], string> = { added: "New", modified: "Edited", deleted: "Deleted" };

/**
 * What the chat changed in its project, as git sees it: since its latest turn started, or since its first.
 * Every file shows as a diff and can be undone. Outside git (or before the first checkpoint), the edits the
 * agent made with its edit tools, from the transcript.
 */
export function ChangesView({ api, sessionId, tick, busy }: { api: Api; sessionId: string; tick: number; busy?: boolean }) {
  const [scope, setScope] = useState<ChangesScope>("turn");
  const [data, setData] = useState<ChatChanges | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [undoing, setUndoing] = useState(false);

  const load = useCallback(() => {
    api.changes(sessionId, scope).then(
      (d) => {
        setData(d);
        setError(null);
        // A short list opens fully; a long one starts folded.
        if (d.available) setOpen((o) => (o.size ? o : new Set(d.files.length <= 4 ? d.files.map((f) => f.path) : [])));
      },
      (e: Error) => setError(e.message),
    );
  }, [api, sessionId, scope]);
  useEffect(load, [load, tick]);

  const undo = async (files: FileChangeView[]) => {
    if (!data?.available || !files.length) return;
    const one = files.length === 1 ? files[0]! : undefined;
    const what = one ? (one.status === "added" ? `Delete ${one.path}? This chat created it.` : `Put ${one.path} back the way it was at ${clock(data.since)}?`) : `Undo all ${files.length} file changes? Each file goes back the way it was at ${clock(data.since)}, and files this chat created are deleted.`;
    if (!confirm(`${what}\n\nEdits anyone made to ${one ? "it" : "them"} since then are lost too.`)) return;
    setUndoing(true);
    try {
      await api.undoChanges(sessionId, scope, files.map((f) => f.path));
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUndoing(false);
    }
  };

  const toggle = (p: string) => setOpen((o) => (o.has(p) ? (o.delete(p), new Set(o)) : new Set(o).add(p)));
  const total = data?.available ? data.files.reduce((a, f) => ({ add: a.add + f.add, del: a.del + f.del }), { add: 0, del: 0 }) : undefined;

  return (
    <div className="changes">
      <div className="changes-head">
        <div className="seg" role="tablist" aria-label="Compare with">
          {(["turn", "chat"] as const).map((s) => (
            <button key={s} role="tab" aria-selected={scope === s} className={scope === s ? "active" : ""} onClick={() => (setScope(s), setOpen(new Set()))}>
              {s === "turn" ? "Last turn" : "Whole chat"}
            </button>
          ))}
        </div>
        {data?.available && total && (
          <span className="changes-sum">
            {data.files.length + data.more} file{data.files.length + data.more === 1 ? "" : "s"} <span className="add">+{total.add}</span> <span className="del">−{total.del}</span>
            <span className="muted"> since {clock(data.since)}</span>
          </span>
        )}
        {data?.available && data.files.length > 0 && (
          <button className="ghost small danger" disabled={undoing || busy} title={busy ? "Wait for the turn to end" : "Put every file back the way it was"} onClick={() => undo(data.files)}>
            Undo all
          </button>
        )}
      </div>
      {error && <div className="chat-error">{error}</div>}
      {!data ? (
        <div className="empty">Loading…</div>
      ) : !data.available ? (
        <>
          <p className="note">{data.message}</p>
          <TranscriptEdits api={api} sessionId={sessionId} tick={tick} />
        </>
      ) : !data.files.length ? (
        <div className="empty">No files changed {scope === "turn" ? "in the last turn" : "in this chat"}.</div>
      ) : (
        <>
          {data.files.map((f) => {
            const isOpen = open.has(f.path);
            return (
              <section key={f.path} className="change-file">
                <div className="change-row">
                  <button className="change-head" onClick={() => toggle(f.path)} aria-expanded={isOpen}>
                    <span className="chev">{isOpen ? "▾" : "▸"}</span>
                    <span className={`change-status ${f.status}`}>{STATUS_LABEL[f.status]}</span>
                    <span className="mono file" title={f.path}>
                      {f.path}
                    </span>
                    <span className="tool-stats">
                      <span className="add">+{f.add}</span> <span className="del">−{f.del}</span>
                    </span>
                  </button>
                  <button className="ghost small" disabled={undoing || busy} title={busy ? "Wait for the turn to end" : f.status === "added" ? "Delete this new file" : "Put this file back the way it was"} onClick={() => undo([f])}>
                    Undo
                  </button>
                </div>
                {isOpen && (f.binary ? <p className="note change-item">Binary file: contents not shown.</p> : f.tooBig ? <p className="note change-item">Too big to show here.</p> : <HunkDiff before={f.before ?? ""} after={f.after ?? ""} />)}
              </section>
            );
          })}
          {data.more > 0 && <p className="note">…and {data.more} more files.</p>}
          <p className="note">Shows every change in the project folder, whoever made it. Files git ignores aren't tracked.</p>
        </>
      )}
    </div>
  );
}

/** Every file edit the agent made with its edit tools, grouped by file, from the transcript. */
function TranscriptEdits({ api, sessionId, tick }: { api: Api; sessionId: string; tick: number }) {
  const [msgs, setMsgs] = useState<ChatMessage[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    api.transcript(sessionId).then((m) => setMsgs(m ?? []), () => setMsgs([]));
  }, [api, sessionId, tick]);

  const byFile = useMemo(() => {
    const failed = new Set<string>();
    for (const m of msgs ?? []) for (const b of m.blocks) if (b.type === "tool_result" && b.isError) failed.add(b.toolUseId);
    const map = new Map<string, FileChange[]>();
    for (const m of msgs ?? [])
      for (const b of m.blocks)
        if (b.type === "tool_use" && !failed.has(b.id))
          for (const c of changesFromToolUse(b.id, b.name, b.input ?? {}, m.ts)) map.set(c.file, [...(map.get(c.file) ?? []), c]);
    return [...map.entries()];
  }, [msgs]);

  if (!msgs) return <div className="empty">Loading…</div>;
  if (!byFile.length) return <div className="empty">No file edits in this chat's transcript.</div>;
  return (
    <>
      <p className="note">
        Edits the agent made with its edit tools ({byFile.length} file{byFile.length === 1 ? "" : "s"}). Changes from shell commands and later manual edits aren't included.
      </p>
      {byFile.map(([file, list]) => {
        const s = list.reduce((a, c) => {
          const d = diffStats(c.before, c.after);
          return { add: a.add + d.add, del: a.del + d.del };
        }, { add: 0, del: 0 });
        const isOpen = open === file;
        return (
          <section key={file} className="change-file">
            <button className="change-head" onClick={() => setOpen(isOpen ? null : file)} aria-expanded={isOpen}>
              <span className="chev">{isOpen ? "▾" : "▸"}</span>
              <span className="mono file">{shortPath(file)}</span>
              <span className="tool-stats">
                <span className="add">+{s.add}</span> <span className="del">−{s.del}</span>
              </span>
              <span className="muted">{list.length} edit{list.length === 1 ? "" : "s"}</span>
            </button>
            {isOpen &&
              list.map((c) => (
                <div key={c.id} className="change-item">
                  <div className="change-meta">
                    {c.tool}
                    {c.whole ? " (whole file)" : ""} {c.ts ? `· ${clock(c.ts)}` : ""}
                  </div>
                  <DiffView before={c.before} after={c.after} />
                </div>
              ))}
          </section>
        );
      })}
    </>
  );
}
