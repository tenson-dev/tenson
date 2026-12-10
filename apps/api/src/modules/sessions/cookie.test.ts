import { describe, expect, it } from "vitest";

import { createSessionCookie } from "./cookie";
import { generateToken } from "./token";

describe("Session Cookie", () => {
  it.each([
    { appUrl: "http://localhost:3000", name: "sid", secure: false },
    { appUrl: "https://admin.example.com", name: "__Host-sid", secure: true },
  ])("sets, reads, and clears only $name for $appUrl", ({ appUrl, name, secure }) => {
    const cookie = createSessionCookie(appUrl);
    const rawToken = generateToken();
    const otherName = secure ? "sid" : "__Host-sid";
    const attributes = ["Path=/", "HttpOnly", ...(secure ? ["Secure"] : []), "SameSite=Lax"];

    expect(cookie.set(rawToken, 604_800).split("; ")).toEqual([
      `${name}=${rawToken}`,
      "Max-Age=604800",
      ...attributes,
    ]);
    expect(cookie.read(new Headers({ cookie: `${otherName}=other; ${name}=${rawToken}` }))).toBe(
      rawToken,
    );
    expect(cookie.read(new Headers({ cookie: `${otherName}=other` }))).toBeUndefined();

    expect(cookie.clear().split("; ")).toEqual([`${name}=`, "Max-Age=0", ...attributes]);
    expect(cookie.read(new Headers({ cookie: `${name}=` }))).toBeUndefined();
    expect(cookie.read(new Headers())).toBeUndefined();
  });
});
