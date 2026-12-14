import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";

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
const limit = pLimit(4);
// A synchronous derivation in a dedicated thread keeps imports out of libuv's
// shared queue. One import at a time bounds its CPU and memory reservation.
const limitBulk = pLimit(1);
let bulkWorker: Worker | undefined;

async function deriveBulk(parameters: Parameters<typeof derive>[1]) {
  if (!bulkWorker) {
    const next = new Worker(new URL("./password-worker.mjs", import.meta.url));
    next.once("exit", () => {
      if (bulkWorker === next) bulkWorker = undefined;
    });
    bulkWorker = next;
  }
  const worker = bulkWorker;
  worker.ref();
  const terminated = new AbortController();
  const abort = () => terminated.abort(new Error("Bulk password worker exited"));
  worker.once("exit", abort);
  try {
    const response = once(worker, "message", { signal: terminated.signal });
    worker.postMessage(parameters);
    const [hash] = (await response) as [Uint8Array];
    return Buffer.from(hash);
  } finally {
    worker.off("exit", abort);
    worker.unref();
  }
}

// Precomputed with the same parameters from a discarded random password so an
// unknown User incurs exactly one Argon2id derivation, including on first use.
const DUMMY_PASSWORD = {
  ...PASSWORD_PARAMETERS,
  nonce: Buffer.from("djrNt6xzCzjYV3NDZr5ACQ", "base64"),
  hash: Buffer.from("BT+Fw9eBNVkJDoJaoQrc5GV75k+wzHhNuOPUzrY069o", "base64"),
};

function encodePasswordHash(
  salt: Buffer,
  hash: Buffer,
  { memory, passes, parallelism } = PASSWORD_PARAMETERS,
): string {
  return serialize({
    id: ALGORITHM,
    version: PHC_VERSION,
    params: {
      m: memory,
      t: passes,
      p: parallelism,
    },
    salt,
    hash,
  });
}

function readPasswordHash(passwordHash: string | null | undefined) {
  if (!passwordHash || passwordHash.length > 128) return undefined;

  try {
    const { id, version, params, salt, hash } = deserialize(passwordHash);
    const memory = Number(params?.m);
    const passes = Number(params?.t);
    const parallelism = Number(params?.p);
    // Bound the cost of a stored credential before handing its parameters to Argon2id.
    if (
      id !== ALGORITHM ||
      version !== PHC_VERSION ||
      !Number.isInteger(memory) ||
      memory < 8 * parallelism ||
      memory > 64 * 1024 ||
      !Number.isInteger(passes) ||
      passes < 1 ||
      passes > 4 ||
      !Number.isInteger(parallelism) ||
      parallelism < 1 ||
      parallelism > 4 ||
      salt?.length !== SALT_LENGTH ||
      hash?.length !== PASSWORD_PARAMETERS.tagLength ||
      encodePasswordHash(salt, hash, { memory, passes, parallelism, tagLength: hash.length }) !==
        passwordHash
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

export function needsPasswordRehash(passwordHash: string): boolean {
  const credential = readPasswordHash(passwordHash);
  return Boolean(
    credential &&
    (credential.memory < PASSWORD_PARAMETERS.memory ||
      credential.passes < PASSWORD_PARAMETERS.passes),
  );
}

export async function hashPassword(
  password: string,
  pool: "interactive" | "bulk" = "interactive",
  previousHash?: string,
): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const previous = readPasswordHash(previousHash);
  const profile = previous
    ? {
        memory: Math.max(PASSWORD_PARAMETERS.memory, previous.memory),
        passes: Math.max(PASSWORD_PARAMETERS.passes, previous.passes),
        parallelism: Math.max(PASSWORD_PARAMETERS.parallelism, previous.parallelism),
        tagLength: PASSWORD_PARAMETERS.tagLength,
      }
    : PASSWORD_PARAMETERS;
  const parameters = {
    ...profile,
    nonce: salt,
    message: password,
  };
  const hash =
    pool === "bulk"
      ? await limitBulk(deriveBulk, parameters)
      : await limit(derive, ALGORITHM, parameters);
  return encodePasswordHash(salt, hash, profile);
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
