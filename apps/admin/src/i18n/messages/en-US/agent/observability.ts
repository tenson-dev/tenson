export default {
  title: "Observability",
  description:
    "Configure external trace and evaluation collectors (Phoenix / Langfuse). Changes take effect immediately without restarting. Deployment defaults apply until saved here.",
  envFallbackNotice:
    "Currently using deployment defaults ({collectors}). Saving settings below will take over.",
  phoenixTitle: "Arize Phoenix",
  phoenixDescription: "Collects agent traces and enables trace links in Agent Run details.",
  phoenixEnabled: "Enable Phoenix",
  phoenixEndpoint: "Collector URL",
  phoenixApiKey: "API key",
  langfuseTitle: "Langfuse",
  langfuseDescription: "Collects agent traces and evaluation scores.",
  langfuseEnabled: "Enable Langfuse",
  langfuseBaseUrl: "Base URL",
  langfusePublicKey: "Public key",
  langfuseSecretKey: "Secret key",
  keepKey: "Leave blank to keep the saved key or enter a new one to replace it.",
  clearKey: "Clear saved key",
  changeKey: "Replace or clear the saved key when changing the URL.",
  saved: "Observability settings saved and applied.",
  saveFailed: "Could not save observability settings.",
};
