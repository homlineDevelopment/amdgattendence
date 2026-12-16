// The API: one Hono app with every route. Same paths, methods and JSON as the Rust server.

import { Hono } from "hono";
import type { AppContext } from "./context.js";
import { ApiError } from "./errors.js";
import { ensureAdmin } from "./login.js";
import { ensureSchema } from "./setup.js";
import { attendanceRoutes } from "./routes/attendance.js";
import { payRoutes } from "./routes/pay.js";
import { staffRoutes } from "./routes/staff.js";

export function createApp(ctx: AppContext): Hono {
  const app = new Hono();

  // Before the first request is handled: the tables and bucket exist, and the admin account from the
  // environment is in the database.
  app.use("/api/*", async (_c, next) => {
    await ensureSchema(ctx);
    await ensureAdmin(ctx);
    await next();
  });

  staffRoutes(app, ctx);
  attendanceRoutes(app, ctx);
  payRoutes(app, ctx);

  app.notFound((c) => c.json({ error: "Not found." }, 404));
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json({ error: err.message }, err.status as 400);
    console.error(err);
    return c.json({ error: "Something went wrong. Please try again." }, 500);
  });
  return app;
}
