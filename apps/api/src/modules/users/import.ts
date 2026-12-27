import { type DbSelectable, schema } from "@tenson/db";
import {
  type AuthzSnapshot,
  createInitialPasswordSchema,
  DICT_CODES,
  formatValidationIssue,
  nameFieldSchema,
  normalizePhoneNumber,
  PERMISSIONS,
  USER_PASSWORD_MAX_LENGTH,
  validationMessage,
} from "@tenson/shared";
import { passwordMinLengthSetting } from "@tenson/shared/settings";
import { and, asc, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { DomainError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/http/i18n";
import type { ImportDefinition } from "../imports/service";
import { loadPasswordRules } from "../sessions/password-policy";
import { createUserCreation, loadUserCreationPolicy, type UserCreationInput } from "./creation";
import { emailFieldSchema, isInternationalPhoneNumber, usernameFieldSchema } from "./schema";

function normalizeIdentity(value: string) {
  return value.trim().toLowerCase();
}

function hideValue(value: string) {
  return value ? "******" : "";
}

export function createUserImportRowSchema(
  min: number,
  passwordRules = createInitialPasswordSchema(min),
) {
  return z.object({
    username: usernameFieldSchema.transform(normalizeIdentity),
    name: nameFieldSchema,
    email: z.string().trim().pipe(emailFieldSchema).transform(normalizeIdentity),
    phone: z
      .string()
      .trim()
      .refine(
        (value) => value === "" || isInternationalPhoneNumber(value),
        validationMessage("validation.internationalPhone"),
      )
      .transform((value) => (value === "" ? null : normalizePhoneNumber(value))),
    password: passwordRules,
    dept: z.string().trim().min(1, validationMessage("validation.departmentMissing")),
    roleCodes: z
      .string()
      .trim()
      .transform((raw) => {
        if (!raw) return [] as string[];
        return Array.from(
          new Set(
            raw
              .split(/[,，、;；\s]+/)
              .map((code) => code.trim())
              .filter(Boolean),
          ),
        );
      }),
    statusRaw: z.string().trim(),
  });
}

async function loadAssignments(db: DbSelectable, actor: AuthzSnapshot) {
  const [departments, roles] = await Promise.all([
    db
      .select({
        id: schema.sysDepartments.id,
        name: schema.sysDepartments.name,
        path: schema.sysDepartments.path,
        status: schema.sysDepartments.status,
      })
      .from(schema.sysDepartments)
      .orderBy(asc(schema.sysDepartments.sortOrder), asc(schema.sysDepartments.id)),
    db
      .select({
        id: schema.sysRoles.id,
        code: schema.sysRoles.code,
        name: schema.sysRoles.name,
        dataScope: schema.sysRoles.dataScope,
      })
      .from(schema.sysRoles)
      .orderBy(asc(schema.sysRoles.id)),
  ]);
  const policy = await loadUserCreationPolicy(
    db,
    actor,
    departments.map(({ id }) => id),
    roles.map(({ id }) => id),
  );
  return {
    departments,
    roles,
    departmentError: policy.departmentError,
    canAssign: async (role: (typeof roles)[number], department: (typeof departments)[number]) => {
      try {
        await policy.assertAssignableRole(role, department);
        return true;
      } catch (error) {
        if (error instanceof DomainError && error.status === 403) return false;
        throw error;
      }
    },
  };
}

type UserImportKey =
  | "username"
  | "name"
  | "email"
  | "phone"
  | "password"
  | "dept"
  | "roleCodes"
  | "status";

export const userImportDefinition: ImportDefinition<UserImportKey, UserCreationInput> = {
  module: "users",
  tag: "Users",
  path: "/api/users/import",
  permission: PERMISSIONS.SYSTEM_USER_IMPORT,
  policies: ["error"],
  reportName: (locale) => createApiTranslator(locale)("excel.reportFile"),
  columns(locale) {
    const t = createApiTranslator(locale);
    return [
      {
        key: "username",
        header: t("excel.username"),
        required: true,
        width: 18,
        unique: {
          normalize: normalizeIdentity,
          repeated: (row) => t("excel.usernameRepeated", { row }),
        },
      },
      { key: "name", header: t("excel.name"), required: true, width: 16 },
      {
        key: "email",
        header: t("excel.email"),
        required: true,
        width: 28,
        unique: {
          normalize: normalizeIdentity,
          repeated: (row) => t("excel.emailRepeated", { row }),
        },
      },
      {
        key: "phone",
        header: t("excel.phone"),
        width: 18,
        textFormat: true,
        sanitizeValue: hideValue,
      },
      {
        key: "password",
        header: t("excel.password"),
        required: true,
        width: 18,
        textFormat: true,
        sanitizeValue: hideValue,
      },
      { key: "dept", header: t("excel.dept"), required: true, width: 22, textFormat: true },
      { key: "roleCodes", header: t("excel.roleCodes"), width: 24, textFormat: true },
      { key: "status", header: t("excel.status"), width: 12, dictCode: DICT_CODES.USER_STATUS },
    ];
  },

  async template({ runtime, actor, locale }) {
    const t = createApiTranslator(locale);
    const [{ departments, roles, departmentError, canAssign }, min] = await Promise.all([
      loadAssignments(runtime.db, actor),
      runtime.settings.get(passwordMinLengthSetting),
    ]);
    const available = departments.filter((dept) => !departmentError(dept)).slice(0, 8);
    const examples = available.map((dept) => `${dept.name}（ID: ${dept.id}）`);
    const roleHints: string[] = [];
    // Use the example Department as the assignment target. A Role can be assignable only in part of the tree.
    const exampleDept = available[0];
    if (exampleDept) {
      for (const role of roles) {
        if (await canAssign(role, exampleDept)) roleHints.push(`${role.code}（${role.name}）`);
        if (roleHints.length === 8) break;
      }
    }
    return {
      dataSheetName: t("excel.importSheet"),
      fileName: t("excel.templateFile"),
      guidance: {
        username: { description: t("excel.usernameDescription"), example: "zhangsan" },
        name: { description: t("excel.nameDescription"), example: t("excel.exampleName") },
        email: { description: t("excel.emailDescription"), example: "zhangsan@example.com" },
        phone: { description: t("excel.phoneDescription"), example: "+8613800138000" },
        password: {
          description: t("excel.passwordDescription", { min, max: USER_PASSWORD_MAX_LENGTH }),
          example: "InitPass123!".padEnd(min, "x"),
        },
        dept: {
          description: t("excel.departmentDescription"),
          example: exampleDept ? String(exampleDept.id) : "",
          extraHint: examples.length
            ? t("excel.departmentHint", { examples: examples.join(" / ") })
            : undefined,
        },
        roleCodes: {
          description: t("excel.roleCodesDescription"),
          example: "",
          extraHint: roleHints.length
            ? t("excel.roleHint", { examples: roleHints.join(" / ") })
            : undefined,
        },
        // Codes remain unambiguous when a translated label matches a different code.
        status: { description: t("excel.statusDescription"), example: "active" },
      },
      extraNotes: [
        { title: t("excel.atomicTitle"), detail: t("excel.atomicDetail") },
        { title: t("excel.scopeTitle"), detail: t("excel.scopeDetail") },
      ],
    };
  },

  async preload({ runtime, actor, locale, dictionaries }, { candidates }) {
    const t = createApiTranslator(locale);
    const { db } = runtime;
    const [{ departments, roles, departmentError, canAssign }, passwordRules, usernames, emails] =
      await Promise.all([
        loadAssignments(db, actor),
        loadPasswordRules(runtime.settings, createInitialPasswordSchema),
        db
          .select({ username: schema.sysUsers.username })
          .from(schema.sysUsers)
          .where(
            and(
              isNull(schema.sysUsers.deletedAt),
              inArray(sql`lower(${schema.sysUsers.username})`, candidates("username")),
            ),
          ),
        db
          .select({ email: schema.sysUsers.email })
          .from(schema.sysUsers)
          .where(
            and(
              isNull(schema.sysUsers.deletedAt),
              inArray(sql`lower(${schema.sysUsers.email})`, candidates("email")),
            ),
          ),
      ]);
    const deptById = new Map(departments.map((dept) => [dept.id, dept]));
    const byName = Map.groupBy(departments, (dept) => dept.name.trim().toLowerCase());
    const roleByCode = new Map(roles.map((role) => [role.code.trim().toLowerCase(), role]));
    const existingUsernames = new Set(usernames.map(({ username }) => username.toLowerCase()));
    const existingEmails = new Set(emails.map(({ email }) => email.toLowerCase()));
    const rowSchema = createUserImportRowSchema(8, passwordRules);

    return async ({ cells }, report) => {
      const raw = {
        username: cells.username ?? "",
        name: cells.name ?? "",
        email: cells.email ?? "",
        phone: cells.phone ?? "",
        password: cells.password ?? "",
        dept: cells.dept ?? "",
        roleCodes: cells.roleCodes ?? "",
        statusRaw: cells.status ?? "",
      };
      const parsed = rowSchema.safeParse(raw);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          const field = String(issue.path[0]);
          report(field, formatValidationIssue(issue, locale, t, cells[field]));
        }
      }
      const username = normalizeIdentity(raw.username);
      const email = normalizeIdentity(raw.email);
      if (existingUsernames.has(username))
        report("username", t("excel.usernameExists", { username }));
      if (existingEmails.has(email)) report("email", t("excel.emailExists", { email }));

      let banned = false;
      if (raw.statusRaw) {
        const status = dictionaries.toValue(DICT_CODES.USER_STATUS, raw.statusRaw);
        if (!status.ok) {
          const allowed = status.allowedLabels.length
            ? t("excel.statusAllowed", { values: status.allowedLabels.join(" / ") })
            : t("excel.noStatusValues");
          report("status", t("excel.statusInvalid", { status: raw.statusRaw, allowed }));
        } else if (status.value === "disabled") banned = true;
        else if (status.value !== "active")
          report("status", t("excel.statusUnsupported", { status: status.value }));
      }
      // A bad password or phone number does not prevent resolving other fields. A missing
      // Department still permits checking Role codes, but not Department-relative assignment.
      const dept = /^\d+$/.test(raw.dept) ? deptById.get(Number(raw.dept)) : undefined;
      const matches = dept ? [dept] : (byName.get(raw.dept.toLowerCase()) ?? []);
      const department = matches.length === 1 ? matches[0] : undefined;
      if (raw.dept && !department) {
        report(
          "dept",
          t(matches.length ? "excel.departmentAmbiguous" : "excel.departmentMissing", {
            name: raw.dept,
          }),
        );
      }
      const assignmentError = department && departmentError(department);
      if (assignmentError) {
        report(
          "dept",
          t(
            assignmentError.messageKey === "errors.assignDisabledDepartment"
              ? "excel.departmentDisabled"
              : "excel.departmentOutsideScope",
          ),
        );
      }
      const roleIds: number[] = [];
      const codes = parsed.success
        ? parsed.data.roleCodes
        : rowSchema.shape.roleCodes.parse(raw.roleCodes);
      for (const code of codes) {
        const role = roleByCode.get(code.toLowerCase());
        if (!role) report("roleCodes", t("excel.roleMissing", { code }));
        else if (department && !assignmentError && !(await canAssign(role, department)))
          report("roleCodes", t("excel.roleOutsideScope", { code }));
        else roleIds.push(role.id);
      }
      if (!parsed.success || !department || assignmentError) return;
      const { data } = parsed;
      return {
        username: data.username,
        name: data.name,
        email: data.email,
        phone: data.phone,
        password: data.password,
        deptId: department.id,
        roleIds,
        banned,
      };
    };
  },

  async commit({ runtime, actor, policy }, { creates, authorize }, result) {
    const createUsers = createUserCreation(runtime.authzService, runtime.fieldCryptoKeyRing);
    try {
      await createUsers(creates, actor, {
        bulk: true,
        authorize,
        async onConflict() {
          throw DomainError.conflict("errors.importConflict");
        },
        audit: () => ({
          before: null,
          after: { module: "users", policy, status: "succeeded", ...result },
        }),
      });
    } catch (error) {
      // These assignments passed preflight. Losing an authorized target is a batch conflict.
      if (
        error instanceof DomainError &&
        (error.status === 403 ||
          error.messageKey === "errors.assignedDepartmentNotFound" ||
          error.messageKey === "errors.rolesMissing")
      )
        throw DomainError.conflict("errors.importConflict");
      throw error;
    }
  },
};
