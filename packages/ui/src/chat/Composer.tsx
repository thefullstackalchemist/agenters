import { useEffect, useRef, useState } from "react";
import { stored } from "../storage";
import type { ChatModeInfo, ChatModel } from "../api";
import { isImageFile, toAttachment, type ImageAttachment } from "../images";
import { SlashList, filterSlash, type SlashItem } from "./SlashMenu";

// Unsent text per chat, so switching chats or tabs doesn't lose a half-written prompt. Kept in memory
// and in localStorage (text only; attached images are kept in memory until the app reloads).
const drafts = new Map<string, { text: string; images: ImageAttachment[] }>();
const DRAFT_PREFIX = "agenters.draft.";
function loadDraft(key: string | undefined): { text: string; images: ImageAttachment[] } {
  if (!key) return { text: "", images: [] };
  const mem = drafts.get(key);
  if (mem) return mem;
  return { text: stored.get(DRAFT_PREFIX + key) ?? "", images: [] };
}
/** Put text into a composer's draft (e.g. a scout finding handed to a new chat). */
export function setDraft(key: string, text: string) {
  saveDraft(key, text, []);
}
function saveDraft(key: string | undefined, text: string, images: ImageAttachment[]) {
  if (!key) return;
  if (text || images.length) drafts.set(key, { text, images });
  else drafts.delete(key);
  stored.set(DRAFT_PREFIX + key, text || null);
}

export function Composer({
  busy,
  onSend,
  onStop,
  placeholder,
  autoFocus,
  slash,
  prefill,
  draftKey,
  mode,
  model,
  findFiles,
}: {
  busy: boolean;
  onSend: (t: string, images: ImageAttachment[]) => Promise<void>;
  onStop?: () => void;
  placeholder: string;
  autoFocus?: boolean;
  slash?: SlashItem[];
  prefill?: { text: string; n: number };
  /** Remember unsent text under this key (e.g. the session id). */
  draftKey?: string;
  /** The agent's modes and the current one. Shift+Tab cycles them, as in Claude Code's terminal. */
  mode?: { modes: ChatModeInfo[]; value: string; onChange: (id: string) => void };
  /** The models the agent offers, and the chat's model and effort (from the next message on). */
  model?: { models: ChatModel[]; value: string; effort?: string; onChange: (model: string, effort: string | undefined) => void };
  /** Files in the chat's folder matching a query, for "@" mentions. */
  findFiles?: (q: string) => Promise<string[]>;
}) {
  const [text, setText] = useState(() => loadDraft(draftKey).text);
  const [slashActive, setSlashActive] = useState(0);
  const [slashClosed, setSlashClosed] = useState(false);
  // "/" at the start of an empty message opens the command list; it filters as you type the name.
  const slashQuery = slash && !slashClosed && /^\/[^\s]*$/.test(text) ? text.slice(1) : null;
  const slashMatches = slashQuery !== null && slash ? filterSlash(slash, slashQuery) : [];
  useEffect(() => setSlashActive(0), [slashQuery]);
  useEffect(() => {
    if (!prefill) return;
    setText(prefill.text);
    setSlashClosed(true);
    ref.current?.focus();
  }, [prefill]);
  const pickSlash = (it: SlashItem) => {
    setText(`/${it.name} `);
    setSlashClosed(true);
    ref.current?.focus();
  };
  // "@" followed by a path fragment (at the caret) lists matching files in the chat's folder.
  const [caret, setCaret] = useState(0);
  const at = findFiles ? /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret)) : null;
  const atQuery = at ? at[1]! : null;
  const [files, setFiles] = useState<string[]>([]);
  const [fileActive, setFileActive] = useState(0);
  useEffect(() => {
    if (atQuery === null || !findFiles) return setFiles([]);
    let live = true;
    const t = window.setTimeout(() => void findFiles(atQuery).then((f) => live && (setFiles(f), setFileActive(0)), () => live && setFiles([])), 120);
    return () => ((live = false), window.clearTimeout(t));
  }, [atQuery, findFiles]);
  const pickFile = (f: string) => {
    const start = caret - (atQuery?.length ?? 0);
    const next = `${text.slice(0, start)}${f} ${text.slice(caret)}`;
    setText(next);
    setFiles([]);
    const pos = start + f.length + 1;
    requestAnimationFrame(() => (ref.current?.setSelectionRange(pos, pos), setCaret(pos), ref.current?.focus()));
  };
  const [images, setImages] = useState<ImageAttachment[]>(() => loadDraft(draftKey).images);
  useEffect(() => saveDraft(draftKey, text, images), [draftKey, text, images]);
  const [dragging, setDragging] = useState(false);
  const [imgError, setImgError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const addFiles = async (files: File[]) => {
    const imgs = files.filter(isImageFile);
    setImgError(files.length && !imgs.length ? "Only images can be attached." : null);
    for (const f of imgs) {
      try {
        const a = await toAttachment(f);
        setImages((list) => (list.length >= 8 ? (setImgError("Up to 8 images per message."), list) : [...list, a]));
      } catch (e) {
        setImgError((e as Error).message);
      }
    }
    ref.current?.focus();
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);
  const submit = async () => {
    const t = text.trim();
    if (!t && !images.length) return;
    const imgs = images;
    setText("");
    setImages([]);
    setImgError(null);
    try {
      await onSend(t, imgs);
    } catch {
      setText(t); // keep what they typed
      setImages(imgs);
    }
  };
  return (
    <form
      className={`composer ${dragging ? "dragging" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      {slashQuery !== null && (
        <div className="slash-pop composer-slash">
          <SlashList items={slashMatches} active={slashActive} onPick={pickSlash} onHover={setSlashActive} />
        </div>
      )}
      {atQuery !== null && files.length > 0 && (
        <div className="slash-pop composer-slash">
          <ul className="slash-list" role="listbox" aria-label="Files">
            {files.map((f, i) => (
              <li key={f}>
                <button type="button" role="option" aria-selected={i === fileActive} className={`slash-item ${i === fileActive ? "active" : ""}`} onMouseDown={(e) => (e.preventDefault(), pickFile(f))} onMouseEnter={() => setFileActive(i)}>
                  <span className="slash-name">@{f}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {(images.length > 0 || imgError) && (
        <div className="attachments">
          {images.map((img) => (
            <div key={img.id} className="thumb" title={img.name}>
              <img src={img.preview} alt={img.name} />
              <button type="button" aria-label={`Remove ${img.name}`} onClick={() => setImages((l) => l.filter((x) => x.id !== img.id))}>
                ×
              </button>
            </div>
          ))}
          {imgError && <span className="attach-error">{imgError}</span>}
        </div>
      )}
      <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(e) => (void addFiles([...(e.target.files ?? [])]), (e.target.value = ""))} />
      <button type="button" className="attach" onClick={() => picker.current?.click()} title="Attach images (or drop / paste them)">
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M14.5 9.5l-5.3 5.3a3.2 3.2 0 01-4.5-4.5l5.8-5.8a2.1 2.1 0 013 3l-5.6 5.6a1 1 0 01-1.5-1.5l5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <textarea
        ref={ref}
        autoFocus={autoFocus}
        rows={1}
        value={text}
        placeholder={placeholder}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onChange={(e) => {
          setText(e.target.value);
          setCaret(e.target.selectionStart);
          if (!e.target.value.startsWith("/")) setSlashClosed(false);
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.files].filter(isImageFile);
          if (files.length) {
            e.preventDefault();
            void addFiles(files);
          }
        }}
        onKeyDown={(e) => {
          if (atQuery !== null && files.length) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const d = e.key === "ArrowDown" ? 1 : -1;
              setFileActive((n) => (n + d + files.length) % files.length);
              return;
            }
            if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
              e.preventDefault();
              pickFile(files[fileActive]!);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setFiles([]);
              return;
            }
          }
          if (slashQuery !== null && slashMatches.length) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const d = e.key === "ArrowDown" ? 1 : -1;
              setSlashActive((n) => (n + d + slashMatches.length) % slashMatches.length);
              return;
            }
            if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && slashMatches[slashActive] && `/${slashMatches[slashActive].name}` !== text)) {
              e.preventDefault();
              pickSlash(slashMatches[slashActive]);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setSlashClosed(true);
              return;
            }
          }
          if (e.key === "Tab" && e.shiftKey && mode && mode.modes.length > 1) {
            e.preventDefault();
            const i = mode.modes.findIndex((m) => m.id === mode.value);
            mode.onChange(mode.modes[(i + 1) % mode.modes.length]!.id);
            return;
          }
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
        aria-label="Message"
      />
      {model && model.models.length > 1 && <ModelPicker {...model} />}
      {mode && mode.modes.length > 1 && <ModePicker {...mode} />}
      {busy && onStop ? (
        <button type="button" className="stop" onClick={onStop} title="Stop the current turn">
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <rect x="5" y="5" width="10" height="10" rx="2" fill="currentColor" />
          </svg>
        </button>
      ) : null}
      <button type="submit" className="send" disabled={!text.trim() && !images.length} title="Send (Enter)">
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 16V4M5 9l5-5 5 5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </form>
  );
}

/** The chat's mode, as a compact select next to Send. */
function ModePicker({ modes, value, onChange }: { modes: ChatModeInfo[]; value: string; onChange: (id: string) => void }) {
  const current = modes.find((m) => m.id === value) ?? modes[0]!;
  return (
    <label className={`mode-pick mode-${current.id}`} title={`${current.description} Shift+Tab switches modes.`}>
      <span className="sr-only">Mode</span>
      <select value={current.id} onChange={(e) => onChange(e.target.value)}>
        {modes.map((m) => (
          <option key={m.id} value={m.id} title={m.description}>
            {m.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The chat's model, and its reasoning effort when the model has a choice. Applies from the next message. */
function ModelPicker({ models, value, effort, onChange }: { models: ChatModel[]; value: string; effort?: string; onChange: (model: string, effort: string | undefined) => void }) {
  const current = models.find((m) => m.id === value) ?? models[0]!;
  const efforts = current.efforts ?? [];
  return (
    <span className="model-pick" title={`${current.label}${current.description ? `: ${current.description}` : ""} (applies from your next message)`}>
      <label>
        <span className="sr-only">Model</span>
        <select value={current.id} onChange={(e) => { const m = models.find((x) => x.id === e.target.value)!; onChange(m.id, m.efforts?.includes(effort ?? "") ? effort : m.defaultEffort); }}>
          {models.map((m) => (
            <option key={m.id} value={m.id} title={m.description}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      {efforts.length > 0 && (
        <label title="Reasoning effort: how hard the model thinks before answering">
          <span className="sr-only">Effort</span>
          <select value={effort ?? current.defaultEffort ?? ""} onChange={(e) => onChange(current.id, e.target.value || undefined)}>
            {!current.defaultEffort && <option value="">Effort: default</option>}
            {efforts.map((x) => (
              <option key={x} value={x}>
                {x === "xhigh" ? "Extra high" : x[0]!.toUpperCase() + x.slice(1)}
              </option>
            ))}
          </select>
        </label>
      )}
    </span>
  );
}
