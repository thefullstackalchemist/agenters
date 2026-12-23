import { useCallback, useEffect, useState } from "react";
import type { KeyInfo } from "@agenters/shared";
import type { Api } from "./api";
import { timeAgo } from "./format";

const ENV_RE = /^[A-Z_][A-Z0-9_]*$/;

/** Suggest a variable name from a key's name: "Stripe test" → STRIPE_TEST_KEY. */
function envFrom(name: string): string {
  const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "_$1");
  return base ? (/(KEY|TOKEN|SECRET)$/.test(base) ? base : `${base}_KEY`) : "";
}

/** Keys you keep in Agenters: values in the macOS keychain; shared ones reach the agents Agenters starts. */
export function KeysView({ api }: { api: Api }) {
  const [keys, setKeys] = useState<KeyInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<KeyInfo | "new" | null>(null);
  const load = useCallback(() => api.keys().then(setKeys, (e: Error) => setError(e.message)), [api]);
  useEffect(() => void load(), [load]);

  const toggle = async (k: KeyInfo) => {
    setError(null);
    await api.saveKey({ id: k.id, shared: !k.shared }).then(load, (e: Error) => setError(e.message));
  };
  const remove = async (k: KeyInfo) => {
    if (!confirm(`Delete “${k.name}”? Its value is removed from the keychain.`)) return;
    await api.deleteKey(k.id).then(load, (e: Error) => setError(e.message));
  };

  return (
    <article className="detail keys-view">
      <h1>Keys</h1>
      <p className="note">
        API keys and tokens for your agents. Values are kept in the macOS Keychain, never in a file and never shown again. Turn on <strong>Give to agents</strong> and every chat Agenters starts (Puppetmaster's
        agents too) gets the key as an environment variable. Chats started in a terminal don't: start them from Agenters to use these keys. Scouts never get them.
      </p>
      {error && <div className="chat-error">{error}</div>}
      <div className="keys-list">
        {keys?.map((k) => (
          <div key={k.id} className="key-row">
            <div className="key-main">
              <div className="key-name">
                {k.name} <span className="key-hint mono">•••• {k.hint}</span>
              </div>
              <div className="key-meta">
                {k.env ? <code>{k.env}</code> : <span className="muted">no variable</span>}
                {k.note && <span> · {k.note}</span>}
                <span className="muted"> · changed {timeAgo(k.updatedAt)}</span>
              </div>
            </div>
            <label className="key-share" title={k.env ? `Agents get it as ${k.env}` : "Pick a variable name first (Edit)"}>
              <input type="checkbox" checked={k.shared} disabled={!k.env} onChange={() => void toggle(k)} />
              Give to agents
            </label>
            <button onClick={() => setEditing(k)}>Edit</button>
            <button className="ghost danger" onClick={() => void remove(k)}>
              Delete
            </button>
          </div>
        ))}
        {keys && !keys.length && <div className="empty">No keys yet.</div>}
      </div>
      {editing ? (
        <KeyForm
          api={api}
          k={editing === "new" ? undefined : editing}
          onDone={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : (
        <button className="primary" onClick={() => setEditing("new")}>
          + Add a key
        </button>
      )}
    </article>
  );
}

function KeyForm({ api, k, onDone }: { api: Api; k?: KeyInfo; onDone: () => void }) {
  const [name, setName] = useState(k?.name ?? "");
  const [env, setEnv] = useState(k?.env ?? "");
  const [envTouched, setEnvTouched] = useState(!!k?.env);
  const [value, setValue] = useState("");
  const [note, setNote] = useState(k?.note ?? "");
  const [shared, setShared] = useState(k?.shared ?? true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const envName = envTouched ? env : envFrom(name);
  const badEnv = !!envName && !ENV_RE.test(envName);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.saveKey({ id: k?.id, name, env: envName, shared: shared && !!envName, note, value: value || undefined });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="card key-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h2>{k ? `Edit ${k.name}` : "Add a key"}</h2>
      <label className="field">
        <span>Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Stripe test" autoFocus={!k} />
      </label>
      <label className="field">
        <span>{k ? "New value (leave empty to keep the current one)" : "Value"}</span>
        <input className="mono" type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} placeholder={k ? `•••• ${k.hint}` : "sk_…"} />
      </label>
      <label className="field">
        <span>Environment variable</span>
        <input
          className="mono"
          value={envName}
          onChange={(e) => {
            setEnvTouched(true);
            setEnv(e.target.value.toUpperCase());
          }}
          placeholder="STRIPE_API_KEY"
        />
      </label>
      {badEnv && <div className="banner warn small">Use capital letters, digits and _ (e.g. STRIPE_API_KEY).</div>}
      <label className="field">
        <span>Note (optional)</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What it's for" />
      </label>
      <label className="check">
        <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />
        <span>
          <strong>Give to agents.</strong> Chats Agenters starts get it as <code>{envName || "…"}</code>.
        </span>
      </label>
      {error && <div className="chat-error">{error}</div>}
      <div className="row">
        <button className="primary" disabled={busy || !name.trim() || (!k && !value) || badEnv}>
          {busy ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
