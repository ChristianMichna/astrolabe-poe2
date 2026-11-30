import { defineConfig, type Plugin } from "vitest/config";
import react from "@vitejs/plugin-react";
import { answerReferenceApi } from "./reference/reference-api";

/**
 * `pnpm dev:reference`: answers the guide pages' API calls from the stored reference builds
 * (evals/reference-builds), so a change to text, layout or gear shows with hot reload and
 * without a server, Path of Building or a run.
 */
function referenceApi(): Plugin {
  return {
    name: "astrolabe-reference-api",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const answer = answerReferenceApi(req.method ?? "GET", req.url ?? "/");
        if (answer === undefined) return next();
        res.statusCode = answer.status;
        if (answer.bytes !== undefined) {
          res.setHeader("content-type", answer.contentType ?? "application/octet-stream");
          res.end(answer.bytes);
          return;
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(answer.body));
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === "reference" ? [referenceApi()] : [])],
  // Electron loads the build from disk (file://), so asset paths stay relative.
  base: "./",
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}", "reference/**/*.test.ts"],
    setupFiles: ["src/test-setup.ts"],
  },
}));
