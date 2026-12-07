import { mergeAttributes, Node, nodeInputRule } from "@tiptap/core";
import { Image, type ImageOptions, inputRegex as imageInputRegex } from "@tiptap/extension-image";

export type MediaKind = "image" | "video";
export type VideoEmbedProvider = "bilibili" | "vimeo" | "youtube";

export interface VideoEmbedInfo {
  embedUrl: string;
  provider: VideoEmbedProvider;
}

export interface RichTextEditorMediaUrlOptions {
  /** Allow inserting media by external URL. Defaults to `true` when media is enabled. */
  allowUrl?: boolean;
  /** Optional custom validator for external media URLs (for example CDN allowlists). */
  validateUrl?: (url: string) => boolean;
}

export interface RichTextEditorMediaFileOptions {
  /** Allowed MIME types (for example `["image/png", "image/jpeg"]`). */
  accept: readonly string[];
  /** Optional maximum file size in bytes. */
  maxBytes?: number;
  /** Returns a safe preview URL for a selected, pasted, or dropped file. */
  preview: (file: File) => string;
}

export interface RichTextEditorVideoUrlOptions extends RichTextEditorMediaUrlOptions {
  /** Allow embedding YouTube, Vimeo, and Bilibili URLs via `<iframe>`. Defaults to `true`. */
  allowEmbed?: boolean;
}

/** Combined file-upload and URL options for media insertion. */
export type RichTextEditorMediaOptions = RichTextEditorMediaFileOptions &
  RichTextEditorMediaUrlOptions;

export type RichTextEditorImageOptions =
  | boolean
  | RichTextEditorMediaUrlOptions
  | RichTextEditorMediaOptions;

export type RichTextEditorVideoOptions =
  | boolean
  | RichTextEditorVideoUrlOptions
  | (RichTextEditorMediaFileOptions & RichTextEditorVideoUrlOptions);

export interface NormalizedMediaConfig {
  allowEmbed: boolean;
  allowUrl: boolean;
  enabled: boolean;
  file: RichTextEditorMediaFileOptions | null;
  validateUrl?: (url: string) => boolean;
}

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+\-.]*:/u;
const URL_DOMAIN_RE = /^[^\s/]+\.[^\s/]+/u;
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/u;
const DIGITS_RE = /^\d+$/u;
const HEX_HASH_RE = /^[a-fA-F0-9]+$/u;
const BILIBILI_BVID_RE = /^BV[0-9A-Za-z]{10}$/u;
const BILIBILI_AVID_RE = /^av(?<aid>\d+)$/iu;

const SAFE_MEDIA_PROTOCOLS = new Set(["http:", "https:", "blob:"]);
const SAFE_EXTERNAL_PROTOCOLS = new Set(["http:", "https:"]);
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);
const BILIBILI_HOSTS = new Set(["bilibili.com", "www.bilibili.com", "m.bilibili.com"]);

const isRelativePath = (value: string) => value.startsWith("/") && !value.startsWith("//");

export const normalizeMediaUrl = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (isRelativePath(trimmed)) {
    return trimmed;
  }
  const candidate =
    !URL_SCHEME_RE.test(trimmed) && URL_DOMAIN_RE.test(trimmed) ? `https://${trimmed}` : trimmed;
  return URL.canParse(candidate) ? candidate : null;
};

const SAFE_DATA_IMAGE_PREFIXES = [
  "data:image/png;",
  "data:image/jpeg;",
  "data:image/jpg;",
  "data:image/gif;",
  "data:image/webp;",
  "data:image/avif;",
] as const;

const SAFE_DATA_VIDEO_PREFIXES = [
  "data:video/mp4;",
  "data:video/webm;",
  "data:video/ogg;",
] as const;

export const isSafeMediaSrc = (src: unknown, kind: MediaKind): src is string => {
  if (typeof src !== "string") {
    return false;
  }
  const trimmed = src.trim();
  if (!trimmed) {
    return false;
  }
  if (isRelativePath(trimmed)) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  if (kind === "image" && SAFE_DATA_IMAGE_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return true;
  }
  if (kind === "video" && SAFE_DATA_VIDEO_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return true;
  }
  const parsed = URL.parse(trimmed);
  return parsed !== null && SAFE_MEDIA_PROTOCOLS.has(parsed.protocol);
};

export const isSafeExternalMediaUrl = (url: string): boolean => {
  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }
  if (isRelativePath(trimmed)) {
    return true;
  }
  const parsed = URL.parse(trimmed);
  return parsed !== null && SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol);
};

const parsePositiveInt = (raw: string | null): string | null => {
  if (!raw || !DIGITS_RE.test(raw)) {
    return null;
  }
  const parsed = Math.trunc(Number(raw));
  return parsed > 0 ? String(parsed) : null;
};

const extractYouTubeId = (url: URL): string | null => {
  const host = url.hostname.toLowerCase();
  const [first, second] = url.pathname.split("/").filter(Boolean);

  if (host === "youtu.be") {
    return first ?? null;
  }
  if (!YOUTUBE_HOSTS.has(host)) {
    return null;
  }
  if (first === "watch") {
    return url.searchParams.get("v");
  }
  if (first === "embed" || first === "shorts") {
    return second ?? null;
  }
  return null;
};

const resolveYouTubeEmbed = (url: URL): VideoEmbedInfo | null => {
  const id = extractYouTubeId(url);
  if (!id || !YOUTUBE_ID_RE.test(id)) {
    return null;
  }
  const start = parsePositiveInt(url.searchParams.get("start") ?? url.searchParams.get("t"));
  const query = start ? `?start=${start}` : "";
  return {
    embedUrl: `https://www.youtube-nocookie.com/embed/${id}${query}`,
    provider: "youtube",
  };
};

const resolveVimeoEmbed = (url: URL): VideoEmbedInfo | null => {
  const host = url.hostname.toLowerCase();
  const [first, second] = url.pathname.split("/").filter(Boolean);

  let id: string | undefined;
  let hash: string | undefined;

  if (host === "vimeo.com" || host === "www.vimeo.com") {
    id = first;
    hash = second;
  } else if (host === "player.vimeo.com" && first === "video") {
    id = second;
    hash = url.searchParams.get("h") ?? undefined;
  } else {
    return null;
  }

  if (!id || !DIGITS_RE.test(id)) {
    return null;
  }
  const safeHash = hash && HEX_HASH_RE.test(hash) ? hash : null;
  const query = safeHash ? `?h=${safeHash}` : "";
  return {
    embedUrl: `https://player.vimeo.com/video/${id}${query}`,
    provider: "vimeo",
  };
};

const resolveBilibiliPlayerEmbed = (url: URL): VideoEmbedInfo | null => {
  if (url.pathname !== "/player.html") {
    return null;
  }
  const bvid = url.searchParams.get("bvid");
  const aid = url.searchParams.get("aid");
  const page = parsePositiveInt(url.searchParams.get("page") ?? url.searchParams.get("p"));
  const pageSuffix = page ? `&page=${page}` : "";

  if (bvid && BILIBILI_BVID_RE.test(bvid)) {
    return {
      embedUrl: `https://player.bilibili.com/player.html?bvid=${bvid}&high_quality=1&danmaku=0${pageSuffix}`,
      provider: "bilibili",
    };
  }
  if (aid && DIGITS_RE.test(aid)) {
    return {
      embedUrl: `https://player.bilibili.com/player.html?aid=${aid}&high_quality=1&danmaku=0${pageSuffix}`,
      provider: "bilibili",
    };
  }
  return null;
};

const resolveBilibiliEmbed = (url: URL): VideoEmbedInfo | null => {
  const host = url.hostname.toLowerCase();
  if (host === "player.bilibili.com") {
    return resolveBilibiliPlayerEmbed(url);
  }
  if (!BILIBILI_HOSTS.has(host)) {
    return null;
  }
  const [first, idSegment] = url.pathname.split("/").filter(Boolean);
  if (first !== "video" || !idSegment) {
    return null;
  }
  const page = parsePositiveInt(url.searchParams.get("p"));
  const pageSuffix = page ? `&page=${page}` : "";

  if (BILIBILI_BVID_RE.test(idSegment)) {
    return {
      embedUrl: `https://player.bilibili.com/player.html?bvid=${idSegment}&high_quality=1&danmaku=0${pageSuffix}`,
      provider: "bilibili",
    };
  }
  const avid = BILIBILI_AVID_RE.exec(idSegment)?.groups?.aid;
  if (avid) {
    return {
      embedUrl: `https://player.bilibili.com/player.html?aid=${avid}&high_quality=1&danmaku=0${pageSuffix}`,
      provider: "bilibili",
    };
  }
  return null;
};

export const resolveVideoEmbed = (rawUrl: unknown): VideoEmbedInfo | null => {
  if (typeof rawUrl !== "string") {
    return null;
  }
  const normalized = normalizeMediaUrl(rawUrl);
  if (!normalized || isRelativePath(normalized)) {
    return null;
  }
  const parsed = URL.parse(normalized);
  if (!parsed || !SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  return resolveYouTubeEmbed(parsed) ?? resolveVimeoEmbed(parsed) ?? resolveBilibiliEmbed(parsed);
};

const hasFileOptions = (
  value: Record<string, unknown>,
): value is Record<string, unknown> & RichTextEditorMediaFileOptions =>
  Array.isArray(value.accept) && typeof value.preview === "function";

export const normalizeImageConfig = (
  config: RichTextEditorImageOptions | undefined,
): NormalizedMediaConfig => {
  if (!config) {
    return { allowEmbed: false, allowUrl: false, enabled: false, file: null };
  }
  if (config === true) {
    return { allowEmbed: false, allowUrl: true, enabled: true, file: null };
  }
  const record = config as Record<string, unknown>;
  const file = hasFileOptions(record)
    ? {
        accept: record.accept,
        maxBytes: record.maxBytes,
        preview: record.preview,
      }
    : null;
  const allowUrl = config.allowUrl ?? true;
  return {
    allowEmbed: false,
    allowUrl,
    enabled: Boolean(file) || allowUrl,
    file,
    validateUrl: config.validateUrl,
  };
};

export const normalizeVideoConfig = (
  config: RichTextEditorVideoOptions | undefined,
): NormalizedMediaConfig => {
  if (!config) {
    return { allowEmbed: false, allowUrl: false, enabled: false, file: null };
  }
  if (config === true) {
    return { allowEmbed: true, allowUrl: true, enabled: true, file: null };
  }
  const record = config as Record<string, unknown>;
  const file = hasFileOptions(record)
    ? {
        accept: record.accept,
        maxBytes: record.maxBytes,
        preview: record.preview,
      }
    : null;
  const allowUrl = config.allowUrl ?? true;
  const allowEmbed = config.allowEmbed ?? true;
  return {
    allowEmbed,
    allowUrl,
    enabled: Boolean(file) || allowUrl,
    file,
    validateUrl: config.validateUrl,
  };
};

interface MediaPasteOptions {
  canPasteUrl?: (url: string, embed?: boolean) => boolean;
}

export const SafeImage = Image.extend<ImageOptions & MediaPasteOptions>({
  addAttributes() {
    return {
      ...this.parent?.(),
      src: {
        default: null,
        renderHTML: (attributes) =>
          isSafeMediaSrc(attributes.src, "image") ? { src: attributes.src } : {},
      },
    };
  },
  parseHTML() {
    return [
      {
        tag: "img[src]",
        getAttrs: (element) => {
          const src = element.getAttribute("src");
          if (!src || !isSafeExternalMediaUrl(src) || this.options.canPasteUrl?.(src) === false) {
            return false;
          }
          return {
            alt: element.getAttribute("alt"),
            height: element.getAttribute("height"),
            src,
            title: element.getAttribute("title"),
            width: element.getAttribute("width"),
          };
        },
      },
    ];
  },
  addInputRules() {
    return [
      nodeInputRule({
        find: imageInputRegex,
        type: this.type,
        getAttributes: (match) => {
          const [, , alt, src, title] = match;
          if (!src || !isSafeExternalMediaUrl(src) || this.options.canPasteUrl?.(src) === false) {
            return false;
          }
          return { alt, src, title };
        },
      }),
    ];
  },
});

export const Video = Node.create<MediaPasteOptions>({
  name: "video",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      src: { default: null },
      poster: { default: null },
      width: { default: null },
      height: { default: null },
    };
  },
  parseHTML() {
    const parseEmbed = (element: HTMLElement) => {
      const embed = resolveVideoEmbed(element.getAttribute("src"));
      if (!embed || this.options.canPasteUrl?.(embed.embedUrl, true) === false) {
        return false as const;
      }
      return { src: embed.embedUrl };
    };
    return [
      {
        tag: "video[src]",
        getAttrs: (element) => {
          const src = element.getAttribute("src");
          if (!isSafeMediaSrc(src, "video") || this.options.canPasteUrl?.(src) === false) {
            return false;
          }
          const poster = element.getAttribute("poster");
          return {
            height: element.getAttribute("height"),
            poster: isSafeMediaSrc(poster, "image") ? poster : null,
            src,
            width: element.getAttribute("width"),
          };
        },
      },
      {
        tag: "div[data-video-embed] iframe[src]",
        getAttrs: parseEmbed,
      },
      {
        tag: "iframe[src]",
        getAttrs: parseEmbed,
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    const { poster, src, ...rest } = HTMLAttributes as Record<string, unknown>;
    const embed = resolveVideoEmbed(src);
    if (embed) {
      return [
        "div",
        { "data-video-embed": embed.provider },
        [
          "iframe",
          mergeAttributes({
            allow:
              "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share",
            allowfullscreen: "true",
            loading: "lazy",
            referrerpolicy: "strict-origin-when-cross-origin",
            src: embed.embedUrl,
            title: `${embed.provider} video`,
          }),
        ],
      ];
    }

    const safeAttrs: Record<string, unknown> = {
      ...rest,
      controls: "",
      playsinline: "",
      preload: "metadata",
    };
    if (isSafeMediaSrc(src, "video")) {
      safeAttrs.src = src;
    }
    if (isSafeMediaSrc(poster, "image")) {
      safeAttrs.poster = poster;
    }
    return ["video", mergeAttributes(safeAttrs)];
  },
});
