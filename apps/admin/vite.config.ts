import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const apiTarget =
  process.env.API_PROXY_TARGET ?? `http://127.0.0.1:${process.env.API_PORT ?? "3001"}`;

export default defineConfig({
  resolve: { tsconfigPaths: true },
  server: {
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: false,
        xfwd: true,
      },
      "/doc": {
        target: apiTarget,
        changeOrigin: false,
        xfwd: true,
      },
      "/reference": {
        target: apiTarget,
        changeOrigin: false,
        xfwd: true,
      },
    },
  },
  plugins: [tailwindcss(), tanstackStart(), viteReact()],
});
