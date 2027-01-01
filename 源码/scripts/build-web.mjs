import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const read = (path) => readFile(new URL("../src/" + path, import.meta.url), "utf8");

// Only the fixed, browser-safe modules below. Wrap each in its own scope;
// reject new import forms instead of silently introducing runtime dependencies.
async function inline(path, name) {
  const names = [];
  const code = (await read(path))
    .replace(/^import (\{[^}]+\}) from "\.\/(filters|rules)\.mjs";/gm, "const $1 = $2;")
    .replace(/^import (\{[^}]+\}) from "\.\.\/\.\.\/core\/rules\.mjs";/gm, "const $1 = rules;")
    .replace(/^import (\{[^}]+\}) from "\.\.\/\.\.\/core\/practice\.mjs";/gm, "const $1 = examples;")
    .replace(/^export ((?:async )?function|const) (\w+)/gm, (_, kind, key) => {
      names.push(key);
      return kind + " " + key;
    });
  if (/^\s*(import|export)\b|\bnode:|<\/script/i.test(code.replace(/^\/\/.*$/gm, "")))
    throw new Error("请检查网页模块依赖：" + path);
  return `const ${name} = (() => {\n${code}\nreturn { ${names.join(", ")} };\n})();`;
}

export async function buildWeb() {
  const styles = await Promise.all([
    read("renderer/styles/base.css"), read("renderer/styles/rule-editor.css"), read("web/style.css"),
  ]);
  const scripts = await Promise.all([
    inline("core/filters.mjs", "filters"),
    inline("core/rules.mjs", "rules"),
    inline("core/mapping.mjs", "mapping"),
    inline("core/playlist-export.mjs", "playlist"),
    inline("core/practice.mjs", "examples"),
    inline("renderer/modules/rule-editor.js", "editor"),
    read("web/app.js"),
  ]);
  const script = `"use strict";\n${scripts.join("\n")}`.replace(/\r\n?/g, "\n");
  const digest = createHash("sha256").update(script).digest("base64");
  return (await read("web/index.html"))
    .replace("SCRIPT_HASH", digest)
    .replace("/* styles */", () => styles.join("\n"))
    .replace("/* app */", () => script);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = resolve(process.argv[2] || "dist/BeatSpider.html");
  const html = await buildWeb();
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, html);
  console.log(output);
}
