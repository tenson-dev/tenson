import type { ApiPaths } from "@tenson/api-client";
import type {
  ExportBizType,
  ImportSuccess,
  ImportValidationFailure,
  USER_EXPORT_COLUMNS,
  XLSX_MIME_TYPE,
} from "@tenson/shared";
import { expectTypeOf, it } from "vitest";

it("keeps the generated Excel client specific to the registered production modules", () => {
  type Template = ApiPaths["/api/users/import/template"]["get"];
  type Upload = ApiPaths["/api/users/import"]["post"];
  type Export = ApiPaths["/api/users/export"]["post"];
  type Request = Export["requestBody"]["content"]["application/json"];
  type Accepted = Export["responses"][202]["content"]["application/json"];
  type List = ApiPaths["/api/exports"]["get"]["responses"][200]["content"]["application/json"];
  type Job = List["items"][number];

  // openapi-typescript represents format:binary as a string. The browser sends FormData and reads Blob.
  expectTypeOf<Template["responses"][200]["content"][typeof XLSX_MIME_TYPE]>().toBeString();
  expectTypeOf<Upload["requestBody"]["content"]["multipart/form-data"]>().toEqualTypeOf<{
    file: string;
    conflictPolicy?: "error";
    mode?: "auto" | "async" | "sync";
  }>();
  expectTypeOf<
    Upload["responses"][200]["content"]["application/json"]
  >().toEqualTypeOf<ImportSuccess>();
  expectTypeOf<
    Upload["responses"][422]["content"]["application/json"]
  >().toEqualTypeOf<ImportValidationFailure>();
  expectTypeOf<ApiPaths["/api/users/export"]["get"]>().toBeUndefined();
  expectTypeOf<Request["filters"]["keyword"]>().toEqualTypeOf<string | undefined>();
  expectTypeOf<Request["rows"]>().toEqualTypeOf<
    { kind: "filtered" } | { kind: "selected"; ids: string[] }
  >();
  expectTypeOf<Request["columns"]>().toEqualTypeOf<
    { kind: "standard" } | { kind: "visible"; ids: (keyof typeof USER_EXPORT_COLUMNS)[] }
  >();
  expectTypeOf<Export["responses"][200]["content"][typeof XLSX_MIME_TYPE]>().toBeString();
  expectTypeOf<Accepted>().toEqualTypeOf<{ mode: "async"; job: Job }>();
  expectTypeOf<Job["errorCode"]>().toEqualTypeOf<string | null>();
  expectTypeOf<Job["errorMessage"]>().toEqualTypeOf<string | null>();
  expectTypeOf<Job["bizType"]>().toEqualTypeOf<ExportBizType>();
  type RegisteredExports = {
    users: "/api/users/export";
    audit_logs: "/api/logs/audit/export";
    login_logs: "/api/logs/login/export";
  };
  expectTypeOf<keyof RegisteredExports>().toExtend<ExportBizType>();
  expectTypeOf<RegisteredExports[keyof RegisteredExports]>().toExtend<keyof ApiPaths>();

  type KebabCase<Value extends string> = Value extends `${infer Head}_${infer Tail}`
    ? `${Head}-${KebabCase<Tail>}`
    : Value;
  type RegisteredExportPaths = {
    [Type in ExportBizType]: Type extends keyof RegisteredExports
      ? RegisteredExports[Type]
      : `/api/${KebabCase<Type>}/export`;
  };
  expectTypeOf<RegisteredExportPaths[ExportBizType]>().toExtend<keyof ApiPaths>();
});
