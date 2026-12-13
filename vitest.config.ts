import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@devrelay/core": path.resolve(__dirname, "./packages/core/src/index.ts"),
    },
  },
  test: {
    globals: true,
    environment: "node",
    testTimeout: 20000,
    include: ["packages/**/*.test.ts", "src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
