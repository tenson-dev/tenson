import { defineActivityType } from "@tanstack/ai/client";
import { transcriptionActivityType, transcriptionProgress } from "@tenson/shared";

export const transcription = defineActivityType({
  activityType: transcriptionActivityType,
  contentSchema: transcriptionProgress,
});
