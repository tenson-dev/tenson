import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globalSetup: ["./src/test-utils/global-setup.ts"],
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});
