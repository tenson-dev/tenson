import { defineConfig } from "oxfmt";

export default defineConfig({
  printWidth: 100,
  tabWidth: 2,
  singleQuote: false,
  semi: true,
  trailingComma: "all",
  sortImports: true,
  sortPackageJson: true,
  sortTailwindcss: {
    stylesheet: "./packages/ui/src/styles/globals.css",
    functions: ["cn", "cva"],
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
    "apps/web/public/openapi.json",
    "packages/db/drizzle/**",
    "tooling/plop/templates/**",
    "ops/helm/**/templates/**",
    "pnpm-lock.yaml",
  ],
});
