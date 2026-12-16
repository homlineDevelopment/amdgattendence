import { defineConfig } from "vitest/config";

// The API tests share one local Postgres database, so test files run one after another.
export default defineConfig({
  test: {
    include: ["server/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
