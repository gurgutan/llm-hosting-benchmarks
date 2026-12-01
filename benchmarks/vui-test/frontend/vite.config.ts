import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const mockAuth = process.env.VUI_E2E_MOCK_AUTH === "1" ? {
  name: "e2e-disabled-auth",
  configureServer(server: import("vite").ViteDevServer) {
    server.middlewares.use("/api/v1/auth/session", (request, response, next) => {
      if (request.method !== "GET") return next();
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      response.end(JSON.stringify({ enabled: false, user: null, session_id: null, permissions: [] }));
    });
  },
} : null;

export default defineConfig({
  plugins: [react(), mockAuth],
  server: {
    proxy: {
      "/api": process.env.VITE_API_PROXY_TARGET ?? "http://127.0.0.1:8000",
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
  },
});
