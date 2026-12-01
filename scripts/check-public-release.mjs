import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const files = execFileSync("git", ["ls-files", "-z"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);
const errors = [];
if (!files.length)
  errors.push("No tracked files to review; stage the release first.");
const forbidden =
  /(^|\/)(?:node_modules|\.next|\.local-[^/]*|\.public-release|artifacts|evidence|logs|backups|recordings|\.aws|\.ssh)\/|\.(?:db|sqlite3?|dump|bak|log|xlsx?|mp4|webm|zip|lecpack|pem|key)$/i;
const credential =
  /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[0-9A-Za-z-]{15,}|-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----)/;
for (const name of files) {
  if (
    forbidden.test(name) ||
    (/(^|\/)(?:\.env(?:\..*)?|[^/]+\.env)$/.test(name) &&
      !name.endsWith(".env.example"))
  )
    errors.push(`${name}: private/generated path`);
  const absolute = path.join(root, name);
  if (!fs.existsSync(absolute)) {
    errors.push(`${name}: missing tracked file`);
    continue;
  }
  const text = fs.readFileSync(absolute, "utf8");
  if (credential.test(text))
    errors.push(`${name}: possible credential (value redacted)`);
  if (/n8n-local\/(?:workflows|v2)\/.*\.json$/.test(name)) {
    const workflow = JSON.parse(text);
    if (
      workflow.active ||
      Object.keys(workflow.pinData ?? {}).length ||
      workflow.staticData
    )
      errors.push(`${name}: active or private workflow state`);
    if (
      workflow.nodes?.some(
        (node) => node.credentials && Object.keys(node.credentials).length,
      )
    )
      errors.push(`${name}: service credential reference`);
  }
  if (name.endsWith(".md")) {
    for (const match of text.matchAll(
      /\[[^\]\n]*\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g,
    )) {
      const link = match[1].split("#")[0];
      if (!link || /^(?:https?:|mailto:|#)/.test(link)) continue;
      if (
        !fs.existsSync(
          path.resolve(path.dirname(absolute), decodeURIComponent(link)),
        )
      )
        errors.push(`${name}: missing link ${link}`);
    }
  }
}
const pkg = JSON.parse(
  fs.readFileSync(path.join(root, "package.json"), "utf8"),
);
for (const [name, command] of Object.entries(pkg.scripts)) {
  for (const match of command.matchAll(
    /\bscripts\/[\w/.-]+\.(?:mjs|js|ps1)/g,
  )) {
    if (!fs.existsSync(path.join(root, match[0])))
      errors.push(`package.json ${name}: missing ${match[0]}`);
  }
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `Public release checks passed for ${files.length} tracked files.`,
  );
