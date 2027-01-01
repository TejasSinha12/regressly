import { defineConfig } from "vitest/config";

// many tests start the built CLI several times, which takes more than vitest's 5 seconds on a busy machine
export default defineConfig({ test: { testTimeout: 30_000 } });
