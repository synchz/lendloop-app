import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL("./", import.meta.url));

export default defineConfig({
  resolve: {
    // Mirrors the "@/*" path mapping in tsconfig.json.
    alias: [{ find: /^@\//, replacement: root }],
  },
  test: {
    environment: "node",
    include: [
      "tests/unit/**/*.test.ts",
      "tests/identity/**/*.test.ts",
      "tests/domain/**/*.test.ts",
      "tests/public/**/*.test.ts",
      "tests/tools/**/*.test.ts",
      "tests/outbox/**/*.test.ts",
      "tests/requests/**/*.test.ts",
      "tests/loans/**/*.test.ts",
      "tests/admin/**/*.test.ts",
      "tests/integration/**/*.test.ts",
      "tests/automation/**/*.test.ts",
      "tests/dispatch/**/*.test.ts",
      "tests/overdue/**/*.test.ts",
    ],
    server: {
      deps: {
        // convex-test must be processed by Vitest to run Convex functions.
        inline: ["convex-test"],
      },
    },
  },
});
