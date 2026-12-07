import type { CSSProperties } from "react";

/** A monochrome PNG drawn in the current text colour (its alpha is the shape), so it follows the theme and hover. */
export function MaskIcon({ src, size = 16, className }: { src: string; size?: number; className?: string }) {
  const style = { width: size, height: size, WebkitMaskImage: `url(${src})`, maskImage: `url(${src})` } as CSSProperties;
  return <span className={`mask-icon ${className ?? ""}`} style={style} aria-hidden="true" />;
}
