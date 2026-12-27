import { describe, expect, it } from "vitest";

import { createUserImportRowSchema } from "../../../src/modules/users/import";

describe("User import rows", () => {
  it("validates User import rows with Zod v4 schema and normalizes role codes, emails, and phones", () => {
    const userImportRowSchema = createUserImportRowSchema(8);
    const valid = userImportRowSchema.safeParse({
      username: "  Alice_01 ",
      name: "爱丽丝",
      email: "ALICE@Example.com",
      phone: "+86 138 1234 5678",
      password: "Password123!",
      dept: "研发部",
      roleCodes: "dept_viewer，operator、dept_viewer",
      statusRaw: "正常",
    });
    expect(valid).toMatchObject({
      success: true,
      data: {
        phone: "+8613812345678",
        username: "alice_01",
        email: "alice@example.com",
        roleCodes: ["dept_viewer", "operator"],
      },
    });

    const invalid = userImportRowSchema.safeParse({
      username: "a!",
      name: "",
      email: "not-email",
      phone: "123",
      password: "short",
      dept: "",
      roleCodes: "",
      statusRaw: "",
    });
    expect(invalid.error?.issues.map((issue) => issue.path[0])).toEqual(
      expect.arrayContaining(["username", "name", "email", "phone", "password", "dept"]),
    );
  });
});
