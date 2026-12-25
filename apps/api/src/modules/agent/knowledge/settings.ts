import {
  knowledgeChunkOverlapSetting,
  knowledgeChunkSizeSetting,
  knowledgeChunkStrategySetting,
  knowledgeMinScorePercentSetting,
  knowledgeParentMaxCharsSetting,
  knowledgeRetrievalTopKSetting,
} from "@tenson/shared/settings";

import { resolveStrictSettings, type SettingsReader } from "../../settings/reader";

export async function chunkSettings(settings?: SettingsReader) {
  const values = settings
    ? await resolveStrictSettings(settings, {
        chunkStrategy: knowledgeChunkStrategySetting,
        chunkSize: knowledgeChunkSizeSetting,
        chunkOverlap: knowledgeChunkOverlapSetting,
        parentMaxChars: knowledgeParentMaxCharsSetting,
      })
    : {
        chunkStrategy: knowledgeChunkStrategySetting.defaultValue,
        chunkSize: knowledgeChunkSizeSetting.defaultValue,
        chunkOverlap: knowledgeChunkOverlapSetting.defaultValue,
        parentMaxChars: knowledgeParentMaxCharsSetting.defaultValue,
      };
  // Individual overrides can be reset independently of the paired window size.
  return {
    ...values,
    chunkOverlap: Math.min(values.chunkOverlap, Math.floor(values.chunkSize / 2)),
  };
}

export async function retrievalDefaults(settings: SettingsReader) {
  const [retrievalTopK, percent] = await Promise.all([
    settings.get(knowledgeRetrievalTopKSetting),
    settings.get(knowledgeMinScorePercentSetting),
  ]);
  return { retrievalTopK, minScore: percent > 0 ? percent / 100 : undefined };
}
