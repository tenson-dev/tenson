import type { LocalizedCatalogs } from "../index";
import en from "./en-US";
import ja from "./ja-JP";
import zh from "./zh-CN";

export const sharedMessages = {
  "zh-CN": zh,
  "en-US": en,
  "ja-JP": ja,
} satisfies LocalizedCatalogs<typeof zh>;
