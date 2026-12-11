import { getValidationIssueParams, isValidationKey } from "@workspace/shared";
import { passwordMinLengthSetting } from "@workspace/shared/settings";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import type { SettingsReader } from "../settings/reader";

// Read the current policy for each write before deriving a credential or changing its Session state.
export async function validatePasswordForWrite(
  settings: SettingsReader,
  password: string,
  createSchema: (min: number) => z.ZodString,
): Promise<void> {
  const min = await settings.get(passwordMinLengthSetting);
  const issue = createSchema(min).safeParse(password).error?.issues[0];
  if (issue) {
    const key = isValidationKey(issue.message) ? issue.message : "errors.invalidInput";
    throw DomainError.badRequest(key, getValidationIssueParams(issue));
  }
}
