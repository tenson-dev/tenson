import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/generator.test.ts"],
    testTimeout: 15_000,
  },
});
