#!/usr/bin/env node
// Copies shared/<name>.md between the `<!-- shared:<name> -->` markers of every SKILL.md that has
// them. Each skill is installed on its own, so the text has to be in each file; edit it in shared/
// and run `npm run sync`. scripts/validate.mjs fails when a copy differs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function withShared(text) {
  return text.replace(
    /(<!-- shared:([a-z-]+) -->\n)[\s\S]*?(<!-- \/shared:\2 -->)/g,
    (_match, open, name, close) =>
      `${open}${fs.readFileSync(path.join(root, "shared", `${name}.md`), "utf8")}${close}`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const name of fs.readdirSync(path.join(root, "skills"))) {
    const file = path.join(root, "skills", name, "SKILL.md");
    const text = fs.readFileSync(file, "utf8");
    const next = withShared(text);
    if (next !== text) {
      fs.writeFileSync(file, next);
      console.log(`updated ${name}`);
    }
  }
}
