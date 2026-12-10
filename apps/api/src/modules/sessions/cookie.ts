import { parse, serialize } from "hono/utils/cookie";

export function createSessionCookie(appUrl: string) {
  const secure = new URL(appUrl).protocol === "https:";
  const name = secure ? "__Host-sid" : "sid";

  function set(rawToken: string, maxAge: number): string {
    return serialize(name, rawToken, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure,
      maxAge,
    });
  }

  return {
    read(headers: Headers): string | undefined {
      return parse(headers.get("cookie") ?? "", name)[name] || undefined;
    },
    set,
    clear: () => set("", 0),
  };
}
