import { useEffect, useState } from "react";
import { PROVIDER_DEFAULTS } from "@agenters/shared";
import type { Api, ProviderKind, ProviderSettings, ProviderTest } from "./api";
import { ConnectionsCard } from "./ConnectionsCard";
import { McpCard } from "./McpCard";
import { VariantsCard } from "./Variants";

/** Settings: the harness model provider, MCP servers, connections and variants. */
export function SettingsView({ api }: { api: Api }) {
  const [saved, setSaved] = useState<ProviderSettings | null | undefined>();
  const [store, setStore] = useState<"keychain" | "file">("keychain");
  useEffect(() => {
    api.settings().then((s) => (setSaved(s.provider), setStore(s.secretStore)), () => setSaved(null));
  }, [api]);

  return (
    <article className="detail settings">
      <h1>Settings</h1>
      <section className="card">
        <h2>Harness model</h2>
        <p className="note">
          The model that orchestrates Agenters' automation: it reads events (PR comments, failed pipelines, scout findings) and decides which agent to hand work to. It never writes code itself; your coding agent does.
        </p>
        {saved === undefined ? <div className="empty">Loading…</div> : <ProviderForm api={api} saved={saved} store={store} onSaved={setSaved} />}
      </section>
      <McpCard api={api} />
      <ConnectionsCard api={api} />
      <VariantsCard api={api} />
    </article>
  );
}

function ProviderForm({ api, saved, store, onSaved }: { api: Api; saved: ProviderSettings | null; store: "keychain" | "file"; onSaved: (p: ProviderSettings | null) => void }) {
  const [kind, setKind] = useState<ProviderKind>(saved?.kind ?? "ollama");
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? PROVIDER_DEFAULTS[saved?.kind ?? "ollama"].baseUrl);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(saved?.model ?? "");
  const [consent, setConsent] = useState(saved?.kind === "openrouter");
  const [test, setTest] = useState<ProviderTest | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const meta = PROVIDER_DEFAULTS[kind];
  const hasKey = saved?.kind === kind && saved.hasKey;

  function pick(k: ProviderKind) {
    setKind(k);
    setBaseUrl(saved?.kind === k ? saved.baseUrl : PROVIDER_DEFAULTS[k].baseUrl);
    setModel(saved?.kind === k ? saved.model : "");
    setApiKey("");
    setTest(null);
    setMessage(null);
  }

  async function runTest() {
    setBusy("test");
    setMessage(null);
    try {
      const r = await api.testProvider({ kind, baseUrl, apiKey: apiKey || undefined });
      setTest(r);
      if (r.ok && !model && r.models[0]) setModel(r.models[0]);
    } catch (e) {
      setTest({ ok: false, models: [], error: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy("save");
    setMessage(null);
    try {
      const r = await api.saveProvider({ kind, baseUrl, model, apiKey: apiKey || undefined });
      onSaved(r.provider);
      setApiKey("");
      setMessage("Saved.");
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const canSave = !!model.trim() && (!meta.needsKey || apiKey || hasKey) && (meta.local || consent);

  return (
    <div className="form">
      <div className="segmented" role="radiogroup" aria-label="Provider">
        {(Object.keys(PROVIDER_DEFAULTS) as ProviderKind[]).map((k) => (
          <button key={k} role="radio" aria-checked={kind === k} className={kind === k ? "on" : ""} onClick={() => pick(k)}>
            <strong>{PROVIDER_DEFAULTS[k].label}</strong>
            <small>{PROVIDER_DEFAULTS[k].local ? "Runs on this Mac" : "Cloud, pay per use"}</small>
          </button>
        ))}
      </div>
      <p className="note">
        <em>
          Recommended: Ollama. It runs on your own machine or on-prem server, so PR comments, logs and code never leave your network, and there's no per-use cost. A small model with tool calling (e.g. qwen3:8b) is plenty for the harness.
        </em>
      </p>

      <label className="field">
        <span>Address</span>
        <input className="mono" value={baseUrl} onChange={(e) => (setBaseUrl(e.target.value), setTest(null))} spellCheck={false} />
      </label>

      {meta.needsKey && (
        <label className="field">
          <span>API key</span>
          <input type="password" value={apiKey} onChange={(e) => (setApiKey(e.target.value), setTest(null))} placeholder={hasKey ? "Saved: leave blank to keep it" : "sk-or-…"} autoComplete="off" />
          <small className="help">Stored in {store === "keychain" ? "your macOS Keychain" : "a private file in ~/.agenters"}, never in Agenters' config or logs.</small>
        </label>
      )}

      <div className="row">
        <button onClick={runTest} disabled={busy !== null}>
          {busy === "test" ? "Testing…" : "Test connection"}
        </button>
        {test && <span className={test.ok ? "ok-text" : "error-text"}>{test.ok ? `Connected${test.detail ? `: ${test.detail}` : ""} · ${test.models.length} models` : test.error}</span>}
      </div>

      <label className="field">
        <span>Model</span>
        {test?.ok && test.models.length > 0 ? (
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {!test.models.includes(model) && model && <option value={model}>{model}</option>}
            {test.models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        ) : (
          <input className="mono" value={model} onChange={(e) => setModel(e.target.value)} placeholder={kind === "ollama" ? "qwen3:8b" : "anthropic/claude-sonnet-5.5"} />
        )}
        <small className="help">The harness only triages and dispatches, so a small, cheap or local model with tool calling is enough.</small>
      </label>

      {!meta.local && (
        <label className="check warn-box">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>
            I understand that with OpenRouter, the text the harness works on (PR comments, pipeline logs, scout findings and code excerpts) is sent to OpenRouter and the model provider it routes to. Everything else in Agenters stays on this Mac. Use Ollama to keep it all local.
          </span>
        </label>
      )}

      <div className="row">
        <button className="primary" onClick={save} disabled={!canSave || busy !== null}>
          {busy === "save" ? "Saving…" : "Save"}
        </button>
        {saved && (
          <button
            className="ghost"
            onClick={async () => {
              await api.removeProvider();
              onSaved(null);
              setMessage("Removed. The saved key was deleted too.");
            }}
          >
            Remove
          </button>
        )}
        {message && <span className="muted">{message}</span>}
      </div>
    </div>
  );
}
