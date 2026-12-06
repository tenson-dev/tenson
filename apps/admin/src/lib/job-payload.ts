export type ParsedJobPayloadResult =
  | { ok: true; value: Record<string, unknown> | null }
  | { ok: false; error: string };

export function parseJobPayloadInput(raw: string): ParsedJobPayloadResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "参数载荷必须为合法的 JSON 对象" };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "参数载荷必须为 JSON 对象（例如 {}），不能为数组或基本类型" };
  }

  return { ok: true, value: parsed as Record<string, unknown> };
}

export function formatJobPayloadForEditor(
  payload: Record<string, unknown> | null | undefined,
): string {
  if (!payload) {
    return "";
  }
  return JSON.stringify(payload, null, 2);
}
