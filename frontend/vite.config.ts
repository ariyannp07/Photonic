import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The API runs on its own port; proxying keeps the browser same-origin so there
// is no CORS layer to configure or get wrong.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8765",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
