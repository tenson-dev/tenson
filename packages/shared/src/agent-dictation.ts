export const VOICE_DICTATION_ALLOWED_MIME_TYPES = [
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
] as const;

export type VoiceDictationMimeType = (typeof VOICE_DICTATION_ALLOWED_MIME_TYPES)[number];

export const VOICE_DICTATION_MAX_BYTES = 5 * 1024 * 1024;
export const VOICE_DICTATION_HARD_MAX_BYTES = 20 * 1024 * 1024;
export const VOICE_DICTATION_MAX_DURATION_SECONDS = 120;
export const VOICE_DICTATION_MAX_REQUEST_BYTES = VOICE_DICTATION_HARD_MAX_BYTES + 256 * 1024;

export function normalizeVoiceDictationMime(raw: string): VoiceDictationMimeType | null {
  const base = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  return (VOICE_DICTATION_ALLOWED_MIME_TYPES as readonly string[]).includes(base)
    ? (base as VoiceDictationMimeType)
    : null;
}
