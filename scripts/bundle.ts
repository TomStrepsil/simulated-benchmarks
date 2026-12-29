import { build } from "esbuild";

// The worker, bundled into the image for every runtime: Node, Deno and Bun
// import it from their adapter's main.mjs, and bundle.mjs bundles it again
// with the harness and the package for a runtime that can't resolve them.
await build({
  entryPoints: ["src/simulation/worker.ts"],
  outfile: "image/worker.mjs",
  bundle: true,
  platform: "neutral",
  format: "esm",
  target: "es2022",
  legalComments: "linked",
  logLevel: "warning"
});
