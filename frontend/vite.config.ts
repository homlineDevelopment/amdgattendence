import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development, the Rust server runs on :8080 and serves /api. The browser only talks to :5173.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": "http://localhost:8080" },
  },
});
