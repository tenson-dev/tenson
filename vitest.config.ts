import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/architecture/**/*.test.ts", "tooling/check-i18n.test.ts"],
  },
});
