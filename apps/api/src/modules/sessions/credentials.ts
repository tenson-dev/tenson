import type { schema } from "@workspace/db";

import { hashPassword } from "./password";

type UserInsert = typeof schema.sysUsers.$inferInsert;
type UserWithPassword = Omit<UserInsert, "passwordHash"> & { password: string };

export async function prepareUserInsert({
  password,
  ...user
}: UserWithPassword): Promise<UserInsert> {
  return { ...user, passwordHash: await hashPassword(password) };
}

export async function prepareUserInserts(
  users: readonly UserWithPassword[],
): Promise<UserInsert[]> {
  return Promise.all(users.map(prepareUserInsert));
}
