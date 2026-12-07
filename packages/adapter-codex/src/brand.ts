/**
 * How Codex looks in Agenters: name, the blue of Codex's mark, and the mark itself (a cloud of circles with a
 * ">_" prompt cut out), drawn as a monochrome CSS mask, so only its shape matters.
 */
const MARK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><mask id="m"><rect width="64" height="64" fill="#fff"/>' +
  '<path d="M23 24l6 8-6 8M34 40h10" stroke="#000" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/></mask></defs>' +
  '<g mask="url(#m)"><circle cx="32" cy="32" r="19"/>' +
  [[49, 32], [44, 44], [32, 49], [20, 44], [15, 32], [20, 20], [32, 15], [44, 20]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="11"/>`).join("") +
  "</g></svg>";

export const CODEX_BRAND = {
  color: "#6b8afd",
  icon: `data:image/svg+xml,${encodeURIComponent(MARK)}`,
};
