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
    "**/routeTree.gen.ts",
    "apps/web/**",
    "packages/api-client/src/generated/**",
    "packages/db/drizzle/**",
    "pnpm-lock.yaml",
  ],
});
