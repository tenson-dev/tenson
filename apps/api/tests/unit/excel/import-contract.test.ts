import { describe, expect, it } from "vitest";

import { createOpenApiDocument } from "../../../src/app-routes";

describe("User import OpenAPI contract", () => {
  it("publishes the binary template, a single multipart file and typed count and validation results", () => {
    const { paths, components } = createOpenApiDocument();
    expect(paths?.["/api/users/import/template"]?.get?.responses).toMatchObject({
      200: {
        content: {
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
            schema: { type: "string", format: "binary" },
          },
        },
        headers: { "Content-Disposition": expect.any(Object) },
      },
      403: expect.any(Object),
    });
    expect(paths?.["/api/users/import"]?.post).toMatchObject({
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: {
              required: ["file"],
              properties: {
                file: { type: "string", format: "binary" },
                conflictPolicy: { enum: ["error"] },
              },
            },
          },
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/ImportSuccess" } },
          },
        },
        422: {
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ImportValidationFailure" },
            },
          },
        },
        400: expect.any(Object),
        403: expect.any(Object),
        409: expect.any(Object),
        413: expect.any(Object),
      },
    });
    expect(components?.schemas?.ImportSuccess).toMatchObject({
      required: expect.arrayContaining([
        "createdCount",
        "updatedCount",
        "skippedCount",
        "totalRows",
        "importedCount",
      ]),
    });
    expect(components?.schemas?.ImportValidationFailure).toMatchObject({
      properties: {
        errorReportFileId: { type: ["integer", "null"] },
        errorReportFileName: { type: ["string", "null"] },
        errorReportUploadFailed: { type: "boolean" },
      },
    });
  });
});
