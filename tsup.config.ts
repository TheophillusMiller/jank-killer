import { readFileSync, writeFileSync } from "node:fs";
import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm"],
    dts: true,
    sourcemap: true,
    clean: true,
    treeshake: true,
    target: "node20",
    platform: "node",
    outDir: "dist",
  },
  {
    entry: ["src/cli.ts"],
    format: ["esm"],
    dts: false,
    sourcemap: true,
    clean: false,
    treeshake: true,
    target: "node20",
    platform: "node",
    outDir: "dist",
    banner: {
      js: "#!/usr/bin/env node",
    },
    async onSuccess() {
      const cliPath = "dist/cli.js";
      const content = readFileSync(cliPath, "utf8").replace(/\r\n/g, "\n");
      writeFileSync(cliPath, content, "utf8");
    },
  },
]);
