import { randomBytes } from "node:crypto";

import { ListMultipartUploadsCommand, S3Client } from "@aws-sdk/client-s3";
import { EXPORT_BIZ_TYPES } from "@workspace/shared";
import { vi } from "vitest";

import type { ObjectStorageClient, ObjectStorageConfig } from "../../src/modules/storage";
import { type ApiTestHarness, waitForCondition } from "./harness";

export const selectionFilters = { keyword: "selected_", sortBy: "username", sortOrder: "desc" };
export const selectionIds = Array.from({ length: 10 }, (_, n) => "private-" + n);
export const mismatches = ["missing", "duplicate", "replacement", "extra"] as const;

export async function seedSelectedUsers(harness: ApiTestHarness, count = 10) {
  await harness.pool.query(
    `INSERT INTO sys_users (id, name, email, username, password_hash, dept_id)
     SELECT 'private-' || n, 'User ' || n, 'selected_' || n || '@example.test',
            'selected_' || n, password_hash, dept_id
     FROM sys_users CROSS JOIN generate_series(0, $2::integer - 1) n WHERE id = $1`,
    [harness.seeded!.superAdminUserId, count],
  );
}

// 模块的授权计数仍由数据库提供。只改变实际交给 Excel 的行，覆盖计数后目标变化的窗口。
export function changeSelectedOutput(
  harness: ApiTestHarness,
  mismatch: (typeof mismatches)[number],
) {
  const definition = harness.exportsModule.registry.get(EXPORT_BIZ_TYPES.USERS)!;
  const iterateBatches = definition.iterateBatches;
  return vi.spyOn(definition, "iterateBatches").mockImplementation(async function* (...args) {
    if (mismatch === "replacement") {
      // 快速返回的模块可能在 pending 登记完成前已交出完整批次。
      yield selectionIds.map((id, index) => ({ id: index === 0 ? "not-selected" : id }));
      return;
    }
    for await (const batch of iterateBatches(...args)) {
      yield batch.slice(0, -1);
      if (mismatch === "missing") return;
      if (mismatch === "duplicate") {
        yield [batch[0]!];
        return;
      }
      const last = batch.at(-1)!;
      const other = { ...last, id: "not-selected" };
      yield [last, other];
    }
  });
}

export function duplicateAfterMultipartStarts(
  harness: ApiTestHarness,
  config: ObjectStorageConfig,
) {
  const s3 = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
  });
  const list = async () => {
    const result = await s3.send(new ListMultipartUploadsCommand({ Bucket: config.bucket }));
    return result.Uploads?.length ?? 0;
  };
  const definition = harness.exportsModule.registry.get(EXPORT_BIZ_TYPES.USERS)!;
  const iterateBatches = definition.iterateBatches;
  const source = vi.spyOn(definition, "iterateBatches").mockImplementation(async function* (
    ...args
  ) {
    for await (const batch of iterateBatches(...args)) {
      // 非重复文本让压缩后的工作簿超过 S3 首片大小。确认真实分片已登记后再交出重复行。
      yield batch.map((row) => ({ ...row, name: randomBytes(24_000).toString("base64") }));
      await waitForCondition(async () => (await list()) > 0, 8_000);
      yield [batch[0]!];
    }
  });
  return {
    list,
    close() {
      source.mockRestore();
      s3.destroy();
    },
  };
}

export function observeExportStorage(storage: ObjectStorageClient) {
  const attempts: { key: string; uploaded: boolean }[] = [];
  const faults = { loseNextUploadResponse: false, rejectImmediateDeletion: false };
  const client: ObjectStorageClient = {
    ...storage,
    async uploadStream(input) {
      const attempt = { key: input.key, uploaded: false };
      attempts.push(attempt);
      await storage.uploadStream(input);
      attempt.uploaded = true;
      if (faults.loseNextUploadResponse) {
        faults.loseNextUploadResponse = false;
        throw new Error("Lost upload response");
      }
    },
    async deleteObject(key) {
      if (faults.rejectImmediateDeletion) throw new Error("Delete temporarily unavailable");
      await storage.deleteObject(key);
    },
  };
  return { attempts, faults, client };
}
