import { PERMISSIONS } from "./permissions";

export const FILE_SELECTION_PERMISSIONS = [
  PERMISSIONS.SYSTEM_FILE_LIST,
  PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
] as const;

export interface AttachmentFieldRule {
  readonly maxFiles: number;
  readonly maxSizeBytes: number;
  readonly allowedExtensions: readonly string[];
  readonly allowFileSelection?: boolean;
}

export const FILE_STATUSES = {
  PENDING: "pending",
  PENDING_SCAN: "pending_scan",
  QUARANTINED: "quarantined",
  READY: "ready",
  PENDING_CLEANUP: "pending_cleanup",
  CLEANED: "cleaned",
} as const;

export const FILE_STATUS_VALUES = [
  FILE_STATUSES.PENDING,
  FILE_STATUSES.PENDING_SCAN,
  FILE_STATUSES.QUARANTINED,
  FILE_STATUSES.READY,
  FILE_STATUSES.PENDING_CLEANUP,
  FILE_STATUSES.CLEANED,
] as const;

export type FileStatus = (typeof FILE_STATUS_VALUES)[number];

export const FILE_ASSOCIATION_STATUS_VALUES = ["linked", "unlinked"] as const;
export type FileAssociationStatus = (typeof FILE_ASSOCIATION_STATUS_VALUES)[number];

export const FILE_BIZ_TYPES = {
  GENERAL_ATTACHMENT: "general_attachment",
  AGENT_ATTACHMENT: "agent_attachment",
  STANDALONE: "standalone",
  EXPORT_ARTIFACT: "export_artifact",
  IMPORT_ERROR_REPORT: "import_error_report",
  IMPORT_SOURCE: "import_source",
} as const;

export const MANAGED_FILE_BIZ_TYPE_VALUES = [
  FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
  FILE_BIZ_TYPES.STANDALONE,
] as const;

export const FILE_BIZ_TYPE_VALUES = [
  ...MANAGED_FILE_BIZ_TYPE_VALUES,
  FILE_BIZ_TYPES.AGENT_ATTACHMENT,
  FILE_BIZ_TYPES.EXPORT_ARTIFACT,
  FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
  FILE_BIZ_TYPES.IMPORT_SOURCE,
] as const;

export type FileBizType = (typeof FILE_BIZ_TYPE_VALUES)[number];

/**
 * Business categories allowed for generic uploads. Agent uploads have a separate thread scope.
 * System-generated categories (`export_artifact`, `import_error_report`) are reserved for server workers.
 */
export const CLIENT_UPLOAD_FILE_BIZ_TYPE_VALUES = MANAGED_FILE_BIZ_TYPE_VALUES;

export type ClientUploadFileBizType = (typeof CLIENT_UPLOAD_FILE_BIZ_TYPE_VALUES)[number];

export const DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES = 20 * 1024 * 1024;
export const DEFAULT_PRESIGNED_URL_TTL_SECONDS = 5 * 60;

export const AGENT_ATTACHMENT_READ_PERMISSIONS = [
  PERMISSIONS.AGENT_CHAT,
  PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
] as const;

export const AGENT_ATTACHMENT_UPLOAD_PERMISSIONS = [
  PERMISSIONS.AGENT_CHAT,
  PERMISSIONS.SYSTEM_FILE_UPLOAD,
  PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
] as const;

export const AGENT_ATTACHMENT_MAX_FILES = 5;
export const AGENT_ATTACHMENT_HARD_MAX_FILES = 10;

export const ALLOWED_UPLOAD_MIME_EXTENSIONS = {
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/webp": [".webp"],
  "image/gif": [".gif"],
  "application/pdf": [".pdf"],
  "text/plain": [".txt", ".md", ".markdown"],
  "text/markdown": [".md", ".markdown"],
  "text/csv": [".csv"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
  "application/vnd.ms-excel": [".xls"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/zip": [".zip"],
  "application/msword": [".doc"],
  "application/vnd.ms-powerpoint": [".ppt"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
} as const;

export const KNOWLEDGE_MIME_EXTENSIONS = {
  "application/pdf": [".pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
  "text/plain": ALLOWED_UPLOAD_MIME_EXTENSIONS["text/plain"],
  "text/markdown": ALLOWED_UPLOAD_MIME_EXTENSIONS["text/markdown"],
} as const satisfies Partial<typeof ALLOWED_UPLOAD_MIME_EXTENSIONS>;

export const KNOWLEDGE_FILES = {
  maxFiles: 50,
  maxSizeBytes: DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  allowFileSelection: true,
  allowedExtensions: [...new Set(Object.values(KNOWLEDGE_MIME_EXTENSIONS).flat())],
} as const satisfies AttachmentFieldRule;

// Agent uploads use their own allowlist. Adding a chat format must not unlock it in other forms.
export const AGENT_AUDIO_MAX_SECONDS = 600;
const audioContainers = new Map<string, "mp3" | "wav" | "mp4">([
  ["audio/mpeg", "mp3"],
  ["audio/wav", "wav"],
  ["video/mp4", "mp4"],
]);

export function agentAudioContainer(mimeType: string) {
  return audioContainers.get(mimeType);
}

export const AGENT_ATTACHMENT_MIME_EXTENSIONS = {
  "application/pdf": ALLOWED_UPLOAD_MIME_EXTENSIONS["application/pdf"],
  "audio/mpeg": [".mp3"],
  "audio/wav": [".wav"],
  "video/mp4": [".mp4"],
  "image/png": ALLOWED_UPLOAD_MIME_EXTENSIONS["image/png"],
  "image/jpeg": ALLOWED_UPLOAD_MIME_EXTENSIONS["image/jpeg"],
  "image/webp": ALLOWED_UPLOAD_MIME_EXTENSIONS["image/webp"],
  "image/gif": ALLOWED_UPLOAD_MIME_EXTENSIONS["image/gif"],
  "text/plain": [
    ".txt",
    ".log",
    ".md",
    ".json",
    ".jsonl",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".ts",
    ".tsx",
    ".py",
    ".go",
    ".rs",
    ".java",
    ".kt",
    ".swift",
    ".cpp",
    ".c",
    ".h",
    ".cs",
    ".rb",
    ".php",
    ".sh",
    ".sql",
    ".css",
    ".scss",
    ".vue",
    ".yaml",
    ".yml",
    ".toml",
  ],
  "application/json": [".json"],
  "text/javascript": [".js", ".mjs", ".cjs"],
  "application/javascript": [".js", ".mjs", ".cjs"],
  "text/csv": ALLOWED_UPLOAD_MIME_EXTENSIONS["text/csv"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    ALLOWED_UPLOAD_MIME_EXTENSIONS[
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    ALLOWED_UPLOAD_MIME_EXTENSIONS[
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ],
} as const;

export function agentDocumentKind(mimeType: string): "text" | "table" | "document" {
  if (
    mimeType === "text/csv" ||
    mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  )
    return "table";
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    return "document";
  return "text";
}

const previewKinds = new Map<string, "image" | "pdf" | "text" | "csv">([
  ["image/png", "image"],
  ["image/jpeg", "image"],
  ["image/webp", "image"],
  ["image/gif", "image"],
  ["application/pdf", "pdf"],
  ["text/plain", "text"],
  ["text/markdown", "text"],
  ["text/csv", "csv"],
  ["application/json", "text"],
  ["text/javascript", "text"],
  ["application/javascript", "text"],
]);

export function filePreviewKind(mimeType: string) {
  return previewKinds.get(mimeType);
}

export const ALLOWED_UPLOAD_EXTENSIONS = Object.freeze([
  ...new Set(Object.values(ALLOWED_UPLOAD_MIME_EXTENSIONS).flat()),
]);

export const AGENT_CANDIDATE_EXTENSIONS = Object.freeze([
  ...new Set([
    ...ALLOWED_UPLOAD_EXTENSIONS,
    ...Object.values(AGENT_ATTACHMENT_MIME_EXTENSIONS).flat(),
  ]),
]);
export const AGENT_CANDIDATE_SOURCES = [
  ...MANAGED_FILE_BIZ_TYPE_VALUES,
  FILE_BIZ_TYPES.AGENT_ATTACHMENT,
] as const;

export const FILE_UPLOAD_ACCEPT = [
  ...Object.keys(ALLOWED_UPLOAD_MIME_EXTENSIONS),
  ...ALLOWED_UPLOAD_EXTENSIONS,
].join(",");

const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}]/gu;
const UNSAFE_FILENAME_CHARS_RE = /[<>:"/\\|?*]+/g;
export const MAX_FILE_NAME_LENGTH = 255;

/**
 * Extracts a safe basename suitable for metadata storage and RFC 5987 `Content-Disposition` headers.
 */
export function sanitizeFileName(rawName: string): string {
  const withoutPath = rawName.split(/[\\/]/).pop() ?? "";
  const cleaned = withoutPath
    .replace(CONTROL_CHARS_RE, "")
    .replace(UNSAFE_FILENAME_CHARS_RE, "_")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") {
    return "file";
  }

  if (cleaned.length <= MAX_FILE_NAME_LENGTH) return cleaned;

  // Keep the final extension for both upload validation and download. A UTF-16 cut
  // through a surrogate pair would also make the attachment header unencodable.
  const dot = cleaned.lastIndexOf(".");
  const extension =
    dot > 0 && cleaned.length - dot < MAX_FILE_NAME_LENGTH ? cleaned.slice(dot) : "";
  const stem = cleaned.slice(0, MAX_FILE_NAME_LENGTH - extension.length);
  return stem.replace(/\p{Surrogate}$/u, "") + extension;
}

/**
 * Extracts the lowercased trailing file extension (including leading dot), or `null` if absent.
 */
export function extractFileExtension(fileName: string): string | null {
  const sanitized = sanitizeFileName(fileName);
  const dotIdx = sanitized.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === sanitized.length - 1) {
    return null;
  }
  return sanitized.slice(dotIdx).toLowerCase();
}

export type UploadFileMetaValidationResult =
  | {
      readonly ok: true;
      readonly normalizedFileName: string;
      readonly normalizedMimeType: string;
      readonly extension: string;
    }
  | ({ readonly ok: false } & MessageReference<ValidationKey>);

export function normalizeUploadMimeType(mimeType: string) {
  return mimeType.trim().toLowerCase().split(";")[0]!.trim();
}

/**
 * Validates file name, MIME allowlist, extension-to-MIME consistency, and byte size bounds.
 * Shared between API presign boundary and Admin upload controls.
 */
export function validateUploadFileMeta(input: {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  maxSizeBytes?: number;
  allowedMimeExtensions?: Readonly<Record<string, readonly string[]>>;
}): UploadFileMetaValidationResult {
  const maxSizeBytes = input.maxSizeBytes ?? DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES;
  const allowlist: Readonly<Record<string, readonly string[]>> =
    input.allowedMimeExtensions ?? ALLOWED_UPLOAD_MIME_EXTENSIONS;

  const normalizedFileName = sanitizeFileName(input.fileName);
  const extension = extractFileExtension(normalizedFileName);
  if (!extension) {
    return { ok: false, messageKey: "validation.uploadExtensionRequired" };
  }

  const normalizedMimeType = normalizeUploadMimeType(input.mimeType);
  const allowedExts = Object.hasOwn(allowlist, normalizedMimeType)
    ? allowlist[normalizedMimeType]
    : undefined;
  if (!allowedExts) {
    return normalizedMimeType
      ? {
          ok: false,
          messageKey: "validation.uploadMimeUnsupported",
          messageParams: { mime: normalizedMimeType },
        }
      : { ok: false, messageKey: "validation.uploadMimeMissing" };
  }

  if (!allowedExts.includes(extension)) {
    return {
      ok: false,
      messageKey: "validation.uploadExtensionMismatch",
      messageParams: { extension, mime: normalizedMimeType },
    };
  }

  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, messageKey: "validation.uploadSizeInvalid" };
  }

  if (input.sizeBytes > maxSizeBytes) {
    const maxMb = Math.round((maxSizeBytes / (1024 * 1024)) * 10) / 10;
    return { ok: false, messageKey: "validation.uploadSizeLimit", messageParams: { maxMb } };
  }

  return {
    ok: true,
    normalizedFileName,
    normalizedMimeType,
    extension,
  };
}
import type { MessageReference, ValidationKey } from "./validation";
