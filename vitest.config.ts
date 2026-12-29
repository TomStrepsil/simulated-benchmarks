import { defineConfig } from "vitest/config";

const PACKAGE_MANAGER_TESTS_TIMEOUT_MS = 30_000;

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    globals: true,
    testTimeout: PACKAGE_MANAGER_TESTS_TIMEOUT_MS
  }
});
