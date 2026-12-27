import { expect, it } from "vitest";

import { parseStreamingImportMultipart } from "../../../src/modules/imports/multipart";

it("rejects an oversized import while a temporary file write is pending", async () => {
  const maxFileSizeBytes = 256 * 1024;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        Buffer.from(
          '--upload\r\nContent-Disposition: form-data; name="file"; filename="test.xlsx"\r\n\r\n',
        ),
      );
      // The parser holds back the delimiter length. The last byte queues a small
      // write before the closing boundary reveals the file is over the limit.
      controller.enqueue(new Uint8Array(maxFileSizeBytes));
      controller.enqueue(new Uint8Array(1));
      controller.enqueue(Buffer.from("\r\n--upload--\r\n"));
      controller.close();
    },
  });
  const init = {
    method: "POST",
    headers: { "Content-Type": "multipart/form-data; boundary=upload" },
    body,
    duplex: "half" as const,
  };
  const request = new Request("http://localhost/", init);
  await expect(parseStreamingImportMultipart(request, { maxFileSizeBytes })).rejects.toMatchObject({
    status: 413,
    messageKey: "validation.xlsxSizeLimit",
  });
});
