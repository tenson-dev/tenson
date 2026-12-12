import { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import { createInMemoryObjectStorageClient } from "../../support/in-memory-object-storage";

describe("InMemoryObjectStorageClient", () => {
  it("supports full put/head/delete lifecycle in createInMemoryObjectStorageClient without S3", async () => {
    const storage = createInMemoryObjectStorageClient({ bucket: "mem-test" });
    expect(storage.isConfigured).toBe(true);

    const stream = Readable.from([Buffer.from("hello "), Buffer.from("world")]);
    await storage.uploadStream({
      key: "exports/2026/a.xlsx",
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      body: stream,
    });

    const head = await storage.headObject("exports/2026/a.xlsx");
    expect(head.exists).toBe(true);
    if (head.exists) {
      expect(head.sizeBytes).toBe(11);
    }
    expect(storage.getStoredObject("exports/2026/a.xlsx")?.body.toString("utf8")).toBe(
      "hello world",
    );

    const deleted = await storage.deleteObjects(["exports/2026/a.xlsx", "exports/missing.xlsx"]);
    expect(deleted.deletedCount).toBe(1);
    expect(deleted.confirmedKeys).toEqual(new Set(["exports/2026/a.xlsx", "exports/missing.xlsx"]));
    expect((await storage.headObject("exports/2026/a.xlsx")).exists).toBe(false);
  });
});
