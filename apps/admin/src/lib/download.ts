/**
 * Parses an RFC 5987 `Content-Disposition` header and extracts the downloaded filename.
 */
export function parseContentDispositionFileName(
  headerValue: string | null,
  fallback: string,
): string {
  if (!headerValue) {
    return fallback;
  }

  const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(headerValue);
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1]);
      if (decoded.trim().length > 0) {
        return decoded;
      }
    } catch {
      // Fall back to ASCII filename parameter below.
    }
  }

  const asciiMatch = /filename="([^"]+)"/i.exec(headerValue);
  if (asciiMatch?.[1] && asciiMatch[1].trim().length > 0) {
    return asciiMatch[1];
  }

  return fallback;
}

/**
 * Serializes defined primitive query parameters into a `?key=value` suffix (or empty string).
 */
export function buildQueryString(
  params: Readonly<Record<string, string | number | boolean | null | undefined>>,
): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const str = String(value).trim();
    if (str.length === 0) continue;
    searchParams.set(key, str);
  }
  const encoded = searchParams.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

/**
 * Triggers a browser file download for an in-memory Blob and releases its object URL immediately.
 */
export function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
