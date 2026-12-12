import { z } from "zod";

import { type ValidationKey, validationMessage } from "../validation";

export function createScheduledJobTextFields(nameRequired: ValidationKey) {
  return {
    name: z
      .string()
      .trim()
      .min(1, nameRequired)
      .max(100, validationMessage("validation.jobNameMax")),
    jobGroup: z
      .string()
      .trim()
      .min(1, validationMessage("validation.jobGroupRequired"))
      .max(50, validationMessage("validation.jobGroupMax")),
    cronExpression: z
      .string()
      .trim()
      .min(1, validationMessage("validation.cronRequired"))
      .max(100, validationMessage("validation.cronMax")),
  };
}
