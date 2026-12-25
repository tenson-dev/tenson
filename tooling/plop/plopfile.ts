import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { DEFAULT_FIELDS_DSL } from "./field-parser";
import { KNOWN_GROUP_LABELS } from "./localization";
import { buildModuleNaming, toKebabCase } from "./naming";
import { type ModuleScaffoldInput, scaffoldModule } from "./scaffolder";
import { listSchemaFiles, parseDrizzleSchemaFile } from "./schema-parser";

export interface PlopPromptConfig {
  type: string;
  name: string;
  message: string | ((answers: Record<string, unknown>) => string);
  default?: unknown;
  choices?: unknown;
  when?: (answers: Record<string, unknown>) => boolean;
  validate?: (value: string) => boolean | string;
}

export interface PlopActionConfig {
  type: string | ((answers: Record<string, unknown>) => string | Promise<string>);
  data?: Record<string, unknown>;
}

export interface PlopGeneratorConfig {
  description: string;
  prompts: PlopPromptConfig[] | (() => Promise<Record<string, unknown>>);
  actions: (
    answers?: Record<string, unknown>,
  ) => Array<PlopActionConfig | ((answers: Record<string, unknown>) => string | Promise<string>)>;
}

export interface PlopApi {
  setActionType: (
    name: string,
    fn: (
      answers: Record<string, unknown>,
      config: Record<string, unknown>,
      plop: PlopApi,
    ) => string | Promise<string>,
  ) => void;
  setGenerator: (name: string, config: PlopGeneratorConfig) => void;
  getPlopfilePath: () => string;
}

export interface ScaffoldCliArgs extends ModuleScaffoldInput {
  readonly dest?: string;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

const CLI_STRING_OPTIONS = [
  "dest",
  "name",
  "label",
  "labelEn",
  "labelJa",
  "group",
  "groupLabel",
  "groupLabelEn",
  "groupLabelJa",
  "permissionPrefix",
  "enableDataScope",
  "schemaSource",
  "sourceSchemaFile",
  "sourceTableExport",
  "fields",
  "fieldLabels",
  "wireIntegrationPoints",
  "runRouteGen",
] as const;

/**
 * Parses `--flag value` / `--flag=value` CLI options via Node's built-in `util.parseArgs`,
 * ignoring unrelated Plop runner flags (such as `--plopfile`).
 */
export function parseCliArgs(argv: readonly string[]): ScaffoldCliArgs {
  const options = Object.fromEntries(
    CLI_STRING_OPTIONS.map((key) => [key, { type: "string" as const }]),
  );

  const featureOptions = {
    "--attachments": "attachments",
    "--with-export": "withExport",
    "--withExport": "withExport",
    "--with-import": "withImport",
    "--withImport": "withImport",
    "--with-agent-tools": "withAgentTools",
    "--withAgentTools": "withAgentTools",
  } as const;
  const normalized: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    const [flag, value] = arg.split("=", 2);
    const key = featureOptions[flag as keyof typeof featureOptions];
    if (!key) {
      normalized.push(arg);
      continue;
    }
    const next = argv[index + 1];
    const separateValue = value === undefined && next !== undefined && !next.startsWith("--");
    normalized.push(`--${key}=${value ?? (separateValue ? next : "true")}`);
    if (separateValue) index++;
  }
  for (const key of Object.values(featureOptions)) options[key] = { type: "string" };
  const { values } = parseArgs({
    args: normalized,
    options,
    strict: false,
    allowPositionals: true,
  });

  const parsed: Record<string, string | boolean> = {};
  for (const key of [...CLI_STRING_OPTIONS, ...Object.values(featureOptions)]) {
    const value = values[key];
    if (typeof value === "string" || typeof value === "boolean") {
      parsed[key] = value;
    }
  }
  return parsed as ScaffoldCliArgs;
}

/**
 * Thin Plop interactive/CLI adapter delegating planning, rendering, wiring, and post-hooks
 * to the deep `scaffoldModule` module.
 */
export function registerModuleGenerator(
  plop: PlopApi,
  options: { destBasePath?: string; templateDir?: string; argv?: readonly string[] } = {},
) {
  const cliArgs = parseCliArgs(options.argv ?? process.argv.slice(2));
  const isCliBypass = Boolean(cliArgs.name || cliArgs.sourceSchemaFile);
  const needsGroupLabels = (answers: Record<string, unknown>) =>
    !Object.hasOwn(KNOWN_GROUP_LABELS, toKebabCase(asString(answers.group, "biz")));
  const requiredLabel = (value: string) => value.trim().length > 0 || "Display label is required";
  const repoRootForPrompts = options.destBasePath ?? plop.getPlopfilePath();

  const resolveTargetRoot = (answers: Record<string, unknown>): string => {
    const destOverride =
      (typeof answers.dest === "string" && answers.dest) ||
      (typeof cliArgs.dest === "string" && cliArgs.dest) ||
      options.destBasePath;
    return destOverride ? resolve(destOverride) : plop.getPlopfilePath();
  };

  plop.setActionType("scaffold-module", (answers) => {
    const merged: ScaffoldCliArgs = {
      ...cliArgs,
      ...(answers as ScaffoldCliArgs),
    };
    const targetRoot = resolveTargetRoot(merged as Record<string, unknown>);
    const result = scaffoldModule(merged, {
      targetRoot,
      templateDir: options.templateDir,
    });
    const summary = [
      `generated ${result.generatedFiles.length} file(s)`,
      result.skippedWiring
        ? "wiring skipped"
        : `wired ${result.wiredFiles.length} integration file(s)`,
    ];
    return summary.join("; ");
  });

  plop.setGenerator("module", {
    description: "Generate a full-stack business module vertical slice (DB + API + Shared + Admin)",
    prompts: isCliBypass
      ? async () => ({})
      : [
          {
            type: "list",
            name: "schemaSource",
            message: "Select schema source:",
            choices: [
              { name: "Create a new Drizzle table schema", value: "new" },
              {
                name: "Derive from an existing packages/db/src/schema/*.ts table",
                value: "existing",
              },
            ],
            default: "new",
          },
          {
            type: "list",
            name: "sourceSchemaFile",
            message: "Select existing Drizzle schema file:",
            choices: () => listSchemaFiles(repoRootForPrompts),
            when: (answers) => answers.schemaSource === "existing",
          },
          {
            type: "list",
            name: "sourceTableExport",
            message: "Select exported pgTable:",
            choices: (answers: Record<string, unknown>) => {
              const file = asString(answers.sourceSchemaFile);
              return parseDrizzleSchemaFile(file).map((tbl) => ({
                name: `${tbl.exportName} (${tbl.tableName})`,
                value: tbl.exportName,
              }));
            },
            when: (answers) =>
              answers.schemaSource === "existing" &&
              typeof answers.sourceSchemaFile === "string" &&
              parseDrizzleSchemaFile(answers.sourceSchemaFile).length > 1,
          },
          {
            type: "input",
            name: "name",
            message: "Module English name (e.g. projects, workOrders):",
            validate: (value) => (value.trim().length > 0 ? true : "Module name is required"),
          },
          {
            type: "input",
            name: "label",
            message: "Module label (zh-CN, e.g. 项目):",
            validate: requiredLabel,
          },
          {
            type: "input",
            name: "labelEn",
            message: "Module label (en-US):",
            validate: requiredLabel,
          },
          {
            type: "input",
            name: "labelJa",
            message: "Module label (ja-JP):",
            validate: requiredLabel,
          },
          {
            type: "input",
            name: "group",
            message: "Menu group slug (e.g. biz, system, log, monitor):",
            default: "biz",
          },
          {
            type: "input",
            name: "groupLabel",
            message: "Menu group label (zh-CN):",
            when: needsGroupLabels,
            validate: requiredLabel,
          },
          {
            type: "input",
            name: "groupLabelEn",
            message: "Menu group label (en-US):",
            validate: requiredLabel,
            when: needsGroupLabels,
          },
          {
            type: "input",
            name: "groupLabelJa",
            message: "Menu group label (ja-JP):",
            validate: requiredLabel,
            when: needsGroupLabels,
          },
          {
            type: "input",
            name: "permissionPrefix",
            message: "Permission prefix (default <group>:<singular>):",
            default: (answers: Record<string, unknown>) => {
              const group = toKebabCase(asString(answers.group, "biz"));
              const naming = buildModuleNaming(asString(answers.name, "item"));
              return `${group}:${naming.kebabSingular}`;
            },
          },
          {
            type: "input",
            name: "fields",
            message: `Fields DSL (e.g. ${DEFAULT_FIELDS_DSL}):`,
            default: DEFAULT_FIELDS_DSL,
            when: (answers) => answers.schemaSource !== "existing",
          },
          {
            type: "input",
            name: "fieldLabels",
            message: "Optional field label JSON with zh-CN, en-US, and ja-JP keys:",
            default: "{}",
          },
          {
            type: "confirm",
            name: "enableDataScope",
            message: "Enable five-level Data Scope (deptId + createdBy)?",
            default: (answers: Record<string, unknown>) => {
              if (
                answers.schemaSource === "existing" &&
                typeof answers.sourceSchemaFile === "string"
              ) {
                const tables = parseDrizzleSchemaFile(answers.sourceSchemaFile);
                const selected = answers.sourceTableExport
                  ? tables.find((t) => t.exportName === answers.sourceTableExport)
                  : tables[0];
                return selected?.enableDataScope ?? false;
              }
              return true;
            },
          },
          {
            type: "input",
            name: "attachments",
            message: "Attachment Fields (false, true, or comma-separated field names):",
            default: "false",
          },
          ...[
            ["withExport", "Generate Excel Export Definition?"],
            ["withImport", "Generate Excel Import Definition?"],
            ["withAgentTools", "Generate read-only Agent tools?"],
          ].map(([name, message]) => ({
            type: "confirm",
            name: name!,
            message: message!,
            default: false,
          })),
          {
            type: "confirm",
            name: "wireIntegrationPoints",
            message: "Wire permissions, API app routes, Admin menu & query-keys automatically?",
            default: true,
          },
        ],
    actions: () => [{ type: "scaffold-module" }],
  });
}

export default function (plop: PlopApi) {
  registerModuleGenerator(plop);
}
