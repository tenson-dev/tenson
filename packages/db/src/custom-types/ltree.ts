import { customType } from "drizzle-orm/pg-core";

export const ltree = customType<{ data: string; driverData: string }>({
  dataType() {
    return "ltree";
  },
  toDriver(value: string): string {
    return value;
  },
  fromDriver(value: string): string {
    return value;
  },
});
