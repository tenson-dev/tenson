import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

import { deserialize, serialize } from "@phc/format";
import pLimit from "p-limit";

const PASSWORD_PARAMETERS = {
  memory: 19 * 1024,
  passes: 2,
  parallelism: 1,
  tagLength: 32,
};
const SALT_LENGTH = 16;
const ALGORITHM = "argon2id";
const PHC_VERSION = 19;

const derive = promisify(argon2);
// Share the memory budget across sign-ins, password changes, and bulk imports.
const limit = pLimit(4);

// Precomputed with the same parameters from a discarded random password so an
// unknown User incurs exactly one Argon2id derivation, including on first use.
const DUMMY_PASSWORD = {
  ...PASSWORD_PARAMETERS,
  nonce: Buffer.from("djrNt6xzCzjYV3NDZr5ACQ", "base64"),
  hash: Buffer.from("BT+Fw9eBNVkJDoJaoQrc5GV75k+wzHhNuOPUzrY069o", "base64"),
};

function encodePasswordHash(salt: Buffer, hash: Buffer): string {
  return serialize({
    id: ALGORITHM,
    version: PHC_VERSION,
    params: {
      m: PASSWORD_PARAMETERS.memory,
      t: PASSWORD_PARAMETERS.passes,
      p: PASSWORD_PARAMETERS.parallelism,
    },
    salt,
    hash,
  });
}

function readPasswordHash(passwordHash: string | null | undefined) {
  if (!passwordHash) return undefined;

  try {
    const { id, version, params, salt, hash } = deserialize(passwordHash);
    const memory = Number(params?.m);
    const passes = Number(params?.t);
    const parallelism = Number(params?.p);
    // Accept only the configured Argon2id profile so a damaged stored hash
    // cannot request arbitrary memory or CPU from a sign-in attempt.
    if (
      id !== ALGORITHM ||
      version !== PHC_VERSION ||
      memory !== PASSWORD_PARAMETERS.memory ||
      passes !== PASSWORD_PARAMETERS.passes ||
      parallelism !== PASSWORD_PARAMETERS.parallelism ||
      salt?.length !== SALT_LENGTH ||
      hash?.length !== PASSWORD_PARAMETERS.tagLength ||
      encodePasswordHash(salt, hash) !== passwordHash
    ) {
      return undefined;
    }

    return {
      memory,
      passes,
      parallelism,
      tagLength: hash.length,
      nonce: salt,
      hash,
    };
  } catch {
    return undefined;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const hash = await limit(derive, ALGORITHM, {
    ...PASSWORD_PARAMETERS,
    nonce: salt,
    message: password,
  });
  return encodePasswordHash(salt, hash);
}

export async function verifyPassword(
  password: string,
  passwordHash: string | null | undefined,
): Promise<boolean> {
  const credential = readPasswordHash(passwordHash);
  const { hash, ...parameters } = credential ?? DUMMY_PASSWORD;
  const candidate = await limit(derive, ALGORITHM, { ...parameters, message: password });
  const matches = timingSafeEqual(candidate, hash);
  return credential !== undefined && matches;
}
