import preact from "@preact/preset-vite";
import { defineConfig } from "vitest/config";

// Far from UTC (CI's zone), so a date taken from the wrong one is noticed.
process.env.TZ = "Pacific/Kiritimati";

export default defineConfig({
  plugins: [preact()],
  test: {
    environment: "happy-dom",
    setupFiles: ["./test/setup.ts"],
    include: ["test/**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**", "dist/**", "dist-xdc/**"],
  },
});
