import type { schema } from "@workspace/db";

import { hashPassword } from "./password";

type UserInsert = typeof schema.sysUsers.$inferInsert;
type UserWithPassword = Omit<UserInsert, "passwordHash"> & { password: string };

const PASSWORD_HASH_CONCURRENCY = 4;

export async function prepareUserInsert({
  password,
  ...user
}: UserWithPassword): Promise<UserInsert> {
  return { ...user, passwordHash: await hashPassword(password) };
}

export async function prepareUserInserts(
  users: readonly UserWithPassword[],
): Promise<UserInsert[]> {
  const preparedUsers: UserInsert[] = [];
  for (let offset = 0; offset < users.length; offset += PASSWORD_HASH_CONCURRENCY) {
    const batch = users.slice(offset, offset + PASSWORD_HASH_CONCURRENCY);
    preparedUsers.push(...(await Promise.all(batch.map(prepareUserInsert))));
  }
  return preparedUsers;
}
