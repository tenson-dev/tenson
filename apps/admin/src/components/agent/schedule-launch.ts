import { createContext } from "react";
export type ScheduleRequest = { threadId: string; text: string };
export const ScheduleLaunch = createContext<{
  start: (text: string) => void;
  request?: ScheduleRequest;
  consumed: () => void;
} | null>(null);
