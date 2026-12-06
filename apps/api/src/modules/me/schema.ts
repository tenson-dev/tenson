import { authzMeResponseSchema } from "../authz/schema";
import { currentSessionResponseSchema } from "../sessions/schema";

export { currentSessionResponseSchema };

export const meResponseSchema = currentSessionResponseSchema
  .extend({
    authz: authzMeResponseSchema,
  })
  .openapi("MeResponse");
