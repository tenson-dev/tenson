"use client";

import * as React from "react";

// Handlers must not see a discarded render. Read only from events or effects
// declared after this hook, once the committed value has been published.
export function useCommittedRef<T>(value: T) {
  const ref = React.useRef(value);
  React.useEffect(() => {
    ref.current = value;
  });
  return ref;
}
