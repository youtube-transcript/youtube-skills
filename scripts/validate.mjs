#!/usr/bin/env node
// Validates the repository: SKILL.md frontmatter, plugin and marketplace manifests,
// cross references between skills, and every curl example against the API surface
// in scripts/api-surface.json (a subset of https://api.youtubetranscript.net/openapi.json).
// No dependencies. Run with `npm test` or `node scripts/validate.mjs`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { withShared } from "./sync-shared.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
let checks = 0;

function check(ok, message) {
  checks += 1;
  if (!ok) failures.push(message);
}

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(root, rel));

function readJson(rel) {
  try {
    return JSON.parse(read(rel));
  } catch (error) {
    check(false, `${rel}: not valid JSON (${error.message})`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Frontmatter
// ---------------------------------------------------------------------------

// No "license" key: ClawHub publishes every skill under MIT-0 and rejects conflicting terms in
// SKILL.md. The repository's MIT license stays in LICENSE and the plugin manifest.
const FRONTMATTER_KEYS = new Set(["name", "description", "compatibility", "metadata", "allowed-tools"]);
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function parseFrontmatter(rel, text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) {
    check(false, `${rel}: missing frontmatter block`);
    return null;
  }
  const data = {};
  for (const line of match[1].split("\n")) {
    if (!line.trim()) continue;
    const kv = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (!kv) {
      check(false, `${rel}: frontmatter line is not "key: value": ${line.slice(0, 60)}`);
      continue;
    }
    const [, key, raw] = kv;
    check(FRONTMATTER_KEYS.has(key), `${rel}: unknown frontmatter key "${key}"`);
    if (raw.startsWith('"')) {
      try {
        data[key] = JSON.parse(raw);
      } catch {
        check(false, `${rel}: "${key}" is not a valid double-quoted string`);
      }
    } else {
      check(!/: | #/.test(raw), `${rel}: "${key}" must be double-quoted (it contains ": " or " #")`);
      data[key] = raw;
    }
  }
  return data;
}

// ---------------------------------------------------------------------------
// ClawHub metadata
// ---------------------------------------------------------------------------

// ClawHub's security analysis flags environment variables a skill uses but does not declare, so a
// skill that mentions the API key declares both. Both are optional: the MCP route needs neither.
const SKILL_ENV_VARS = ["YTT_API_KEY", "YTT_BASE_URL"];

function checkClawHubMetadata(rel, raw, usesApi) {
  let metadata;
  try {
    metadata = JSON.parse(raw ?? "");
  } catch {
    check(false, `${rel}: metadata must be one line of JSON with an "openclaw" object`);
    return;
  }
  const openclaw = metadata?.openclaw;
  check(
    openclaw?.homepage === "https://youtubetranscript.net/skills",
    `${rel}: metadata.openclaw.homepage must be https://youtubetranscript.net/skills`,
  );
  if (!usesApi) {
    check(!openclaw?.primaryEnv && !openclaw?.envVars, `${rel}: declares an API key it does not use`);
    return;
  }
  check(openclaw?.primaryEnv === "YTT_API_KEY", `${rel}: metadata.openclaw.primaryEnv must be YTT_API_KEY`);
  check(!openclaw?.requires?.env, `${rel}: metadata.openclaw.requires.env would make the API key mandatory; declare it in envVars`);
  const declared = new Map((openclaw?.envVars ?? []).map((entry) => [entry.name, entry]));
  for (const name of SKILL_ENV_VARS) {
    const entry = declared.get(name);
    check(Boolean(entry), `${rel}: metadata.openclaw.envVars does not declare ${name}`);
    check(entry?.required === false, `${rel}: ${name} must be declared with required: false`);
    check(Boolean(entry?.description), `${rel}: ${name} needs a description`);
  }
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

const skillsDir = path.join(root, "skills");
const skillNames = fs
  .readdirSync(skillsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
check(skillNames.length > 0, "skills/: no skills found");

const MCP_TOOLS = new Set([
  "get_transcript",
  "get_video_info",
  "list_transcripts",
  "download_transcript",
  "create_batch",
  "get_batch",
  "export_batch",
  "get_usage",
  "search_youtube",
]);
const RESERVED_VARS = new Set(["LANG", "LANGUAGE", "LC_ALL", "PATH", "HOME", "USER", "SHELL", "TMPDIR", "PWD", "TERM"]);
const NON_ENGLISH_RE = /[぀-ヿ㐀-鿿가-힯Ѐ-ӿ؀-ۿ]/;

const surface = readJson("scripts/api-surface.json");
const surfacePaths = Object.keys(surface?.paths ?? {}).map((template) => ({
  template,
  regex: new RegExp(`^${template.replace(/\{[^}]+\}/g, "[^/]+")}$`),
}));

function findSurfacePath(apiPath) {
  const normalized = apiPath.replace(/\$\{\w+\}|\$\w+/g, "x").replace(/\{[^}]+\}/g, "x").replace(/\/+$/, "");
  return surfacePaths.find((entry) => entry.regex.test(normalized));
}

/** Join backslash continuations and lines that end with a pipe. */
function logicalLines(block) {
  const lines = block.replace(/\\\n\s*/g, " ").split("\n");
  const out = [];
  let carry = "";
  for (const line of lines) {
    const joined = carry ? `${carry} ${line.trim()}` : line;
    if (/\|\s*$/.test(joined)) {
      carry = joined;
    } else {
      out.push(joined);
      carry = "";
    }
  }
  if (carry) out.push(carry);
  return out;
}

function checkCurl(rel, line) {
  const url = /["']?\$API(\/v1\/[^"'?\s]*)(\?[^"'\s]*)?["']?/.exec(line);
  if (!url) return;
  const where = `${rel}: \`${line.trim().slice(0, 70)}...\``;
  const entry = findSurfacePath(url[1]);
  check(Boolean(entry), `${where} path ${url[1]} is not in the API`);
  if (!entry) return;

  const hasBody = /\s-d\s/.test(line);
  const forceGet = /\s-G\s/.test(line);
  const explicit = /-X\s+([A-Z]+)/.exec(line);
  const method = explicit ? explicit[1] : hasBody && !forceGet ? "POST" : "GET";
  const operation = surface.paths[entry.template][method];
  check(Boolean(operation), `${where} ${method} is not an operation of ${entry.template}`);
  if (!operation) return;

  const queryKeys = [];
  if (url[2]) for (const part of url[2].slice(1).split("&")) queryKeys.push(part.split("=")[0]);
  for (const m of line.matchAll(/--data-urlencode\s+["']([A-Za-z]+)=/g)) queryKeys.push(m[1]);
  for (const key of queryKeys) {
    check(operation.query.includes(key), `${where} query parameter "${key}" is not accepted by ${method} ${entry.template}`);
  }

  for (const m of line.matchAll(/-H\s+["']([A-Za-z-]+):/g)) {
    const header = m[1];
    const known = ["Authorization", "Content-Type", "Accept", ...operation.headers];
    check(known.includes(header), `${where} header "${header}" is not used by the API`);
  }

  if (hasBody) {
    const program = /jq -n[^']*'([^']*)'/.exec(line);
    const keys = program ? [...program[1].matchAll(/[{,]\s*([A-Za-z]+):/g)].map((m) => m[1]) : [];
    check(keys.length > 0, `${where} has a request body but no "jq -n '{...}'" to read its keys from`);
    for (const key of keys) {
      check(operation.body.includes(key), `${where} body field "${key}" is not accepted by ${method} ${entry.template}`);
    }
  } else if (method === "POST") {
    check(operation.body.length === 0, `${where} POST without a body, but ${entry.template} takes one`);
  }
}

const skillTexts = {};
for (const name of skillNames) {
  const rel = `skills/${name}/SKILL.md`;
  check(exists(rel), `${rel}: missing`);
  if (!exists(rel)) continue;
  const text = read(rel);
  skillTexts[name] = text;

  const fm = parseFrontmatter(rel, text);
  if (!fm) continue;
  check(fm.name === name, `${rel}: name "${fm.name}" must equal the directory name "${name}"`);
  check(NAME_RE.test(fm.name ?? ""), `${rel}: name "${fm.name}" must be lowercase letters, digits and single hyphens`);
  check((fm.name ?? "").length <= 64, `${rel}: name is longer than 64 characters`);
  check(typeof fm.description === "string" && fm.description.length > 0, `${rel}: description is missing`);
  check((fm.description ?? "").length <= 1024, `${rel}: description is ${(fm.description ?? "").length} characters (max 1024)`);
  check(!/[<>]/.test(fm.description ?? ""), `${rel}: description must not contain angle brackets`);
  check((fm.compatibility ?? "").length <= 500, `${rel}: compatibility is longer than 500 characters`);
  checkClawHubMetadata(rel, fm.metadata, /YTT_API_KEY/.test(text.replace(/^metadata:.*$/m, "")));
  check(withShared(text) === text, `${rel}: a shared section differs from shared/ (run npm run sync)`);
  check(!NON_ENGLISH_RE.test(text), `${rel}: contains non-English text (this repository is English only)`);
  check(!/ytt_[A-Za-z0-9_-]{16,}/.test(text), `${rel}: looks like it contains a real API key`);

  const body = text.replace(/^---\n[\s\S]*?\n---\n/, "");
  check(body.trim().length > 200, `${rel}: body is empty`);

  // Cross references to other skills.
  for (const m of body.matchAll(/`(youtube-[a-z-]+)`/g)) {
    check(skillNames.includes(m[1]), `${rel}: refers to unknown skill \`${m[1]}\``);
  }

  // MCP tool names.
  for (const m of body.matchAll(/`((?:get|list|download|create|export|search)_[a-z_]+)`/g)) {
    check(MCP_TOOLS.has(m[1]), `${rel}: refers to unknown MCP tool \`${m[1]}\``);
  }

  // Every /v1 path mentioned anywhere must exist.
  for (const m of body.matchAll(/\/v1\/[A-Za-z0-9_/{}$-]+/g)) {
    check(Boolean(findSurfacePath(m[0])), `${rel}: mentions ${m[0]}, which is not in the API`);
  }

  // Every script a command runs must ship with the skill.
  for (const m of body.matchAll(/python3 (scripts\/[\w.-]+)/g)) {
    check(exists(`skills/${name}/${m[1]}`), `${rel}: runs ${m[1]}, which is not in the skill`);
  }

  // Every curl example, checked against the API surface; every shell variable must be set
  // by an earlier block (or be one of the documented environment variables).
  const assigned = new Set(["YTT_API_KEY", "YTT_BASE_URL"]);
  for (const block of body.matchAll(/```bash\n([\s\S]*?)```/g)) {
    for (const m of block[1].matchAll(/^\s*([A-Z][A-Z0-9_]*)=/gm)) {
      check(!RESERVED_VARS.has(m[1]), `${rel}: a command block assigns ${m[1]}, which is a system variable`);
      assigned.add(m[1]);
    }
    for (const m of block[1].matchAll(/\bfor ([A-Z][A-Z0-9_]*) in\b/g)) assigned.add(m[1]);
    for (const m of block[1].matchAll(/\$\{?([A-Z][A-Z0-9_]*)/g)) {
      check(assigned.has(m[1]), `${rel}: a command block uses $${m[1]} before any block sets it`);
    }
    for (const line of logicalLines(block[1])) {
      if (/\bcurl\b/.test(line)) checkCurl(rel, line);
    }
  }
}

// ---------------------------------------------------------------------------
// Manifests
// ---------------------------------------------------------------------------

const plugin = readJson(".claude-plugin/plugin.json");
const marketplace = readJson(".claude-plugin/marketplace.json");

if (plugin) {
  check(NAME_RE.test(plugin.name ?? ""), "plugin.json: name must be kebab-case");
  check(/^\d+\.\d+\.\d+$/.test(plugin.version ?? ""), "plugin.json: version must be semver");
  check(Boolean(plugin.description), "plugin.json: description is missing");
  check(plugin.license === "MIT", "plugin.json: license must be MIT");
  const dirs = [].concat(plugin.skills ?? []);
  check(dirs.length > 0, "plugin.json: skills path is missing");
  const found = new Set();
  for (const dir of dirs) {
    check(typeof dir === "string" && dir.startsWith("./"), `plugin.json: skills path "${dir}" must start with ./`);
    const abs = path.join(root, dir);
    check(fs.existsSync(abs), `plugin.json: skills path "${dir}" does not exist`);
    if (!fs.existsSync(abs)) continue;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      check(fs.existsSync(path.join(abs, entry.name, "SKILL.md")), `plugin.json: ${dir}${entry.name} has no SKILL.md`);
      found.add(entry.name);
    }
  }
  check(
    JSON.stringify([...found].sort()) === JSON.stringify(skillNames),
    `plugin.json: skills found through the manifest (${[...found].join(", ")}) differ from skills/ (${skillNames.join(", ")})`,
  );
}

if (marketplace) {
  check(NAME_RE.test(marketplace.name ?? ""), "marketplace.json: name must be kebab-case");
  check(Boolean(marketplace.owner?.name), "marketplace.json: owner.name is missing");
  check(Array.isArray(marketplace.plugins) && marketplace.plugins.length > 0, "marketplace.json: plugins is empty");
  for (const entry of marketplace.plugins ?? []) {
    check(NAME_RE.test(entry.name ?? ""), `marketplace.json: plugin name "${entry.name}" must be kebab-case`);
    check(typeof entry.source === "string" && entry.source.startsWith("./"), `marketplace.json: source of ${entry.name} must start with ./`);
    if (typeof entry.source === "string") {
      const manifest = path.join(root, entry.source, ".claude-plugin/plugin.json");
      check(fs.existsSync(manifest), `marketplace.json: ${entry.source} has no .claude-plugin/plugin.json`);
    }
    if (plugin) {
      check(entry.name === plugin.name, `marketplace.json: plugin name "${entry.name}" differs from plugin.json "${plugin.name}"`);
      check(entry.version === plugin.version, `marketplace.json: version ${entry.version} differs from plugin.json ${plugin.version}`);
    }
  }
}

const pkg = readJson("package.json");
if (pkg && plugin) check(pkg.version === plugin.version, `package.json: version ${pkg.version} differs from plugin.json ${plugin.version}`);

// ---------------------------------------------------------------------------
// README
// ---------------------------------------------------------------------------

if (exists("README.md")) {
  const readme = read("README.md");
  check(!NON_ENGLISH_RE.test(readme), "README.md: contains non-English text");
  for (const name of skillNames) check(readme.includes(`\`${name}\``), `README.md: does not list the skill ${name}`);
  const installs = [
    "npx skills add youtube-transcript/youtube-skills",
    "/plugin marketplace add youtube-transcript/youtube-skills",
    `/plugin install ${plugin?.name}@${marketplace?.name}`,
    "~/.claude/skills",
    "https://youtubetranscript.net/skills",
    "https://youtubetranscript.net/account/api-keys",
  ];
  for (const needle of installs) check(readme.includes(needle), `README.md: missing "${needle}"`);
} else {
  check(false, "README.md: missing");
}
check(exists("LICENSE") && read("LICENSE").startsWith("MIT License"), "LICENSE: missing or not MIT");

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`FAILED: ${failures.length} of ${checks} checks`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}
console.log(`ok: ${checks} checks, ${skillNames.length} skills (${skillNames.join(", ")})`);
