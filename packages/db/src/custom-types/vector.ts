import { customType } from "drizzle-orm/pg-core";

export const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => "vector",
  toDriver: JSON.stringify,
  fromDriver: JSON.parse,
});
