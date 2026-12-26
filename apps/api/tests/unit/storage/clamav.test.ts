import { once } from "node:events";
import { createServer } from "node:net";
import { Readable } from "node:stream";

import { expect, it } from "vitest";

import { createClamAvScanner } from "../../../src/modules/storage/scan/clamav";

it("streams File bytes to clamd and only accepts an explicit clean verdict", async () => {
  const replies = ["stream: OK", "stream: Sample FOUND", "stream: unavailable ERROR", "unknown"];
  const requests: Buffer[] = [];
  const server = createServer((socket) => {
    let input = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      input = Buffer.concat([input, chunk]);
      if (input.length < 24) return;
      requests.push(input);
      socket.end(replies.shift() + "\0");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    const scanner = createClamAvScanner({
      CLAMAV_HOST: address.address,
      CLAMAV_PORT: address.port,
    })!;
    const scan = () =>
      scanner.scan(Readable.from(Buffer.from("sample")), AbortSignal.timeout(3000));
    await expect(scan()).resolves.toBe("clean");
    await expect(scan()).resolves.toBe("infected");
    await expect(scan()).rejects.toThrow();
    await expect(scan()).rejects.toThrow();
    expect(requests).toHaveLength(4);
    for (const input of requests) {
      expect(input).toEqual(Buffer.from("zINSTREAM\0\0\0\0\x06sample\0\0\0\0"));
    }
  } finally {
    server.close();
  }
});
