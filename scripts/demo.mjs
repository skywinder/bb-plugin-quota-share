import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const { outputFiles } = await build({
  entryPoints: ["demo/preview.tsx"],
  platform: "browser",
  jsx: "automatic",
  bundle: true,
  minify: true,
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
});
const source = outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const license = readFileSync("node_modules/react/LICENSE", "utf8");
const template = readFileSync("demo/index.html", "utf8");
const html = template.replace(
  '<script src="./preview.js"></script>',
  () => "<script>/* React & React DOM\n" + license + "*/\n" + source + "</script>",
);
mkdirSync("release", { recursive: true });
writeFileSync("release/Quota-Share-demo.html", html);
