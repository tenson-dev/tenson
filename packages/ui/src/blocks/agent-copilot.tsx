import { type ReactNode, useId, useState } from "react";

import { Button } from "../components/button";
import { Field, FieldLabel } from "../components/field";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "../components/sheet";
import { Textarea } from "../components/textarea";

export function AgentCopilot({
  title,
  description,
  actions,
  children,
  onClose,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </SheetHeader>
        {children}
      </SheetContent>
    </Sheet>
  );
}

export function AgentComposer({
  labels,
  loading,
  streaming,
  onSend,
  onStop,
}: {
  labels: { message: string; send: string; stop: string };
  loading: boolean;
  streaming: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState("");
  return (
    <SheetFooter>
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!draft.trim() || loading || streaming) return;
          onSend(draft.trim());
          setDraft("");
        }}
      >
        <Field>
          <FieldLabel required htmlFor={id}>
            {labels.message}
          </FieldLabel>
          <Textarea
            id={id}
            required
            className="max-h-44"
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
          />
        </Field>
        {streaming ? (
          <Button className="justify-self-end" type="button" variant="outline" onClick={onStop}>
            {labels.stop}
          </Button>
        ) : (
          <Button className="justify-self-end" type="submit" disabled={loading || !draft.trim()}>
            {labels.send}
          </Button>
        )}
      </form>
    </SheetFooter>
  );
}
