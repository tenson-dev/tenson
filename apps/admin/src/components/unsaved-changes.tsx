import { useBlocker } from "@tanstack/react-router";
import { useUiLabels } from "@workspace/ui/lib/labels";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

type DirtyCheck = () => boolean;

const UnsavedForms = createContext<Set<DirtyCheck> | null>(null);

function hasUnsavedChanges(forms: ReadonlySet<DirtyCheck> | null) {
  return forms !== null && Array.from(forms).some((isDirty) => isDirty());
}

function useConfirmDiscard() {
  const { discardChanges } = useUiLabels("form", {});
  return () => window.confirm(discardChanges);
}

export function useConfirmLeave() {
  const forms = useContext(UnsavedForms);
  const confirm = useConfirmDiscard();
  return () => !hasUnsavedChanges(forms) || confirm();
}

export function useUnsavedChanges(isDirty: DirtyCheck) {
  const forms = useContext(UnsavedForms);
  useEffect(() => {
    if (!forms) return;
    forms.add(isDirty);
    return () => {
      forms.delete(isDirty);
    };
  }, [forms, isDirty]);
}

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const [forms] = useState(() => new Set<DirtyCheck>());
  const confirm = useConfirmDiscard();
  // A single blocker covers all mounted forms, including dialogs nested in a page form.
  useBlocker({
    shouldBlockFn: () => hasUnsavedChanges(forms) && !confirm(),
    enableBeforeUnload: () => hasUnsavedChanges(forms),
  });
  return <UnsavedForms value={forms}>{children}</UnsavedForms>;
}
