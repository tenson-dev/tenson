if (import.meta.env.DEV && import.meta.env.VITE_ENABLE_WEBMCP === "true" && !import.meta.env.SSR) {
  void import("./webmcp");
}
