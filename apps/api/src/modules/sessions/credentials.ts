import type { schema } from "@workspace/db";

import { hashPassword } from "./password";

type UserInsert = typeof schema.sysUsers.$inferInsert;
type UserWithPassword = Omit<UserInsert, "passwordHash"> & { password: string };

export async function prepareUserInsert(
  { password, ...user }: UserWithPassword,
  bulk = false,
): Promise<UserInsert> {
  return { ...user, passwordHash: await hashPassword(password, bulk ? "bulk" : "interactive") };
}

export async function prepareUserInserts(
  users: readonly UserWithPassword[],
  bulk: boolean,
): Promise<UserInsert[]> {
  return Promise.all(users.map((user) => prepareUserInsert(user, bulk)));
}
