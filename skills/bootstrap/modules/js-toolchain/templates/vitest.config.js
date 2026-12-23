import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.js"],
    passWithNoTests: true,
    coverage: {
      provider: "v8",
      include: ["**/*.{js,mjs}"],
      exclude: [".github/**", "dist/**", "test/**", "e2e/**", "*.config.js", "*.conf.js"],
      reporter: ["text", "lcov"],
    },
  },
});
