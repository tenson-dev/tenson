export const LINK_PROTOCOLS = ["http", "https", "mailto"];

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+\-.]*:/u;
const URL_DOMAIN_RE = /^[^\s/]+\.[^\s/]+/u;

export function withDefaultProtocol(raw: string): string {
  const value = raw.trim();
  return !URL_SCHEME_RE.test(value) && URL_DOMAIN_RE.test(value) ? `https://${value}` : value;
}

function parseLink(raw: unknown): URL | null {
  const url = typeof raw === "string" ? URL.parse(raw.trim()) : null;
  return url && LINK_PROTOCOLS.includes(url.protocol.slice(0, -1)) ? url : null;
}

export const isAllowedLink = (href: string) => parseLink(href) !== null;

// 链接弹窗可以补全裸域名，Tiptap 判断已有 href 时必须使用原地址。
export const normalizeLinkHref = (raw: string) => parseLink(withDefaultProtocol(raw))?.href ?? null;
