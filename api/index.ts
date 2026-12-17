// Vercel function: every /api/* request is rewritten to this file by vercel.json (one function, so the free plan's function limit is no issue).
// The app is created on the first request, so a missing setting shows up as a clear JSON error, not a crash.

import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { createApp } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { createContext } from "../server/context.js";

let app: Hono | undefined;
const getApp = (): Hono => (app ??= createApp(createContext(loadConfig())));

const root = new Hono();
root.all("*", (c) => getApp().fetch(c.req.raw));
root.onError((err, c) => {
  console.error(err);
  return c.json({ error: err instanceof Error ? err.message : "Server error." }, 500);
});

export default getRequestListener(root.fetch);
