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
  users: readonly (Omit<UserWithPassword, "password"> & { password: string | null })[],
  bulk: boolean,
): Promise<UserInsert[]> {
  return Promise.all(
    users.map(async (user) => {
      const { password, ...fields } = user;
      return password === null
        ? { ...fields, passwordHash: null }
        : prepareUserInsert({ ...fields, password }, bulk);
    }),
  );
}
