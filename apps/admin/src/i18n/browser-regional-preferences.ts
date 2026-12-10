import type { RegionalPreferencesController } from "./regional-preferences-controller";

type BrowserRegionalPreferences = Pick<
  RegionalPreferencesController,
  "getHeaders" | "getPresentation"
>;

let active: BrowserRegionalPreferences | undefined;

/** The document binds its controller on the client before descendant queries subscribe. */
export function bindBrowserRegionalPreferences(controller: BrowserRegionalPreferences): () => void {
  active = controller;
  return () => {
    if (active === controller) active = undefined;
  };
}

export function getBrowserApiHeaders(): Record<string, string> {
  return active?.getHeaders() ?? {};
}

export function getBrowserPresentation() {
  if (!active) throw new Error("The Admin document must initialize regional preferences");
  return active.getPresentation();
}
