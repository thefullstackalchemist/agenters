import { useEffect, useRef, useState } from "react";
import type { BangRun } from "../api";
import { stripAnsi } from "./model";

const elapsed = (from: string, now: number) => {
  const s = Math.max(0, Math.round((now - Date.parse(from)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};

/** A "!" command still running: its output as it arrives, how long it has run, and Stop. */
export function RunningCommand({ run, onStop }: { run: BangRun; onStop: () => void }) {
  const [now, setNow] = useState(Date.now());
  const [stopping, setStopping] = useState(false);
  const out = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  // Follow the end of the output, unless it was scrolled up to read.
  useEffect(() => {
    const el = out.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 40) el.scrollTop = el.scrollHeight;
  }, [run.log]);
  return (
    <div className="msg user special">
      <div className="term running" aria-live="polite">
        <div className="term-cmd">
          <span className="term-prompt">!</span> {run.command}
        </div>
        {run.log && (
          <pre ref={out} className="term-out">
            {stripAnsi(run.log)}
          </pre>
        )}
        <div className="term-status">
          <span className="spinner" aria-hidden="true" /> Running · {elapsed(run.startedAt, now)}
          <button type="button" className="ghost small" disabled={stopping} onClick={() => (setStopping(true), onStop())} title="Stop this command and everything it started">
            {stopping ? "Stopping…" : "Stop"}
          </button>
        </div>
      </div>
    </div>
  );
}
