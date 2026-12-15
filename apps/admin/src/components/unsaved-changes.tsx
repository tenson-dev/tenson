import { useBlocker } from "@tanstack/react-router";
import { ConfirmDialog } from "@workspace/ui/blocks/confirm-dialog";
import { type UiLabelProps, useUiLabels } from "@workspace/ui/lib/labels";
import { useUiLocale } from "@workspace/ui/lib/locale";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type DirtyCheck = () => boolean;

interface UnsavedChangesContextValue {
  forms: Set<DirtyCheck>;
  confirmDiscard: () => Promise<boolean>;
}

const UnsavedChangesContext = createContext<UnsavedChangesContextValue | null>(null);

function hasUnsavedChanges(forms: ReadonlySet<DirtyCheck> | null) {
  return forms !== null && Array.from(forms).some((isDirty) => isDirty());
}

/**
 * Provides an imperative async confirmation backed by `@workspace/ui`'s `<ConfirmDialog>`
 * instead of blocking `window.confirm` dialogs.
 */
export function useDiscardConfirmDialog(options?: UiLabelProps<"form">) {
  const locale = useUiLocale(options?.locale);
  const text = useUiLabels("form", { locale, labels: options?.labels });
  const [open, setOpen] = useState(false);
  const pendingRef = useRef<PromiseWithResolvers<boolean> | null>(null);

  useEffect(
    () => () => {
      pendingRef.current?.resolve(false);
      pendingRef.current = null;
    },
    [],
  );

  const confirmDiscard = useCallback(() => {
    if (pendingRef.current) return pendingRef.current.promise;
    const deferred = Promise.withResolvers<boolean>();
    pendingRef.current = deferred;
    setOpen(true);
    return deferred.promise;
  }, []);

  const resolveDiscard = useCallback((confirmed: boolean) => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setOpen(false);
    pending?.resolve(confirmed);
  }, []);

  const dialog = (
    <ConfirmDialog
      cancelText={text.discardChangesCancel}
      confirmText={text.discardChangesConfirm}
      description={text.discardChanges}
      locale={locale}
      onConfirm={() => resolveDiscard(true)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) resolveDiscard(false);
      }}
      open={open}
      title={text.discardChangesTitle}
      variant="destructive"
    />
  );

  return { confirmDiscard, dialog };
}

export function useConfirmLeave() {
  const context = useContext(UnsavedChangesContext);
  return useCallback(async () => {
    if (!context || !hasUnsavedChanges(context.forms)) return true;
    return context.confirmDiscard();
  }, [context]);
}

export function useUnsavedChanges(isDirty: DirtyCheck) {
  const forms = useContext(UnsavedChangesContext)?.forms ?? null;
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
  const { confirmDiscard, dialog } = useDiscardConfirmDialog();
  const contextValue = useMemo(() => ({ forms, confirmDiscard }), [forms, confirmDiscard]);
  // A single blocker covers all mounted forms, including dialogs nested in a page form.
  useBlocker({
    shouldBlockFn: async () => hasUnsavedChanges(forms) && !(await confirmDiscard()),
    enableBeforeUnload: () => hasUnsavedChanges(forms),
  });
  return (
    <UnsavedChangesContext value={contextValue}>
      {children}
      {dialog}
    </UnsavedChangesContext>
  );
}
