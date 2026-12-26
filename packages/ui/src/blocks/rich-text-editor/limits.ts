"use client";

import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, type PluginKey } from "@tiptap/pm/state";

import type { RichTextEditorLocale } from "./messages";
import type { RichTextEditorLimit } from "./settings";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const wordSegmenters: Record<RichTextEditorLocale, Intl.Segmenter> = {
  en: new Intl.Segmenter("en", { granularity: "word" }),
  ja: new Intl.Segmenter("ja", { granularity: "word" }),
  zh: new Intl.Segmenter("zh", { granularity: "word" }),
};

export const countGraphemes = (text: string) => {
  let count = 0;
  for (const _segment of segmenter.segment(text)) {
    count += 1;
  }
  return count;
};

export const countWords = (text: string, locale: RichTextEditorLocale) => {
  let count = 0;
  for (const segment of wordSegmenters[locale].segment(text)) {
    if (segment.isWordLike) {
      count += 1;
    }
  }
  return count;
};

const countNodeCharacters = (node: ProseMirrorNode) =>
  countGraphemes(node.textBetween(0, node.content.size, undefined, " "));

const countNodeWords = (node: ProseMirrorNode, locale: RichTextEditorLocale) =>
  countWords(node.textBetween(0, node.content.size, " ", " "), locale);

const docCharacterCounts = new WeakMap<ProseMirrorNode, number>();
const docWordCounts = new WeakMap<ProseMirrorNode, Partial<Record<RichTextEditorLocale, number>>>();

export const getDocumentCharacterCount = (editor: Editor) => {
  const { doc } = editor.state;
  const cached = docCharacterCounts.get(doc);
  if (cached !== undefined) {
    return cached;
  }
  const count = editor.storage.characterCount.characters();
  docCharacterCounts.set(doc, count);
  return count;
};

export const getDocumentWordCount = (editor: Editor, locale: RichTextEditorLocale) => {
  const { doc } = editor.state;
  const cachedByLocale = docWordCounts.get(doc);
  const cached = cachedByLocale?.[locale];
  if (cached !== undefined) {
    return cached;
  }
  const count = editor.storage.characterCount.words();
  if (cachedByLocale) {
    cachedByLocale[locale] = count;
  } else {
    docWordCounts.set(doc, { [locale]: count });
  }
  return count;
};

export const resolveLimit = (
  limit: RichTextEditorLimit | undefined,
  locale: RichTextEditorLocale,
): number | null => {
  const raw = typeof limit === "number" ? limit : limit?.[locale];
  return raw !== undefined && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : null;
};

const allowsCharacterLimit = (
  nextDoc: ProseMirrorNode,
  prevDoc: ProseMirrorNode,
  limit: number,
) => {
  const nextCount = countNodeCharacters(nextDoc);
  if (nextCount <= limit) {
    return true;
  }
  const prevCount = countNodeCharacters(prevDoc);
  return prevCount > limit && nextCount <= prevCount;
};

const allowsWordLimit = (
  nextDoc: ProseMirrorNode,
  prevDoc: ProseMirrorNode,
  limit: number,
  locale: RichTextEditorLocale,
) => {
  const nextWords = countNodeWords(nextDoc, locale);
  if (nextWords <= limit) {
    return true;
  }
  const prevWords = countNodeWords(prevDoc, locale);
  if (prevWords <= limit || nextWords > prevWords) {
    return false;
  }
  if (nextWords < prevWords) {
    return true;
  }
  return countNodeCharacters(nextDoc) <= countNodeCharacters(prevDoc);
};

export const createLimitPlugin = (
  key: PluginKey,
  options: {
    locale: RichTextEditorLocale;
    maxLength: number | null;
    maxWords: number | null;
  },
) =>
  new Plugin({
    key,
    filterTransaction: (transaction, state) => {
      if (!transaction.docChanged) {
        return true;
      }
      if (
        options.maxLength !== null &&
        !allowsCharacterLimit(transaction.doc, state.doc, options.maxLength)
      ) {
        return false;
      }
      if (
        options.maxWords !== null &&
        !allowsWordLimit(transaction.doc, state.doc, options.maxWords, options.locale)
      ) {
        return false;
      }
      return true;
    },
  });
