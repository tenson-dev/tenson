import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: ["typescript", "react", "react-perf", "jsx-a11y", "import", "unicorn"],
  options: {
    typeAware: true,
    typeCheck: false,
  },
  ignorePatterns: [
    "**/node_modules/**",
    "**/dist/**",
    "**/.output/**",
    "**/.tanstack/**",
    "**/.nitro/**",
    "**/.source/**",
    "**/.agents/skills/**",
    "**/.claude/skills/**",
    "**/routeTree.gen.ts",
    "packages/api-client/src/generated/**",
    "packages/db/drizzle/**",
  ],
  rules: {
    "typescript/no-deprecated": "error",
    "typescript/no-floating-promises": "error",
    "typescript/no-misused-promises": "error",
    "typescript/await-thenable": "error",
    "typescript/consistent-type-imports": [
      "error",
      { prefer: "type-imports", fixStyle: "inline-type-imports" },
    ],
    "typescript/no-explicit-any": "warn",
  },
});
