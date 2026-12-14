import { XLSX_MIME_TYPE } from "@workspace/shared";
import { unzipSync, zipSync } from "fflate";

// Store an uncompressed ZIP entry so the boundary case is still a readable workbook.
export function sizedWorkbookUpload(
  workbook: Uint8Array,
  options?: { mode?: "auto" | "async" | "sync" },
) {
  const entries = unzipSync(workbook);
  const makeZip = (size: number) =>
    zipSync({ ...entries, "padding.bin": new Uint8Array(size) }, { level: 0 });
  const file = makeZip(10 * 1024 * 1024 - makeZip(0).length);
  const boundary = "import-limits";
  const modePart = options?.mode
    ? `--${boundary}\r\nContent-Disposition: form-data; name="mode"\r\n\r\n${options.mode}\r\n`
    : "";
  const header = Buffer.from(
    `${modePart}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="limits.xlsx"\r\nContent-Type: ${XLSX_MIME_TYPE}\r\n\r\n`,
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
  return (fileSize: number, bodySize: number) => {
    const body = Buffer.concat([header, Buffer.concat([file], fileSize), footer], bodySize);
    return {
      method: "POST",
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
      body: new Uint8Array(body),
    };
  };
}
