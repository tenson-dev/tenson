import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["scaffold.e2e.test.ts"],
    testTimeout: 180_000,
    hookTimeout: 120_000,
  },
});
