import { cn } from "cn";

export const mergePartClassName = <State>(
  baseClassName: string,
  className: string | ((state: State) => string | undefined) | undefined,
) =>
  typeof className === "function"
    ? (state: State) => cn(baseClassName, className(state))
    : cn(baseClassName, className);
