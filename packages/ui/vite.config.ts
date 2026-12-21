import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { monacoCore } from "./vite-monaco";

// In dev, the UI runs on Vite and proxies API calls to the daemon.
export default defineConfig({
  plugins: [react(), monacoCore()],
  base: "./",
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://127.0.0.1:47821", changeOrigin: true } },
  },
  build: {
    outDir: "dist",
    // Monaco (~4 MB) is its own chunk, loaded only when the Files tab shows a file.
    chunkSizeWarningLimit: 4500,
    emptyOutDir: true,
    // The main app, plus the desktop app's notch island and menu-bar panel (loaded from disk by Electron).
    rollupOptions: { input: { main: "index.html", island: "island.html", panel: "panel.html" } },
  },
});
