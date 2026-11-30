/**
 * Unit tests (npm test): the logic that turns Dynatrace rows into numbers,
 * and the text of every DQL query. They run without Dynatrace and without a
 * browser; the Dynatrace SDKs are replaced by the stand-ins in tests/app/mock.
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@dynatrace-sdk/client-query": here("./tests/app/mock/query.ts"),
      "@dynatrace-sdk/client-document": here("./tests/app/mock/document.ts"),
    },
  },
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
  },
});
