import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { timeAgo, type DirEntry, type FileContent, type GitBranch, type GitCommit, type GitCommitDetail, type GitFileState, type GitStatusInfo } from "@agenters/shared";
import type { Api } from "../api";
import { MonacoView } from "./MonacoView";
import { STATE_LABEL, baseName, formatBytes, gutterMarks, inFolder, parentsOf, rowState, touches } from "./model";

type Mode = "files" | "changes" | "history";

/** What's open on the right: a file now, a file at a commit, or a change to a file. */
type Open =
  | { kind: "file"; path: string; ref?: string }
  /** `base`: a commit-ish, "" for nothing (a root commit's parent), or "chat": how the file was when this chat started. */
  | { kind: "diff"; path: string; from?: string; base: string; head?: string; title: string };

/** Kept per chat while the app runs, so switching tabs doesn't lose your place. */
const memory = new Map<string, { mode: Mode; expanded: string[]; open: Open | null; commit?: string; branch?: string }>();

/**
 * A chat's working folder: the tree with git's marks and what this chat changed, the working-tree changes,
 * and the history, with Monaco showing files and diffs. Read-only.
 */
export function FilesTab({ api, sessionId, tick }: { api: Api; sessionId: string; tick: number }) {
  const saved = memory.get(sessionId);
  const [mode, setMode] = useState<Mode>(saved?.mode ?? "files");
  const [expanded, setExpanded] = useState<Set<string>>(new Set(saved?.expanded ?? []));
  const [open, setOpen] = useState<Open | null>(saved?.open ?? null);
  const [commit, setCommit] = useState<string | undefined>(saved?.commit);
  const [branch, setBranch] = useState<string | undefined>(saved?.branch);
  const [dirs, setDirs] = useState<Map<string, DirEntry[]>>(new Map());
  const [status, setStatus] = useState<GitStatusInfo | null>(null);
  const [chatChanged, setChatChanged] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [found, setFound] = useState<string[] | null>(null);

  useEffect(() => void memory.set(sessionId, { mode, expanded: [...expanded], open, commit, branch }), [sessionId, mode, expanded, open, commit, branch]);

  const loadDir = useCallback(
    (dir: string) =>
      api.explorerDir(sessionId, dir).then(
        (l) => setDirs((m) => new Map(m).set(dir, l.entries)),
        (e: Error) => (dir ? setDirs((m) => new Map(m).set(dir, [])) : setError(e.message)),
      ),
    [api, sessionId],
  );

  const refresh = useCallback(() => {
    void loadDir("");
    for (const d of expanded) void loadDir(d);
    api.explorerStatus(sessionId).then(setStatus, () => setStatus(null));
    api.changes(sessionId, "chat", true).then(
      (c) => setChatChanged(new Set(c.available ? c.files.map((f) => f.path) : [])),
      () => setChatChanged(new Set()),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, sessionId, loadDir]);

  // Agents edit files while you look: refresh on the chat's events, at most every 2s.
  const last = useRef(0);
  useEffect(() => {
    const wait = Math.max(0, 2000 - (Date.now() - last.current));
    const t = window.setTimeout(() => ((last.current = Date.now()), refresh()), last.current ? wait : 0);
    return () => window.clearTimeout(t);
  }, [refresh, tick]);

  const changedHere = useMemo(() => new Set(inFolder([...chatChanged], status)), [chatChanged, status]);
  const files = status?.files ?? {};

  const toggle = (dir: string) => {
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(dir)) n.delete(dir);
      else {
        n.add(dir);
        if (!dirs.has(dir)) void loadDir(dir);
      }
      return n;
    });
  };

  /** Open a file in the tree (from search, a change, a commit): unfold its folders and show it. */
  const reveal = (path: string, kind: "file" | "dir" = "file") => {
    const ps = kind === "dir" ? [...parentsOf(path), path] : parentsOf(path);
    setExpanded((s) => new Set([...s, ...ps]));
    for (const p of ps) if (!dirs.has(p)) void loadDir(p);
    if (kind === "file") setOpen({ kind: "file", path });
  };

  // Typing in the filter searches the whole folder (same matcher as "@" in the composer).
  useEffect(() => {
    const q = filter.trim();
    if (!q) return setFound(null);
    const t = window.setTimeout(() => api.files(sessionId, q).then(setFound, () => setFound([])), 120);
    return () => window.clearTimeout(t);
  }, [api, sessionId, filter]);

  if (error) return <div className="empty">Couldn't open this chat's folder: {error}</div>;
  const changeCount = Object.keys(files).length;

  return (
    <div className="files">
      <aside className="files-side">
        <div className="files-modes" role="tablist" aria-label="Show">
          {(["files", "changes", "history"] as Mode[]).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)} disabled={m !== "files" && status?.repo === false}>
              {m === "files" ? "Files" : m === "changes" ? "Changes" : "History"}
              {m === "changes" && changeCount > 0 && <span className="files-count">{changeCount}</span>}
            </button>
          ))}
        </div>
        {status?.repo && <BranchLine status={status} />}
        {mode === "files" && (
          <>
            <input className="files-filter" type="search" placeholder="Find a file…" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find a file" />
            <div className="files-tree" role="tree" aria-label="Files">
              {found ? (
                found.length ? (
                  found.map((p) => (
                    <button key={p} role="treeitem" className={`tree-row ${open?.path === p ? "sel" : ""}`} style={{ paddingLeft: "0.5rem" }} onClick={() => (setFilter(""), p.endsWith("/") ? reveal(p.slice(0, -1), "dir") : reveal(p))}>
                      <span className="tree-name">{baseName(p.replace(/\/$/, "")) || p}</span>
                      <span className="tree-dir">{p.includes("/") ? p.slice(0, p.replace(/\/$/, "").lastIndexOf("/")) : ""}</span>
                    </button>
                  ))
                ) : (
                  <div className="empty small">No matching files.</div>
                )
              ) : (
                <Tree dir="" depth={0} dirs={dirs} expanded={expanded} toggle={toggle} files={files} chat={changedHere} open={open} onOpen={(p) => setOpen({ kind: "file", path: p })} />
              )}
            </div>
          </>
        )}
        {mode === "changes" && <ChangesList files={files} renamed={status?.renamedFrom ?? {}} chat={changedHere} open={open} onOpen={setOpen} />}
        {mode === "history" && <History api={api} sessionId={sessionId} tick={tick} branch={branch} setBranch={setBranch} commit={commit} setCommit={setCommit} open={open} onOpen={setOpen} />}
      </aside>
      <section className="files-main">{open ? <Viewer api={api} sessionId={sessionId} prefix={status?.prefix ?? ""} open={open} tick={tick} state={open.kind === "file" && !open.ref ? files[open.path] : undefined} chat={changedHere.has(open.path)} onShow={setOpen} onReveal={reveal} /> : <Placeholder repo={status?.repo} />}</section>
    </div>
  );
}

function BranchLine({ status }: { status: GitStatusInfo }) {
  return (
    <div className="files-branch" title={status.upstream ? `Tracking ${status.upstream}` : "No upstream branch"}>
      <span aria-hidden="true">⎇</span> <span className="files-branch-name">{status.branch ?? "detached HEAD"}</span>
      {!!status.ahead && <span title={`${status.ahead} commit(s) not pushed`}>↑{status.ahead}</span>}
      {!!status.behind && <span title={`${status.behind} commit(s) to pull`}>↓{status.behind}</span>}
    </div>
  );
}

function Mark({ state }: { state: GitFileState | "•" | undefined }) {
  if (!state) return null;
  return (
    <span className={`git-mark s-${state === "?" ? "u" : state === "•" ? "dot" : state === "U" ? "c" : state.toLowerCase()}`} title={state === "•" ? "Changes inside" : STATE_LABEL[state]}>
      {state === "•" ? "•" : state === "?" ? "U" : state === "U" ? "!" : state}
    </span>
  );
}

const ChatDot = () => <span className="chat-dot" title="Changed by this chat" aria-label="changed by this chat" />;

function Tree(props: {
  dir: string;
  depth: number;
  dirs: Map<string, DirEntry[]>;
  expanded: Set<string>;
  toggle: (d: string) => void;
  files: Record<string, GitFileState>;
  chat: Set<string>;
  open: Open | null;
  onOpen: (p: string) => void;
}) {
  const { dir, depth, dirs, expanded, toggle, files, chat, open, onOpen } = props;
  const entries = dirs.get(dir);
  if (!entries) return <div className="tree-loading" style={{ paddingLeft: `${0.5 + depth * 0.875}rem` }}>…</div>;
  if (!entries.length && !depth) return <div className="empty small">Empty folder.</div>;
  return (
    <>
      {entries.map((e) => {
        const isOpen = e.kind === "dir" && expanded.has(e.path);
        const state = rowState(e.path, e.kind, files);
        return (
          <div key={e.path} role="none">
            <button
              role="treeitem"
              aria-expanded={e.kind === "dir" ? isOpen : undefined}
              aria-selected={open?.path === e.path}
              className={`tree-row ${e.kind} ${e.ignored ? "ignored" : ""} ${open?.path === e.path ? "sel" : ""} ${state ? `st-${state === "?" ? "u" : state === "•" ? "dot" : state === "U" ? "c" : state.toLowerCase()}` : ""}`}
              style={{ paddingLeft: `${0.5 + depth * 0.875}rem` }}
              onClick={() => (e.kind === "dir" ? toggle(e.path) : onOpen(e.path))}
              title={e.path + (e.link ? " (link)" : "") + (e.size !== undefined ? ` · ${formatBytes(e.size)}` : "")}
            >
              <span className="tree-chev" aria-hidden="true">
                {e.kind === "dir" ? (isOpen ? "▾" : "▸") : ""}
              </span>
              <span className="tree-name">{e.name}</span>
              {touches(e.path, e.kind, chat) && <ChatDot />}
              <Mark state={state} />
            </button>
            {isOpen && <Tree {...props} dir={e.path} depth={depth + 1} />}
          </div>
        );
      })}
    </>
  );
}

function ChangesList({ files, renamed, chat, open, onOpen }: { files: Record<string, GitFileState>; renamed: Record<string, string>; chat: Set<string>; open: Open | null; onOpen: (o: Open) => void }) {
  const paths = Object.keys(files).sort();
  if (!paths.length) return <div className="empty small files-pad">No uncommitted changes.</div>;
  return (
    <div className="files-tree" role="list">
      {paths.map((p) => {
        const s = files[p]!;
        const dir = p.endsWith("/");
        return (
          <button
            key={p}
            role="listitem"
            className={`tree-row ${open?.path === p ? "sel" : ""}`}
            disabled={dir}
            title={dir ? "A new folder: open it in Files" : `${STATE_LABEL[s]}: ${p}`}
            onClick={() => onOpen({ kind: "diff", path: p, from: renamed[p], base: "HEAD", title: "Uncommitted changes" })}
          >
            <span className="tree-name">{baseName(p.replace(/\/$/, ""))}</span>
            <span className="tree-dir">{p.includes("/") ? p.slice(0, p.replace(/\/$/, "").lastIndexOf("/")) : ""}</span>
            {chat.has(p) && <ChatDot />}
            <Mark state={s} />
          </button>
        );
      })}
    </div>
  );
}

function History(props: { api: Api; sessionId: string; tick: number; branch?: string; setBranch: (b?: string) => void; commit?: string; setCommit: (c?: string) => void; open: Open | null; onOpen: (o: Open) => void }) {
  const { api, sessionId, tick, branch, setBranch, commit, setCommit, open, onOpen } = props;
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [commits, setCommits] = useState<GitCommit[] | null>(null);
  const [more, setMore] = useState(true);
  const [detail, setDetail] = useState<GitCommitDetail | null>(null);
  const PAGE = 100;
  const all = branch === "*";

  useEffect(() => void api.explorerBranches(sessionId).then(setBranches, () => setBranches([])), [api, sessionId, tick]);
  useEffect(() => {
    api.explorerLog(sessionId, { ref: all ? undefined : branch, all, limit: PAGE }).then(
      (c) => (setCommits(c), setMore(c.length === PAGE)),
      () => setCommits([]),
    );
  }, [api, sessionId, branch, all, tick]);
  useEffect(() => {
    if (!commit) return setDetail(null);
    api.explorerCommit(sessionId, commit).then(setDetail, () => setDetail(null));
  }, [api, sessionId, commit]);

  const loadMore = () =>
    commits &&
    api.explorerLog(sessionId, { ref: all ? undefined : branch, all, limit: PAGE, skip: commits.length }).then((c) => (setCommits([...commits, ...c]), setMore(c.length === PAGE)));

  return (
    <>
      <select className="files-filter" value={branch ?? ""} onChange={(e) => (setBranch(e.target.value || undefined), setCommit(undefined))} aria-label="Branch">
        <option value="">Current branch</option>
        <option value="*">All branches</option>
        {branches.map((b) => (
          <option key={b.name} value={b.short}>
            {b.remote ? "↗ " : ""}
            {b.short}
            {b.current ? " (current)" : ""}
          </option>
        ))}
      </select>
      <div className="files-tree history" role="list">
        {!commits ? (
          <div className="empty small">Loading…</div>
        ) : !commits.length ? (
          <div className="empty small files-pad">No commits yet.</div>
        ) : (
          commits.map((c) => (
            <div key={c.sha} role="listitem" className={`commit ${commit === c.sha ? "open" : ""}`}>
              <button className="commit-row" onClick={() => setCommit(commit === c.sha ? undefined : c.sha)} aria-expanded={commit === c.sha} title={`${c.sha}\n${c.author} · ${new Date(c.date).toLocaleString()}`}>
                <span className="commit-subject">{c.subject}</span>
                <span className="commit-meta">
                  <code>{c.short}</code> {c.author} · {timeAgo(c.date)}
                  {c.refs.map((r) => (
                    <span key={r} className={`commit-ref ${r.startsWith("HEAD") ? "head" : r.startsWith("tag:") ? "tag" : ""}`}>
                      {r.replace(/^HEAD -> /, "")}
                    </span>
                  ))}
                </span>
              </button>
              {commit === c.sha && detail?.sha === c.sha && (
                <div className="commit-files">
                  {detail.body && <p className="commit-body">{detail.body}</p>}
                  {!detail.files.length && <div className="empty small">No changes inside this folder.</div>}
                  {detail.files.map((f) => (
                    <button
                      key={f.path}
                      className={`tree-row ${open?.kind === "diff" && open.head === c.sha && open.path === f.path ? "sel" : ""}`}
                      onClick={() => onOpen({ kind: "diff", path: f.path, from: f.from, base: c.parents[0] ?? "", head: c.sha, title: `${c.short} · ${c.subject}` })}
                      title={f.from ? `${f.from} → ${f.path}` : f.path}
                    >
                      <span className="tree-name">{baseName(f.path)}</span>
                      <span className="tree-dir">{f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""}</span>
                      <Mark state={f.state} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
        {commits && more && (
          <button className="ghost small files-more" onClick={() => void loadMore()}>
            Load older commits
          </button>
        )}
      </div>
    </>
  );
}

function Placeholder({ repo }: { repo?: boolean }) {
  return (
    <div className="files-placeholder">
      <p>Pick a file to read it.</p>
      <p className="muted small">
        {repo === false ? "This folder isn't a git repository, so there's no history to show." : "Changes shows what's not committed yet, History every commit. A dot marks files this chat changed."}
      </p>
    </div>
  );
}

const EMPTY: FileContent = { path: "", size: 0, content: "" };

/** How a file looked when this chat started (from the Changes data); undefined if it can't tell. */
async function chatBefore(api: Api, sessionId: string, repoPath: string): Promise<FileContent | undefined> {
  const c = await api.changes(sessionId, "chat").catch(() => null);
  const f = c?.available ? c.files.find((x) => x.path === repoPath) : undefined;
  if (!f || f.binary || f.tooBig) return undefined;
  return { path: repoPath, size: 0, content: f.status === "added" ? "" : (f.before ?? "") };
}

type Base = "chat" | "head";
const BASE_LABEL: Record<Base, string> = { chat: "Since this chat started", head: "Since last commit" };

/** The right side: a file (now or at a commit) or a diff, with what can't be shown explained. */
function Viewer({ api, sessionId, prefix, open, tick, state, chat, onShow, onReveal }: { api: Api; sessionId: string; prefix: string; open: Open; tick: number; state?: GitFileState; chat: boolean; onShow: (o: Open) => void; onReveal: (p: string) => void }) {
  const [a, setA] = useState<FileContent | null>(null);
  const [b, setB] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [split, setSplit] = useState(true);
  const live = open.kind === "file" ? !open.ref : !open.head; // reads the file on disk: follow edits
  const key = JSON.stringify(open);

  useEffect(() => {
    let on = true;
    setError(null);
    const read = (path: string, ref?: string) => (ref === "" ? Promise.resolve({ ...EMPTY, path, missing: true }) : api.explorerFile(sessionId, path, ref));
    const before = (o: Extract<Open, { kind: "diff" }>) =>
      o.base === "chat" ? chatBefore(api, sessionId, prefix + o.path).then((f) => f ?? { ...EMPTY, path: o.path, missing: true }) : read(o.from ?? o.path, o.base);
    const jobs = open.kind === "file" ? [read(open.path, open.ref)] : [before(open), read(open.path, open.head)];
    Promise.all(jobs).then(
      ([x, y]) => on && (open.kind === "file" ? (setA(null), setB(x!)) : (setA(x!), setB(y!))),
      (e: Error) => on && setError(e.message),
    );
    return () => void (on = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, sessionId, key, live ? tick : 0]);

  // A file on disk: mark the lines that changed since this chat started, or since the last commit.
  const bases: Base[] = open.kind === "file" && !open.ref ? [...(chat ? (["chat"] as const) : []), ...(state === "M" || state === "R" ? (["head"] as const) : [])] : [];
  const [pick, setPick] = useState<Base | null>(null);
  const base = pick && bases.includes(pick) ? pick : bases[0];
  const [baseText, setBaseText] = useState<string | undefined>();
  useEffect(() => {
    let on = true;
    setBaseText(undefined);
    if (!base) return;
    (base === "chat" ? chatBefore(api, sessionId, prefix + open.path) : api.explorerFile(sessionId, open.path, "HEAD")).then(
      (f) => on && setBaseText(f && !f.missing && f.content !== undefined ? f.content : undefined),
      () => {},
    );
    return () => void (on = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, sessionId, prefix, key, base, tick]);
  const marks = useMemo(() => (baseText !== undefined && b?.content !== undefined && open.kind === "file" ? gutterMarks(baseText, b.content) : undefined), [baseText, b, open.kind]);
  const counts = marks && { add: marks.filter((g) => g.kind === "add").length, mod: marks.filter((g) => g.kind === "mod").length, del: marks.filter((g) => g.kind === "del").length };

  const unshowable = (f: FileContent | null) => (f?.binary ? "binary" : f?.tooLarge ? `too large (${formatBytes(f.size)})` : null);
  const why = unshowable(b) ?? unshowable(a);


  return (
    <div className="viewer">
      <header className="viewer-head">
        <div className="viewer-path" title={open.path}>
          {open.path.split("/").map((p, i, all) => (
            <span key={i} className={i === all.length - 1 ? "leaf" : ""}>
              {p}
              {i < all.length - 1 && <span className="sep">/</span>}
            </span>
          ))}
        </div>
        <div className="viewer-tags">
          {open.kind === "diff" && <span className="viewer-tag">{open.title}</span>}
          {open.kind === "file" && open.ref && <span className="viewer-tag">at {open.ref.slice(0, 8)}</span>}
          {state && <span className={`viewer-tag st`}>{STATE_LABEL[state]}</span>}
          {chat && (
            <span className="viewer-tag by-chat">
              <ChatDot /> Changed by this chat
            </span>
          )}
          {b && !why && b.content !== undefined && <span className="muted small">{formatBytes(b.size)}</span>}
        </div>
        <div className="viewer-actions">
          {bases.length > 1 && (
            <span className="viewer-base" role="group" aria-label="Mark changes">
              {bases.map((x) => (
                <button key={x} className={base === x ? "on" : ""} aria-pressed={base === x} onClick={() => setPick(x)}>
                  {x === "chat" ? "This chat" : "Last commit"}
                </button>
              ))}
            </span>
          )}
          {counts && (counts.add || counts.mod || counts.del) ? (
            <span className="viewer-counts" title={`${BASE_LABEL[base!]}: lines added, modified and places lines were removed`}>
              {!!counts.add && <span className="a">+{counts.add}</span>}
              {!!counts.mod && <span className="m">~{counts.mod}</span>}
              {!!counts.del && <span className="d">−{counts.del}</span>}
            </span>
          ) : null}
          {base && (
            <button className="ghost small" onClick={() => onShow({ kind: "diff", path: open.path, base: base === "chat" ? "chat" : "HEAD", title: BASE_LABEL[base] })}>
              Show diff
            </button>
          )}
          {open.kind === "diff" && (
            <>
              <button className="ghost small" onClick={() => setSplit(!split)} title="Switch between side by side and inline">
                {split ? "Inline" : "Side by side"}
              </button>
              {!b?.missing && (
                <button className="ghost small" onClick={() => (open.head ? onShow({ kind: "file", path: open.path, ref: open.head }) : onReveal(open.path))}>
                  Open file
                </button>
              )}
            </>
          )}
        </div>
      </header>
      {error ? (
        <div className="empty">Couldn't read it: {error}</div>
      ) : !b ? (
        <div className="empty">Loading…</div>
      ) : why ? (
        <div className="empty">This file is {why}, so it isn't shown.</div>
      ) : open.kind === "file" ? (
        b.missing ? (
          <div className="empty">This file isn't there anymore.</div>
        ) : (
          <MonacoView path={open.path} text={b.content ?? ""} marks={marks} />
        )
      ) : (
        <MonacoView path={open.path} diff={{ before: a?.content ?? "", after: b.content ?? "" }} sideBySide={split} />
      )}
    </div>
  );
}
