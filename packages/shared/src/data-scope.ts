import { z } from "zod";

export const DATA_SCOPES = {
  ALL: "ALL",
  CUSTOM: "CUSTOM",
  DEPT: "DEPT",
  DEPT_AND_CHILD: "DEPT_AND_CHILD",
  SELF: "SELF",
} as const;

export const DATA_SCOPE_VALUES = [
  DATA_SCOPES.ALL,
  DATA_SCOPES.CUSTOM,
  DATA_SCOPES.DEPT,
  DATA_SCOPES.DEPT_AND_CHILD,
  DATA_SCOPES.SELF,
] as const;

export type DataScope = (typeof DATA_SCOPE_VALUES)[number];

export const dataScopeSchema = z.enum(DATA_SCOPE_VALUES);
