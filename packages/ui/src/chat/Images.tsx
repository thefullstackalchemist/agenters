import { createContext, useContext, useEffect, useState } from "react";
import type { ImageRef } from "../api";

/** Loads a transcript image by ref (the chat provides it; without one, images show as chips). */
export const ImageLoader = createContext<((ref: string) => Promise<string>) | null>(null);

function useImage(ref: string): string | null | "error" {
  const load = useContext(ImageLoader);
  const [url, setUrl] = useState<string | null | "error">(null);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    if (!load) return void setUrl("error");
    load(ref).then(
      (u) => alive && setUrl(u),
      () => alive && setUrl("error"),
    );
    return () => {
      alive = false;
    };
  }, [load, ref]);
  return url;
}

/** One image: a thumbnail that opens full size. */
export function Thumb({ img, onOpen }: { img: ImageRef; onOpen: (url: string) => void }) {
  const url = useImage(img.ref);
  if (url === "error") return <span className="img-chip">🖼 image</span>;
  if (!url) return <span className="tx-thumb loading" aria-label="Loading image" />;
  return (
    <button className="tx-thumb" onClick={() => onOpen(url)} title="Open full size">
      <img src={url} alt="" />
    </button>
  );
}

const STRIP_MAX = 6;

/** Images in a row (a tool's output, or what you attached), each opening in a viewer. */
export function ImageStrip({ images, className = "" }: { images: ImageRef[]; className?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  if (!images.length) return null;
  const shown = all ? images : images.slice(0, STRIP_MAX);
  return (
    <div className={`img-strip ${className}`}>
      {shown.map((im) => (
        <Thumb key={im.ref} img={im} onOpen={setOpen} />
      ))}
      {images.length > shown.length && (
        <button className="link img-more" onClick={() => setAll(true)}>
          +{images.length - shown.length} more
        </button>
      )}
      {open && <Lightbox url={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Lightbox({ url, onClose }: { url: string; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="lightbox" role="dialog" aria-label="Image" onClick={onClose}>
      <img src={url} alt="" />
    </div>
  );
}
