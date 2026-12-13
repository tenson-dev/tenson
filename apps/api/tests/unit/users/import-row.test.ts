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
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.phone).toBe("+8613812345678");
      expect(valid.data.username).toBe("alice_01");
      expect(valid.data.email).toBe("alice@example.com");
      expect(valid.data.roleCodes).toEqual(["dept_viewer", "operator"]);
    }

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
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      const fields = new Set(invalid.error.issues.map((i) => i.path[0]));
      expect(fields.has("username")).toBe(true);
      expect(fields.has("name")).toBe(true);
      expect(fields.has("email")).toBe(true);
      expect(fields.has("phone")).toBe(true);
      expect(fields.has("password")).toBe(true);
      expect(fields.has("dept")).toBe(true);
    }
  });
});
