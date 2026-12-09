import { useEffect, useRef, useState } from "react";
import type { SessionActivity } from "@agenters/shared";
import type { Session } from "./api";
import { stored } from "./storage";

const KEY = "agenters.finished";
const BUSY: SessionActivity[] = ["working", "waiting"];
/** The chat is over (or gone quiet): nothing left to come back for. */
const OVER: SessionActivity[] = ["ended", "stale"];

const load = (): Set<string> => {
  try {
    return new Set(JSON.parse(stored.get(KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
};

/**
 * Chats whose agent finished a turn you haven't looked at yet. A chat joins when it goes from working (or
 * waiting on you) to done (idle, or ended with its work) while you aren't looking at it, with a soft chime; it
 * leaves when you open it, it starts working again, or it ends later on. Kept across reloads.
 */
export function useFinished(sessions: Session[], openId: string | undefined): Set<string> {
  const [finished, setFinished] = useState<Set<string>>(load);
  const prev = useRef(new Map<string, SessionActivity>());

  useEffect(() => {
    const next = new Set(finished);
    let chime = false;
    const looking = (id: string) => id === openId && document.visibilityState === "visible" && document.hasFocus();
    for (const s of sessions) {
      const before = prev.current.get(s.id);
      prev.current.set(s.id, s.activity);
      const justFinished = !!before && BUSY.includes(before) && !BUSY.includes(s.activity);
      if (justFinished && !looking(s.id)) (next.add(s.id), (chime = true));
      // Working again, opened, or ended later on (its terminal closed): nothing to come back for.
      else if (BUSY.includes(s.activity) || looking(s.id) || (OVER.includes(s.activity) && before !== undefined && before !== s.activity)) next.delete(s.id);
    }
    if (chime) playChime();
    if (next.size !== finished.size || [...next].some((id) => !finished.has(id))) {
      setFinished(next);
      stored.set(KEY, JSON.stringify([...next]));
    }
  }, [sessions, openId, finished]);

  // Coming back to the window with that chat open counts as looking at it.
  useEffect(() => {
    if (!openId) return;
    const seen = () => {
      if (!document.hasFocus()) return;
      setFinished((f) => {
        if (!f.has(openId)) return f;
        const next = new Set(f);
        next.delete(openId);
        stored.set(KEY, JSON.stringify([...next]));
        return next;
      });
    };
    window.addEventListener("focus", seen);
    return () => window.removeEventListener("focus", seen);
  }, [openId]);

  return finished;
}

let audio: AudioContext | undefined;

/** A soft two-note "ting", made with Web Audio (no sound file). */
export function playChime(): void {
  try {
    audio ??= new AudioContext();
    void audio.resume();
    const t = audio.currentTime;
    for (const [freq, at] of [
      [1318.5, 0],
      [1975.5, 0.09],
    ] as const) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t + at);
      gain.gain.linearRampToValueAtTime(0.12, t + at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.9);
      osc.connect(gain).connect(audio.destination);
      osc.start(t + at);
      osc.stop(t + at + 1);
    }
  } catch {
    /* no audio here */
  }
}
