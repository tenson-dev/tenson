import type { ApiComponents } from "@workspace/api-client";
import { validationMessage } from "@workspace/shared";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { FieldTitle } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { INTEGER_NUMBER_FORMAT } from "../../lib/sort-order";
import { formValidation, useAdminForm, useDialogFormAction } from "../admin-form";
import { type PermissionCatalogItem, PermissionSelector } from "./permission-selector";

export type AgentMcpServerItem = ApiComponents["schemas"]["AgentMcpServer"];

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const mcpServerFormSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(1, validationMessage("validation.mcpSlugRequired"))
    .max(64, validationMessage("validation.mcpSlugMax"))
    .refine(
      (value) => value.length === 0 || SLUG_REGEX.test(value),
      validationMessage("validation.mcpSlugFormat"),
    ),
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.mcpNameRequired"))
    .max(128, validationMessage("validation.mcpNameMax")),
  description: z.string().trim().max(512, validationMessage("validation.mcpDescriptionMax")),
  transport: z.enum(["http", "sse"]),
  url: z
    .string()
    .trim()
    .min(1, validationMessage("validation.mcpUrlRequired"))
    .max(2048, validationMessage("validation.mcpUrlMax"))
    .refine((value) => {
      const parsed = URL.parse(value);
      return (
        parsed !== null &&
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.username === "" &&
        parsed.password === ""
      );
    }, validationMessage("validation.mcpUrlInvalid")),
  timeoutMs: z
    .int(validationMessage("validation.mcpTimeoutRange"))
    .min(1_000, validationMessage("validation.mcpTimeoutRange"))
    .max(30_000, validationMessage("validation.mcpTimeoutRange"))
    .nullable()
    .refine((value) => value !== null, validationMessage("validation.mcpTimeoutRange")),
  status: z.enum(["active", "disabled"]),
  requiredPermissions: z.array(z.string()),
});

type HeaderEditMode = "keep" | "replace" | "clear";

interface HeaderDraftRow {
  id: string;
  name: string;
  value: string;
}

function makeEmptyRow(): HeaderDraftRow {
  return { id: crypto.randomUUID(), name: "", value: "" };
}

export interface McpServerFormDialogProps {
  open: boolean;
  editingServer: AgentMcpServerItem | null;
  permissions?: readonly PermissionCatalogItem[];
  onOpenChange: (open: boolean) => void;
}

export function McpServerFormDialog(props: McpServerFormDialogProps) {
  if (!props.open) return null;
  return <McpServerFormDialogBody {...props} key={props.editingServer?.slug ?? "create"} />;
}

function McpServerFormDialogBody({
  open,
  editingServer,
  permissions,
  onOpenChange,
}: McpServerFormDialogProps) {
  const t = useTranslations("agent.mcp");
  const tCommon = useTranslations("system.common");
  const action = useDialogFormAction(() => onOpenChange(false));

  const hasExistingHeaders = (editingServer?.authHeaderNames.length ?? 0) > 0;
  const [headerMode, setHeaderMode] = useState<HeaderEditMode>(editingServer ? "keep" : "replace");
  const [headerRows, setHeaderRows] = useState<HeaderDraftRow[]>([]);

  function collectHeaders(): Record<string, string> | undefined {
    const entries: Record<string, string> = {};
    for (const row of headerRows) {
      const name = row.name.trim();
      const value = row.value.trim();
      if (name && value) entries[name] = value;
    }
    return Object.keys(entries).length > 0 ? entries : undefined;
  }

  const form = useAdminForm({
    defaultValues: {
      slug: editingServer?.slug ?? "",
      name: editingServer?.name ?? "",
      description: editingServer?.description ?? "",
      transport: (editingServer?.transport ?? "http") as "http" | "sse",
      url: editingServer?.url ?? "",
      timeoutMs: (editingServer?.timeoutMs ?? 10_000) as number | null,
      status: (editingServer?.status ?? "disabled") as "active" | "disabled",
      requiredPermissions: [...(editingServer?.requiredPermissions ?? [])] as string[],
    },
    ...formValidation(mcpServerFormSchema),
    onSubmit: async ({ value }) => {
      const timeoutMs = value.timeoutMs ?? 10_000;
      const normalizedPermissions = [
        ...new Set(value.requiredPermissions),
      ] as AgentMcpServerItem["requiredPermissions"];
      const description = value.description.trim() || null;

      if (editingServer) {
        const authHeaders = headerMode === "replace" ? collectHeaders() : undefined;
        await action.run(
          (api) =>
            api.PUT("/api/agents/mcp-servers/{slug}", {
              params: { path: { slug: editingServer.slug } },
              body: {
                name: value.name.trim(),
                description,
                transport: value.transport,
                url: value.url.trim(),
                ...(headerMode === "clear" ? { clearAuthHeaders: true } : {}),
                ...(headerMode === "replace" && authHeaders ? { authHeaders } : {}),
                requiredPermissions: normalizedPermissions,
                agentIds: ["copilot"],
                toolPolicy: editingServer.toolPolicy,
                timeoutMs,
                status: value.status,
              },
            }),
          {
            fallbackError: t("updateFailed"),
            successMessage: t("updated", { name: value.name.trim() }),
            invalidateKeys: INVALIDATE_SCOPES.agentMcpServers,
          },
        );
        return;
      }

      const authHeaders = collectHeaders();
      await action.run(
        (api) =>
          api.POST("/api/agents/mcp-servers", {
            body: {
              slug: value.slug.trim(),
              name: value.name.trim(),
              description,
              transport: value.transport,
              url: value.url.trim(),
              ...(authHeaders ? { authHeaders } : {}),
              requiredPermissions: normalizedPermissions,
              agentIds: ["copilot"],
              timeoutMs,
            },
          }),
        {
          fallbackError: t("createFailed"),
          successMessage: t("created", { name: value.name.trim() }),
          invalidateKeys: INVALIDATE_SCOPES.agentMcpServers,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        contentClassName="sm:max-w-2xl"
        description={t("formDescription")}
        onOpenChange={onOpenChange}
        open={open}
        submitLabel={editingServer ? tCommon("save") : t("create")}
        title={editingServer ? t("editTitle", { name: editingServer.name }) : t("create")}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <form.AppField name="slug">
            {(field) => (
              <field.Text
                description={t("slugHelp")}
                disabled={Boolean(editingServer)}
                id="agent-mcp-slug"
                label={t("slug")}
                maxLength={64}
                placeholder={t("slugPlaceholder")}
                required
              />
            )}
          </form.AppField>

          <form.AppField name="name">
            {(field) => (
              <field.Text
                id="agent-mcp-name"
                label={t("name")}
                maxLength={128}
                placeholder={t("namePlaceholder")}
                required
              />
            )}
          </form.AppField>
        </div>

        <form.AppField name="description">
          {(field) => (
            <field.Text
              id="agent-mcp-description"
              label={t("sourceDescription")}
              maxLength={512}
              placeholder={t("descriptionPlaceholder")}
            />
          )}
        </form.AppField>

        <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
          <form.AppField name="transport">
            {(field) => (
              <field.Segmented
                description={t("transportHelp")}
                fullWidth
                id="agent-mcp-transport"
                items={[
                  { value: "http", label: t("transportHttp") },
                  { value: "sse", label: t("transportSse") },
                ]}
                label={t("transport")}
              />
            )}
          </form.AppField>

          <form.AppField name="timeoutMs">
            {(field) => (
              <field.Number
                description={t("timeoutHelp")}
                format={INTEGER_NUMBER_FORMAT}
                id="agent-mcp-timeout"
                label={t("timeoutMs")}
                max={30_000}
                min={1_000}
                required
                step={500}
              />
            )}
          </form.AppField>
        </div>

        <form.AppField name="url">
          {(field) => (
            <field.Text
              description={t("urlHelp")}
              id="agent-mcp-url"
              label={t("url")}
              maxLength={2048}
              placeholder={t("urlPlaceholder")}
              required
              type="url"
            />
          )}
        </form.AppField>

        {editingServer ? (
          <form.AppField name="status">
            {(field) => (
              <field.Segmented
                fullWidth
                id="agent-mcp-status"
                items={[
                  { value: "active", label: t("statusActive") },
                  { value: "disabled", label: t("statusDisabled") },
                ]}
                label={tCommon("status")}
              />
            )}
          </form.AppField>
        ) : null}

        <div className="space-y-2.5 rounded-lg border border-border/70 bg-muted/20 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <FieldTitle className="text-xs" id="agent-mcp-auth-headers-label">
                {t("authHeaders")}
              </FieldTitle>
              <p className="text-[11px] text-muted-foreground">{t("authHeadersHelp")}</p>
            </div>
            {editingServer ? (
              <SegmentedControl<HeaderEditMode>
                aria-labelledby="agent-mcp-auth-headers-label"
                onValueChange={(next) => {
                  if (!next) return;
                  setHeaderMode(next);
                  if (next === "replace" && headerRows.length === 0) {
                    setHeaderRows([makeEmptyRow()]);
                  }
                }}
                size="sm"
                value={headerMode}
              >
                <SegmentedControlIndicator />
                <SegmentedControlItem value="keep">{t("authHeadersModeKeep")}</SegmentedControlItem>
                <SegmentedControlItem value="replace">
                  {t("authHeadersModeReplace")}
                </SegmentedControlItem>
                {hasExistingHeaders ? (
                  <SegmentedControlItem value="clear">
                    {t("authHeadersModeClear")}
                  </SegmentedControlItem>
                ) : null}
              </SegmentedControl>
            ) : null}
          </div>

          {hasExistingHeaders ? (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[11px] text-muted-foreground">
                {t("authHeadersConfigured")}:
              </span>
              {editingServer!.authHeaderNames.map((headerName) => (
                <Badge className="font-mono text-[11px]" key={headerName} variant="secondary">
                  {headerName}
                </Badge>
              ))}
            </div>
          ) : null}

          {!editingServer || headerMode === "replace" ? (
            <div className="space-y-2">
              {headerRows.map((row, index) => (
                <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-2" key={row.id}>
                  <Input
                    aria-label={`${t("authHeaderNamePlaceholder")} ${index + 1}`}
                    className="h-8 font-mono text-xs"
                    onChange={(event) => {
                      const nextName = event.currentTarget.value;
                      setHeaderRows((prev) =>
                        prev.map((item) =>
                          item.id === row.id ? { ...item, name: nextName } : item,
                        ),
                      );
                    }}
                    placeholder={t("authHeaderNamePlaceholder")}
                    value={row.name}
                  />
                  <Input
                    aria-label={`${t("authHeaderValuePlaceholder")} ${index + 1}`}
                    autoComplete="off"
                    className="h-8 font-mono text-xs"
                    onChange={(event) => {
                      const nextVal = event.currentTarget.value;
                      setHeaderRows((prev) =>
                        prev.map((item) =>
                          item.id === row.id ? { ...item, value: nextVal } : item,
                        ),
                      );
                    }}
                    placeholder={t("authHeaderValuePlaceholder")}
                    type="password"
                    value={row.value}
                  />
                  <Button
                    onClick={() =>
                      setHeaderRows((prev) => prev.filter((item) => item.id !== row.id))
                    }
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    {t("removeHeader")}
                  </Button>
                </div>
              ))}
              <Button
                onClick={() => setHeaderRows((prev) => [...prev, makeEmptyRow()])}
                size="xs"
                type="button"
                variant="outline"
              >
                {t("addHeader")}
              </Button>
            </div>
          ) : null}
        </div>

        <form.AppField name="requiredPermissions">
          {(field) => (
            <field.Control
              description={t("permissionsHelp")}
              group
              id="agent-mcp-permissions"
              label={t("requiredPermissions")}
              labelAction={
                <span className="text-xs text-muted-foreground">
                  {t("selectedPermissions", { count: field.state.value.length })}
                </span>
              }
            >
              {(attrs) => (
                <PermissionSelector
                  ariaDescribedBy={attrs["aria-describedby"]}
                  ariaLabelledBy={attrs["aria-labelledby"]}
                  idPrefix="agent-mcp-perm"
                  invalid={attrs["aria-invalid"]}
                  onChange={field.handleChange}
                  permissions={permissions}
                  value={field.state.value}
                />
              )}
            </field.Control>
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}
