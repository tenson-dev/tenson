import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import {
  ALL_PERMISSION_CODES,
  PERMISSIONS,
  hasDuplicateMcpHeaders,
  mcpHeaderName,
  mcpHeaderValue,
  mcpCustomHeaderName,
  validationMessage,
} from "@tenson/shared";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tenson/ui/components/collapsible";
import { Input } from "@tenson/ui/components/input";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetFooter,
} from "@tenson/ui/components/sheet";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import { formValidation, useAdminForm } from "../../form/admin-form";
import { useDiscardConfirmDialog } from "../../form/unsaved-changes";
import { PermissionSelector } from "../shared/permission-selector";
import { McpJsonImportPanel } from "./mcp-json-import-panel";
import { McpTools, type McpToolsHandle } from "./mcp-tools";
import type { AgentMcpServerItem } from "./mcp-types";

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const customHeader = z.object({ name: mcpCustomHeaderName, value: mcpHeaderValue });

const mcpServerFormSchema = z
  .object({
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
    timeoutSeconds: z
      .number()
      .nullable()
      .refine(
        (value) => value !== null && value >= 1 && value <= 30,
        validationMessage("validation.mcpTimeoutSeconds"),
      ),
    authMode: z.enum(["none", "header", "oauth2"]),
    clientId: z.string(),
    authorizationUrl: z.string(),
    tokenUrl: z.string(),
    scopes: z.string(),
    clientSecret: z.string(),
    oauthAction: z.enum(["keep", "replace", "clear"]),
    secretAction: z.enum(["keep", "replace", "clear"]),
    authHeaderName: z.string(),
    authHeaderValue: z.string(),
    headers: z
      .array(z.object({ id: z.string(), name: z.string(), value: z.string() }))
      .max(20, validationMessage("validation.mcpAuthHeadersMax")),
    enabled: z.boolean(),
    requiredPermissions: z.array(z.enum(ALL_PERMISSION_CODES)),
  })
  .superRefine((values, ctx) => {
    const { authMode, secretAction, authHeaderName, authHeaderValue } = values;
    if (authMode === "oauth2") {
      for (const key of ["clientId", "authorizationUrl", "tokenUrl"] as const) {
        if (!values[key].trim() || (key !== "clientId" && !URL.canParse(values[key])))
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: validationMessage("validation.mcpOAuthConfig"),
          });
      }
      if (values.oauthAction === "replace" && !values.clientSecret)
        ctx.addIssue({
          code: "custom",
          path: ["clientSecret"],
          message: validationMessage("validation.mcpOAuthConfig"),
        });
    }
    const names: string[] = [];
    if (authMode === "header" && secretAction !== "clear") {
      names.push(authHeaderName);
      if (secretAction === "replace") {
        const name = mcpHeaderName.safeParse(authHeaderName);
        const secret = mcpHeaderValue.safeParse(authHeaderValue);
        if (!name.success)
          ctx.addIssue({
            code: "custom",
            path: ["authHeaderName"],
            message: name.error.issues[0]!.message,
          });
        if (!secret.success)
          ctx.addIssue({
            code: "custom",
            path: ["authHeaderValue"],
            message: secret.error.issues[0]!.message,
          });
      }
    }
    for (const row of values.headers) {
      if (!row.name.trim() && !row.value.trim()) continue;
      if (!row.name.trim() || !row.value.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["headers"],
          message: validationMessage("validation.mcpHeaderIncomplete"),
        });
        return;
      }
      const parsed = customHeader.safeParse(row);
      if (!parsed.success) {
        ctx.addIssue({
          code: "custom",
          path: ["headers"],
          message: parsed.error.issues[0]!.message,
        });
        return;
      }
      names.push(parsed.data.name);
    }
    if (hasDuplicateMcpHeaders(names))
      ctx.addIssue({
        code: "custom",
        path: ["headers"],
        message: validationMessage("validation.mcpHeaderDuplicate"),
      });
  });

function defaults(server?: AgentMcpServerItem): z.input<typeof mcpServerFormSchema> {
  return {
    name: server?.name ?? "",
    slug: server?.slug ?? "",
    description: server?.description ?? "",
    enabled: server?.status === "active",
    requiredPermissions: server?.requiredPermissions ?? [],
    transport: server?.transport ?? "http",
    url: server?.url ?? "",
    timeoutSeconds: (server?.timeoutMs ?? 10000) / 1000,
    headers: Object.entries(server?.customHeaders ?? {}).map(([name, value]) => ({
      id: name,
      name,
      value,
    })),
    authMode: server?.authMode ?? "none",
    authHeaderName: server?.authHeaderName ?? "Authorization",
    clientId: server?.oauthConfig?.clientId ?? "",
    authorizationUrl: server?.oauthConfig?.authorizationUrl ?? "",
    tokenUrl: server?.oauthConfig?.tokenUrl ?? "",
    scopes: server?.oauthConfig?.scopes.join(" ") ?? "",
    clientSecret: "",
    oauthAction: "keep",
    authHeaderValue: "",
    secretAction: server?.authMode === "header" ? "keep" : "replace",
  };
}

export function McpServerSheet({
  initialServer,
  initialStep,
  options,
  onClose,
}: {
  initialServer?: AgentMcpServerItem;
  initialStep: 1 | 2;
  options?: ApiComponents["schemas"]["AgentMcpOptions"];
  onClose: () => void;
}) {
  const t = useTranslations("agent.mcp");
  const copilot = useTranslations("shell.copilot");
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_MCP_UPDATE);
  const [server, setServer] = useState(initialServer);
  const [step, setStep] = useState(initialStep);
  const tools = useRef<McpToolsHandle>(null);
  const { confirmDiscard, dialog } = useDiscardConfirmDialog();
  const save = useApiAction();
  const [advanced, setAdvanced] = useState(false);
  const form = useAdminForm({
    defaultValues: defaults(server),
    ...formValidation(mcpServerFormSchema),
    onSubmitInvalid: ({ formApi }) => {
      if (formApi.getFieldMeta("timeoutSeconds")?.errors.length) setAdvanced(true);
    },
    onSubmit: async ({ value, formApi }) => {
      const clear = value.authMode === "none" || value.secretAction === "clear";
      const body = {
        name: value.name.trim(),
        description: value.description.trim() || null,
        status: value.enabled ? ("active" as const) : ("disabled" as const),
        requiredPermissions: value.requiredPermissions,
        transport: value.transport,
        url: value.url.trim(),
        timeoutMs: Math.round(value.timeoutSeconds! * 1000),
        customHeaders: Object.fromEntries(
          value.headers
            .filter((row) => row.name.trim())
            .map((row) => [row.name.trim(), row.value.trim()]),
        ),
        ...(value.authMode === "oauth2"
          ? {
              authMode: "oauth2" as const,
              oauthConfig: {
                ...server?.oauthConfig,
                clientId: value.clientId.trim(),
                authorizationUrl: value.authorizationUrl.trim(),
                tokenUrl: value.tokenUrl.trim(),
                scopes: value.scopes.trim().split(/\s+/).filter(Boolean),
                ...(value.clientSecret &&
                value.oauthAction !== "clear" &&
                (!server?.hasOAuthClientSecret || value.oauthAction === "replace")
                  ? { clientSecret: value.clientSecret }
                  : {}),
              },
            }
          : clear
            ? { authMode: "none" as const }
            : {
                authMode: "header" as const,
                authHeaderName: value.authHeaderName.trim(),
                ...(value.secretAction === "replace"
                  ? { authHeaderValue: value.authHeaderValue }
                  : {}),
              }),
      };
      await save.run(
        (api) =>
          server
            ? api.PUT("/api/agents/mcp-servers/{slug}", {
                params: { path: { slug: server.slug } },
                body: {
                  ...body,
                  toolPolicy: server.toolPolicy,
                  ...(value.authMode === "oauth2" && value.oauthAction === "clear"
                    ? { clearOAuthClientSecret: true }
                    : {}),
                  ...(value.authMode !== "oauth2" && clear && server.authMode === "header"
                    ? { clearAuthSecret: true }
                    : {}),
                },
              })
            : api.POST("/api/agents/mcp-servers", { body: { ...body, slug: value.slug.trim() } }),
        {
          fallbackError: t(server ? "updateFailed" : "createFailed"),
          successMessage: t(server ? "updated" : "created", { name: body.name }),
          invalidateKeys: INVALIDATE_SCOPES.agentMcpServers,
          onSuccess: (item) => {
            if (!item) return;
            // 再次回到连接设置时只能看到头名，不能保留刚刚输入的密钥。
            formApi.reset(defaults(item));
            setServer(item);
            setStep(2);
          },
        },
      );
    },
  });
  const authMode = useSelector(form.store, (state) => state.values.authMode);
  const oauthAction = useSelector(form.store, (state) => state.values.oauthAction);
  const personal = $api.useQuery(
    "get",
    "/api/me/mcp-authorizations",
    {},
    { enabled: authMode === "oauth2" && server?.authMode === "oauth2" && step === 1, gcTime: 0 },
  );
  const authorization = personal.data?.find((item) => item.slug === server?.slug);
  const secretAction = useSelector(form.store, (state) => state.values.secretAction);

  async function leaveStep(next?: 1 | 2) {
    if (next === step || form.state.isSubmitting || tools.current?.pending) return;
    const dirty = step === 1 ? !form.state.isDefaultValue : tools.current?.dirty;
    if (dirty && !(await confirmDiscard())) return;
    if (!next) return onClose();
    if (dirty) {
      if (step === 1) form.reset(defaults(server));
      else tools.current?.reset();
    }
    setStep(next);
  }

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) void leaveStep();
      }}
    >
      <SheetContent
        side="right"
        className="data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
      >
        <SheetHeader>
          <SheetTitle className="truncate pe-8">
            {server ? t("editTitle", { name: server.name }) : t("create")}
          </SheetTitle>
          <div className="flex items-center gap-2 pt-2">
            {([1, 2] as const).map((n) => (
              <div
                key={n}
                className="flex min-w-0 items-center gap-2 last:flex-1 last:before:h-px last:before:flex-1 last:before:bg-border"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto text-start whitespace-normal"
                  aria-current={step === n ? "step" : undefined}
                  disabled={
                    save.pending || (n === 2 ? !server : !options || (!!server && !canUpdate))
                  }
                  onClick={() => void leaveStep(n)}
                >
                  <span
                    aria-hidden
                    className={
                      step === n
                        ? "grid size-6 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
                        : "grid size-6 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"
                    }
                  >
                    {n}
                  </span>
                  {t(n === 1 ? "connection" : "approval")}
                </Button>
              </div>
            ))}
          </div>
        </SheetHeader>
        {step === 1 && options && (
          <form.AppForm>
            <form.Form protectUnsaved className="flex min-h-0 flex-1 flex-col">
              <SheetBody className="space-y-5 px-4 sm:px-6">
                <McpJsonImportPanel
                  editing={!!server}
                  onFill={(config) => {
                    if (config.name) form.setFieldValue("name", config.name);
                    form.setFieldValue("url", config.url);
                    form.setFieldValue("transport", config.transport);
                    form.setFieldValue("authMode", config.authMode);
                    form.setFieldValue("secretAction", "replace");
                    form.setFieldValue("authHeaderName", config.authHeaderName || "Authorization");
                    form.setFieldValue("authHeaderValue", config.authHeaderValue);
                    form.setFieldValue(
                      "headers",
                      Object.entries(config.customHeaders).map(([name, value]) => ({
                        id: name,
                        name,
                        value,
                      })),
                    );
                  }}
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  <form.AppField
                    name="name"
                    listeners={{
                      onChange: ({ value }) => {
                        if (!server && !form.getFieldMeta("slug")?.isDirty)
                          form.setFieldValue(
                            "slug",
                            value
                              .toLowerCase()
                              .replace(/[^a-z0-9]+/g, "-")
                              .slice(0, 64)
                              .replace(/^-|-$/g, ""),
                            { dontUpdateMeta: true },
                          );
                      },
                    }}
                  >
                    {(field) => (
                      <field.Text
                        label={t("name")}
                        required
                        maxLength={128}
                        placeholder={t("namePlaceholder")}
                      />
                    )}
                  </form.AppField>
                  <form.AppField name="slug">
                    {(field) => (
                      <field.Text
                        label={t("slug")}
                        description={server ? undefined : t("slugHelp")}
                        required
                        disabled={!!server}
                        maxLength={64}
                        placeholder={t("slugPlaceholder")}
                      />
                    )}
                  </form.AppField>
                </div>
                <form.AppField name="description">
                  {(field) => (
                    <field.Text
                      label={t("sourceDescription")}
                      maxLength={512}
                      placeholder={t("descriptionPlaceholder")}
                    />
                  )}
                </form.AppField>
                <form.AppField name="enabled">
                  {(field) => <field.Switch label={t("enable")} />}
                </form.AppField>
                <div className="space-y-4 border-t pt-4">
                  <form.AppField name="transport">
                    {(field) => (
                      <field.Segmented
                        fullWidth
                        label={t("transport")}
                        items={[
                          { value: "http", label: t("transportHttp") },
                          { value: "sse", label: t("transportSse") },
                        ]}
                      />
                    )}
                  </form.AppField>
                  <form.AppField name="url">
                    {(field) => (
                      <field.Text
                        label={t("url")}
                        type="url"
                        required
                        maxLength={2048}
                        description={t("urlHelp")}
                        placeholder={t("urlPlaceholder")}
                      />
                    )}
                  </form.AppField>
                  <form.AppField name="headers">
                    {(field) => (
                      <field.Control
                        group
                        label={t("customHeaders")}
                        description={t("customHelp")}
                        labelAction={
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={field.state.value.length >= 20}
                            onClick={() =>
                              field.pushValue({ id: crypto.randomUUID(), name: "", value: "" })
                            }
                          >
                            {t("addHeader")}
                          </Button>
                        }
                      >
                        {(attrs) => (
                          <div {...attrs} className="space-y-2">
                            {field.state.value.map((row, index) => (
                              <div
                                key={row.id}
                                className="grid grid-cols-[1fr_1fr_auto] items-center gap-2"
                              >
                                <Input
                                  value={row.name}
                                  aria-label={t("authHeaderName")}
                                  maxLength={128}
                                  placeholder="X-Team"
                                  onChange={(event) =>
                                    field.replaceValue(index, { ...row, name: event.target.value })
                                  }
                                />
                                <Input
                                  value={row.value}
                                  aria-label={t("headerValue")}
                                  maxLength={4096}
                                  placeholder={t("headerValue")}
                                  onChange={(event) =>
                                    field.replaceValue(index, { ...row, value: event.target.value })
                                  }
                                />
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => field.removeValue(index)}
                                >
                                  {t("removeHeader")}
                                </Button>
                              </div>
                            ))}
                          </div>
                        )}
                      </field.Control>
                    )}
                  </form.AppField>
                </div>
                <div className="space-y-4 border-t pt-4">
                  <form.AppField name="authMode">
                    {(field) => (
                      <field.Segmented
                        fullWidth
                        label={t("authMode")}
                        items={[
                          { value: "none", label: t("authHeadersNone") },
                          { value: "header", label: t("authHeaders") },
                          { value: "oauth2", label: t("oauth") },
                        ]}
                      />
                    )}
                  </form.AppField>
                  {authMode === "oauth2" && (
                    <>
                      <div className="grid gap-4 sm:grid-cols-2">
                        {(["authorizationUrl", "tokenUrl", "clientId", "scopes"] as const).map(
                          (key) => (
                            <form.AppField key={key} name={key}>
                              {(field) => (
                                <field.Text
                                  label={t(key)}
                                  required={key !== "scopes"}
                                  type={
                                    key === "authorizationUrl" || key === "tokenUrl"
                                      ? "url"
                                      : undefined
                                  }
                                  maxLength={
                                    key === "authorizationUrl" || key === "tokenUrl"
                                      ? 2048
                                      : key === "clientId"
                                        ? 512
                                        : 2048
                                  }
                                />
                              )}
                            </form.AppField>
                          ),
                        )}
                      </div>
                      {server?.hasOAuthClientSecret && (
                        <form.AppField name="oauthAction">
                          {(field) => (
                            <field.Segmented
                              fullWidth
                              label={t("authHeadersConfigured")}
                              items={[
                                { value: "keep", label: t("authHeadersModeKeep") },
                                { value: "replace", label: t("authHeadersModeReplace") },
                                { value: "clear", label: t("authHeadersModeClear") },
                              ]}
                            />
                          )}
                        </form.AppField>
                      )}
                      {(!server?.hasOAuthClientSecret || oauthAction === "replace") && (
                        <form.AppField name="clientSecret">
                          {(field) => (
                            <field.Password
                              label={t("clientSecret")}
                              required={oauthAction === "replace"}
                              autoComplete="new-password"
                              maxLength={4096}
                            />
                          )}
                        </form.AppField>
                      )}
                      <div className="space-y-1 text-xs text-muted-foreground">
                        <p className="break-all">
                          {t("redirect", {
                            uri: new URL("/api/agents/mcp-oauth/callback", window.location.origin)
                              .href,
                          })}
                        </p>
                        {authorization && (
                          <Badge
                            variant={
                              authorization.status === "authorized" ? "secondary" : "outline"
                            }
                          >
                            {t(authorization.status)}
                          </Badge>
                        )}
                      </div>
                    </>
                  )}
                  {authMode === "header" && (
                    <>
                      {server?.authMode === "header" && (
                        <form.AppField name="secretAction">
                          {(field) => (
                            <field.Segmented
                              fullWidth
                              label={t("authHeadersConfigured")}
                              description={server.authHeaderNames.join(", ")}
                              items={[
                                { value: "keep", label: t("authHeadersModeKeep") },
                                { value: "replace", label: t("authHeadersModeReplace") },
                                { value: "clear", label: t("authHeadersModeClear") },
                              ]}
                            />
                          )}
                        </form.AppField>
                      )}
                      {secretAction === "replace" && (
                        <div className="grid gap-4 sm:grid-cols-2">
                          <form.AppField name="authHeaderName">
                            {(field) => (
                              <field.Text required label={t("authHeaderName")} maxLength={128} />
                            )}
                          </form.AppField>
                          <form.AppField name="authHeaderValue">
                            {(field) => (
                              <field.Password
                                required
                                label={t("authHeaderValue")}
                                autoComplete="new-password"
                                maxLength={4096}
                                description={t("authHeadersHelp")}
                                placeholder={t("authHeaderValuePlaceholder")}
                              />
                            )}
                          </form.AppField>
                        </div>
                      )}
                    </>
                  )}
                </div>
                <form.AppField name="requiredPermissions">
                  {(field) => (
                    <Collapsible
                      open={advanced}
                      onOpenChange={setAdvanced}
                      className="space-y-3 border-t pt-4"
                    >
                      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 text-sm font-medium">
                        {t("advanced")}
                        <span className="ms-auto text-xs text-muted-foreground">
                          {t("selectedPermissions", { count: field.state.value.length })}
                        </span>
                        <HugeiconsIcon
                          icon={ArrowDown01Icon}
                          aria-hidden
                          className="size-4 transition-transform group-aria-expanded:rotate-180"
                        />
                      </CollapsibleTrigger>
                      <CollapsibleContent className="space-y-4">
                        <form.AppField name="timeoutSeconds">
                          {(timeout) => (
                            <timeout.Number
                              required
                              label={t("timeoutSeconds")}
                              description={t("timeoutHelp")}
                              min={1}
                              max={30}
                              // 按步长提交，保留既有毫秒精度。
                              controls="none"
                              step={0.001}
                              format={{ maximumFractionDigits: 3 }}
                            />
                          )}
                        </form.AppField>
                        <field.Control
                          label={t("requiredPermissions")}
                          group
                          description={t("permissionsHelp")}
                        >
                          {(attrs) => (
                            <PermissionSelector
                              ariaLabelledBy={attrs["aria-labelledby"]}
                              permissions={options.permissions}
                              value={field.state.value}
                              onChange={(codes) =>
                                field.handleChange(
                                  ALL_PERMISSION_CODES.filter((code) => codes.includes(code)),
                                )
                              }
                            />
                          )}
                        </field.Control>
                      </CollapsibleContent>
                    </Collapsible>
                  )}
                </form.AppField>
              </SheetBody>
              <SheetFooter className="flex-row flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void leaveStep()}
                  disabled={save.pending}
                >
                  {copilot("cancel")}
                </Button>
                <Button type="submit" size="sm" disabled={save.pending}>
                  {t("saveNext")}
                </Button>
              </SheetFooter>
            </form.Form>
          </form.AppForm>
        )}
        {server && (
          <McpTools
            ref={tools}
            server={server}
            active={step === 2}
            onCancel={() => void leaveStep()}
            onClose={onClose}
          />
        )}
        {dialog}
      </SheetContent>
    </Sheet>
  );
}
