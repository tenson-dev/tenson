/**
 * Explicit opt-in toggle for demo/example showcase routes and sidebar entries.
 * Defaults to `false` so production Admin builds never expose `/components` or `/examples/attachments`.
 */
export function isDemoModulesEnabled(): boolean {
  return import.meta.env.VITE_ENABLE_DEMO_MODULES === "true";
}
