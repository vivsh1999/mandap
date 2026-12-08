import { defineConfig } from "vitest/config";

// Unit tests cover the pure business rules and run in plain Node.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"] }
});
