import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import solid from "vite-plugin-solid";

const root = fileURLToPath(new URL(".", import.meta.url));
const [outDir, ...targets] = process.argv.slice(2);
const entries = {
  app: { entry: "browser.mjs", format: "iife", file: "app.js" },
  client: { entry: "app.mjs", format: "cjs", file: "client.cjs" },
  visual: { entry: "test-fixtures/visual.mjs", format: "iife", file: "visual.js" },
};

if (!outDir || !targets.length || targets.some((name) => !Object.hasOwn(entries, name))) {
  throw new Error("Usage: node build-web.mjs OUT_DIR app|client|visual [...]");
}

for (const name of targets) {
  const { entry, format, file } = entries[name];
  const outputs = await build({
    root,
    configFile: false,
    envFile: false,
    publicDir: false,
    plugins: [solid({ hot: false, solid: { delegateEvents: false } })],
    resolve: { conditions: ["browser", "production"] },
    build: {
      outDir: resolve(outDir),
      emptyOutDir: false,
      sourcemap: false,
      minify: name === "app",
      target: "es2022",
      commonjsOptions: { include: [/node_modules/, /^.*\/web\/[^/]+\.js$/] },
      lib: {
        name: "Exponential",
        entry: resolve(root, entry),
        formats: [format],
        fileName: () => file,
      },
      rollupOptions: { output: { inlineDynamicImports: true } },
      write: false,
    },
    logLevel: "warn",
  });
  const artifacts = [outputs].flat().flatMap(({ output }) => output);
  if (artifacts.length !== 1 || artifacts[0].fileName !== file || artifacts[0].type !== "chunk") {
    throw new Error(`Expected only ${file} from the ${name} build`);
  }
  await mkdir(resolve(outDir), { recursive: true });
  await writeFile(resolve(outDir, file), artifacts[0].code);
}
