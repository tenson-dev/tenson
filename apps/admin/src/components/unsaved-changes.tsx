import { useBlocker } from "@tanstack/react-router";
import { useUiLabels } from "@workspace/ui/lib/labels";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

const UnsavedForms = createContext<Set<symbol> | null>(null);

function useConfirmDiscard() {
  const { discardChanges } = useUiLabels("form", {});
  return () => window.confirm(discardChanges);
}

export function useConfirmLeave() {
  const forms = useContext(UnsavedForms);
  const confirm = useConfirmDiscard();
  return () => !forms?.size || confirm();
}

export function useUnsavedChanges(dirty: boolean) {
  const forms = useContext(UnsavedForms);
  useEffect(() => {
    if (!dirty || !forms) return;
    const form = Symbol();
    forms.add(form);
    return () => {
      forms.delete(form);
    };
  }, [dirty, forms]);
}

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const [forms] = useState(() => new Set<symbol>());
  const confirm = useConfirmDiscard();
  // A single blocker covers all mounted forms, including dialogs nested in a page form.
  useBlocker({
    shouldBlockFn: () => forms.size > 0 && !confirm(),
    enableBeforeUnload: () => forms.size > 0,
  });
  return <UnsavedForms value={forms}>{children}</UnsavedForms>;
}
