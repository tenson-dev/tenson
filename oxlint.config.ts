import { defineConfig } from "oxlint";

const adminRestrictedImports = [
  {
    name: "sonner",
    message: "禁止引入 sonner，请统一使用 @tenson/ui/components/toast",
  },
  {
    name: "recharts",
    message: "禁止引入 recharts，请统一使用 @tenson/ui/blocks/chart（ECharts）",
  },
];

const uiRestrictedPatterns = [
  {
    regex: "^@tenson/(shared|api-client|db)(/|$)",
    message: "UI 组件只接收通用数据，业务校验和数据转换由消费端负责。",
  },
];
const testRootRestriction = {
  name: "react-dom/client",
  importNames: ["createRoot"],
  message: "组件测试请使用 @testing-library/react 的 render。",
};

export default defineConfig({
  plugins: ["typescript", "react", "vitest", "jsx-a11y", "import", "unicorn"],
  options: {
    denyWarnings: true,
    // Only the full lint can tell whether suppressions for type-aware rules are used.
    typeAware: false,
    reportUnusedDisableDirectives: "error",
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
    "no-alert": "error",
    "prefer-object-has-own": "error",
    "unicorn/prefer-array-find": "error",
    "unicorn/prefer-array-flat-map": "error",
    "unicorn/prefer-date-now": "error",
    "unicorn/prefer-import-meta-properties": "error",
    "unicorn/prefer-node-protocol": "error",
    "unicorn/prefer-object-from-entries": "error",
    "unicorn/prefer-set-has": "error",
    "typescript/no-deprecated": "error",
    "typescript/no-floating-promises": "error",
    "typescript/no-misused-promises": "error",
    "typescript/await-thenable": "error",
    "typescript/consistent-type-imports": [
      "error",
      { prefer: "type-imports", fixStyle: "inline-type-imports" },
    ],
    "typescript/no-explicit-any": "error",
    "typescript/switch-exhaustiveness-check": [
      "error",
      { considerDefaultExhaustiveForUnions: true },
    ],
    "typescript/no-unnecessary-type-assertion": "error",
    "typescript/only-throw-error": "error",
    "import/no-cycle": "error",
    "no-console": ["error", { allow: ["warn", "error"] }],
    // Keep Vitest conventions outside the four gates below opt-in. For example,
    // standalone-expect cannot identify tests registered through extended fixtures.
    "vitest/no-standalone-expect": "off",
    "vitest/require-mock-type-parameters": "off",
    "vitest/require-to-throw-message": "off",
    "vitest/expect-expect": "off",
    "vitest/no-conditional-tests": "off",
    "vitest/no-focused-tests": "error",
    "vitest/no-disabled-tests": "error",
    "vitest/no-conditional-expect": "error",
    // Vitest accepts an optional failure message as the second argument.
    "vitest/valid-expect": ["error", { maxArgs: 2 }],
  },
  overrides: [
    {
      files: ["apps/api/src/scripts/**", "tooling/**"],
      rules: { "no-console": "off" },
    },
    {
      files: ["packages/ui/{src,tests}/**/*.{ts,tsx}"],
      rules: {
        "typescript/no-require-imports": "error",
        "no-restricted-imports": [
          "error",
          {
            patterns: uiRestrictedPatterns,
          },
        ],
      },
    },
    {
      files: ["apps/admin/{src,tests}/**/*.{ts,tsx}"],
      rules: {
        "no-restricted-imports": ["error", { paths: adminRestrictedImports }],
        "react/forbid-elements": [
          "error",
          {
            forbid: [
              {
                element: "input",
                message:
                  "禁止使用原生 <input>，请改用 @tenson/ui 的 Input / Checkbox / PasswordInput / NumberInput / DatePicker",
              },
              {
                element: "select",
                message: "禁止使用原生 <select>，请改用 @tenson/ui 的 Select 或 DictSelect",
              },
              {
                element: "option",
                message: "禁止使用原生 <option>，请改用 @tenson/ui 的 SelectItem",
              },
              {
                element: "optgroup",
                message: "禁止使用原生 <optgroup>，请改用 @tenson/ui 的 SelectGroup",
              },
              {
                element: "textarea",
                message: "禁止使用原生 <textarea>，请改用 @tenson/ui 的 Textarea",
              },
              {
                element: "table",
                message: "禁止使用原生 <table>，请改用 @tenson/ui 的 DataTable 或 Table",
              },
              {
                element: "thead",
                message: "禁止使用原生 <thead>，请改用 @tenson/ui 的 TableHeader",
              },
              {
                element: "tbody",
                message: "禁止使用原生 <tbody>，请改用 @tenson/ui 的 TableBody",
              },
              {
                element: "tfoot",
                message: "禁止使用原生 <tfoot>，请改用 @tenson/ui 的 TableFooter",
              },
              {
                element: "tr",
                message: "禁止使用原生 <tr>，请改用 @tenson/ui 的 TableRow",
              },
              {
                element: "th",
                message: "禁止使用原生 <th>，请改用 @tenson/ui 的 TableHead",
              },
              {
                element: "td",
                message: "禁止使用原生 <td>，请改用 @tenson/ui 的 TableCell",
              },
              {
                element: "dialog",
                message:
                  "禁止使用原生 <dialog>，请改用 @tenson/ui 的 Dialog / AlertDialog / ConfirmDialog",
              },
              {
                element: "progress",
                message: "禁止使用原生 <progress>，请改用 @tenson/ui 的 Progress",
              },
              {
                element: "hr",
                message: "禁止使用原生 <hr>，请改用 @tenson/ui 的 Separator",
              },
            ],
          },
        ],
      },
    },
    {
      files: ["apps/admin/tests/**/*.test.{ts,tsx}"],
      rules: {
        "react/forbid-elements": "off",
      },
    },
    {
      files: ["apps/admin/tests/components/**/*.{ts,tsx}"],
      rules: {
        "no-restricted-imports": [
          "error",
          { paths: [...adminRestrictedImports, testRootRestriction] },
        ],
      },
    },
    {
      files: ["packages/ui/tests/**/*.{ts,tsx}"],
      rules: {
        "no-restricted-imports": [
          "error",
          { paths: [testRootRestriction], patterns: uiRestrictedPatterns },
        ],
      },
    },
  ],
});
