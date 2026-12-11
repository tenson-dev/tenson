import { pathToFileURL } from "node:url";

import { type MessageFormatElement, parse, TYPE } from "@formatjs/icu-messageformat-parser";

import adminEn from "../apps/admin/src/i18n/messages/en-US";
import adminJa from "../apps/admin/src/i18n/messages/ja-JP";
import adminZh from "../apps/admin/src/i18n/messages/zh-CN";
import apiEn from "../apps/api/src/i18n/messages/en-US";
import apiJa from "../apps/api/src/i18n/messages/ja-JP";
import apiZh from "../apps/api/src/i18n/messages/zh-CN";
import { messages as webMessages } from "../apps/web/src/i18n/messages";
import { ui as webUi } from "../apps/web/src/i18n/ui";
import {
  DEFAULT_LOCALE,
  type LocalizedCatalogs,
  type MessageCatalog,
  SUPPORTED_LOCALES,
} from "../packages/shared/src/i18n";
import { sharedMessages } from "../packages/shared/src/i18n/messages";

function flattenMessages(catalog: MessageCatalog, prefix = ""): Array<[string, string]> {
  return Object.entries(catalog).flatMap(([name, content]): Array<[string, string]> => {
    const key = prefix + name;
    return typeof content === "string" ? [[key, content]] : flattenMessages(content, key + ".");
  });
}

function icuArguments(elements: readonly MessageFormatElement[]): Set<string> {
  const variables = new Set<string>();
  for (const element of elements) {
    if (element.type === TYPE.literal || element.type === TYPE.pound) continue;
    variables.add(element.value);

    const children =
      element.type === TYPE.tag
        ? element.children
        : element.type === TYPE.select || element.type === TYPE.plural
          ? Object.values(element.options).flatMap(({ value }) => value)
          : [];
    for (const name of icuArguments(children)) variables.add(name);
  }
  return variables;
}

export function checkCatalogs(
  layer: string,
  catalogs: LocalizedCatalogs<MessageCatalog>,
): string[] {
  const parsed = SUPPORTED_LOCALES.map((locale) => ({
    locale,
    messages: new Map(flattenMessages(catalogs[locale])),
  }));
  const canonical = new Map(flattenMessages(catalogs[DEFAULT_LOCALE]));
  const expectedArguments = new Map<string, string>();
  const problems: string[] = [];
  for (const { locale, messages } of parsed) {
    for (const key of canonical.keys()) {
      if (!messages.has(key)) problems.push(`${layer}/${locale}: missing key "${key}"`);
    }
    for (const [key, message] of messages) {
      const location = `${layer}/${locale}/${key}`;
      if (!canonical.has(key)) problems.push(`${location}: unexpected key`);
      if (message.trim() === "") {
        problems.push(`${location}: empty translation`);
        continue;
      }
      try {
        const variables = JSON.stringify([...icuArguments(parse(message))].sort());
        if (locale === DEFAULT_LOCALE) {
          expectedArguments.set(key, variables);
        } else if (expectedArguments.has(key) && expectedArguments.get(key) !== variables) {
          problems.push(
            `${location}: ICU arguments ${variables} differ from ${expectedArguments.get(key)}`,
          );
        }
      } catch (error) {
        problems.push(`${location}: invalid ICU message (${String(error)})`);
      }
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = [
    ...checkCatalogs("shared", sharedMessages),
    ...checkCatalogs("web", webMessages),
    ...checkCatalogs("web-ui", webUi),
    ...checkCatalogs("admin", { "zh-CN": adminZh, "en-US": adminEn, "ja-JP": adminJa }),
    ...checkCatalogs("api", { "zh-CN": apiZh, "en-US": apiEn, "ja-JP": apiJa }),
  ];
  if (problems.length > 0) {
    process.stderr.write(problems.join("\n") + "\n");
    process.exitCode = 1;
  } else {
    process.stdout.write(
      "Shared, Admin, Web, and API catalogs have matching Locale keys and ICU arguments.\n",
    );
  }
}
