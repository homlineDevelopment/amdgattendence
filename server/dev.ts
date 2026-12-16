// Local server: the API plus the built frontend (frontend/dist), on one address. Run with `npm run dev`.
// Reads settings from .env.local. Set STORAGE_DIR to keep photos in a local folder instead of Supabase Storage.

import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createContext } from "./context.js";

try {
  process.loadEnvFile(".env.local");
} catch {
  // no .env.local: use the environment as it is
}

const api = createApp(createContext(loadConfig()));

const web = new Hono();
web.use("/*", serveStatic({ root: "./frontend/dist" }));
web.get("*", serveStatic({ path: "./frontend/dist/index.html" })); // single-page app: any other path opens index.html

const port = Number(process.env.PORT ?? 8081);
serve({ fetch: (req) => (new URL(req.url).pathname.startsWith("/api/") ? api.fetch(req) : web.fetch(req)), port }, () =>
  console.log(`AMDG portal on http://localhost:${port}`),
);
