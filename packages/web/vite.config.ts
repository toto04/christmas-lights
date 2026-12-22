import { defineConfig } from "vite";
import { resolve } from "node:path";

const server = process.env.XMAS_SERVER ?? "http://localhost:8080";

export default defineConfig({
  server: {
    host: true,
    proxy: { "/api": server, "/ws": { target: server.replace(/^http/, "ws"), ws: true } },
  },
  build: {
    rollupOptions: {
      input: { main: resolve(__dirname, "index.html"), calibrate: resolve(__dirname, "calibrate.html"), touchup: resolve(__dirname, "touchup.html") },
    },
  },
});
