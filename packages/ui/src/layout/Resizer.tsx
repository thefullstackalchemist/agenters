import { useState, type PointerEvent as ReactPointerEvent } from "react";
import { stored } from "../storage";

const KEY = "agenters.listWidth";
const MIN = 260;
const MAX = 720;
const DEFAULT = 380;
const clamp = (w: number) => Math.round(Math.min(MAX, Math.max(MIN, w)));

/** The chat list's width, remembered. */
export function useListWidth() {
  return useState(() => clamp(Number(stored.get(KEY)) || DEFAULT));
}

/** Drag handle between the chat list and the detail pane. Double-click resets; arrow keys nudge. */
export function Resizer({ width, onChange }: { width: number; onChange: (w: number) => void }) {
  const set = (w: number) => {
    const c = clamp(w);
    onChange(c);
    stored.set(KEY, String(c));
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const start = width;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
    let last = start;
    const move = (ev: PointerEvent) => {
      last = clamp(start + ev.clientX - startX);
      onChange(last);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.body.classList.remove("resizing");
      stored.set(KEY, String(last));
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <div
      className="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize chat list"
      aria-valuenow={width}
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onDoubleClick={() => set(DEFAULT)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") set(width - 20);
        if (e.key === "ArrowRight") set(width + 20);
      }}
    />
  );
}
