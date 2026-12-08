import { execFileSync } from "node:child_process";

const PATCH_LIMIT = 30_000;
const TRUNCATED = `\n\n[diff truncated at ${PATCH_LIMIT} characters]`;
const MAX_INPUT = 512 * 1024;
const commit = /^[0-9a-f]{40}$/;
const editorPackages = ["@tiptap/core", "@tiptap/pm"];
const version =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const validVersion = (v) =>
  v === null || (typeof v === "string" && v.length <= 64 && version.test(v));

export function editorLockChanges(before, after) {
  const locked = (lock, name) => {
    if (!lock) return null;
    const entry = lock.packages ? lock.packages[`node_modules/${name}`] : lock.dependencies?.[name];
    if (!entry) return null;
    if (typeof entry.version !== "string" || !validVersion(entry.version)) {
      throw new Error("Invalid editor package version");
    }
    return entry.version;
  };
  return editorPackages.flatMap((name) => {
    const from = locked(before, name),
      to = locked(after, name);
    return from === to ? [] : [{ name, from, to }];
  });
}

function validEditorChanges(changes) {
  return (
    Array.isArray(changes) &&
    changes.length <= editorPackages.length &&
    changes.every(
      (c) =>
        c &&
        Object.keys(c).sort().join(",") === "from,name,to" &&
        editorPackages.includes(c.name) &&
        validVersion(c.from) &&
        validVersion(c.to) &&
        c.from !== c.to,
    ) &&
    new Set(changes.map((c) => c.name)).size === changes.length
  );
}

export function attachedVerification(args, mode, dataMode, port) {
  const attach = args.includes("--attach-cdp");
  if (
    attach !== args.includes("--diff-stdin") ||
    (attach && (mode !== "verify-diff" || dataMode !== "demo" || port !== "9223"))
  ) {
    throw new Error(
      "Attached verification requires verify-diff, demo, CDP port 9223 and Git scope on stdin",
    );
  }
  return attach;
}

export function readAgenticDiffScope(repoRoot) {
  const git = (...args) =>
    execFileSync("git", ["--no-replace-objects", ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 8 * 1024 * 1024,
    });
  try {
    const sha = git("rev-parse", "--verify", "HEAD^{commit}").trim();
    const base = git("merge-base", "origin/main", sha).trim();
    if (!commit.test(base) || !commit.test(sha)) throw new Error();
    const range = `${base}..${sha}`;
    const diff = (...options) => git("diff", "--no-ext-diff", "--no-textconv", ...options, range);
    const files = diff("--name-only").trim() || "(none)";
    const shortstat = diff("--shortstat").trim() || "(no changes)";
    const patch = diff("--unified=40") || "(no patch)";
    const readLock = (rev) =>
      git("ls-tree", rev, "--", "package-lock.json").trim()
        ? JSON.parse(git("show", `${rev}:package-lock.json`))
        : null;
    return {
      sha,
      base,
      files,
      shortstat,
      patch: patch.length > PATCH_LIMIT ? patch.slice(0, PATCH_LIMIT) + TRUNCATED : patch,
      editorChanges: files.split("\n").includes("package-lock.json")
        ? editorLockChanges(readLock(base), readLock(sha))
        : [],
    };
  } catch {
    throw new Error("Cannot derive agentic scope from the local Git checkout");
  }
}

export async function readAttachedDiffScope(input) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    const buf = Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_INPUT) throw new Error("Attached Git scope is too large");
    chunks.push(buf);
  }
  try {
    const scope = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (
      !scope ||
      typeof scope !== "object" ||
      Object.keys(scope).sort().join(",") !== "base,editorChanges,files,patch,sha,shortstat" ||
      !validEditorChanges(scope.editorChanges) ||
      typeof scope.sha !== "string" ||
      !commit.test(scope.sha) ||
      typeof scope.base !== "string" ||
      !commit.test(scope.base) ||
      typeof scope.files !== "string" ||
      !scope.files.trim() ||
      (scope.editorChanges.length > 0 && !scope.files.split("\n").includes("package-lock.json")) ||
      scope.files.length > 32_768 ||
      scope.files === "(none)" ||
      scope.files === "(diff failed)" ||
      scope.files.includes("\0") ||
      typeof scope.shortstat !== "string" ||
      !scope.shortstat.trim() ||
      scope.shortstat.length > 512 ||
      typeof scope.patch !== "string" ||
      !scope.patch.startsWith("diff --git ") ||
      (scope.patch.length > PATCH_LIMIT &&
        (scope.patch.length !== PATCH_LIMIT + TRUNCATED.length || !scope.patch.endsWith(TRUNCATED)))
    )
      throw new Error();
    return scope;
  } catch {
    throw new Error("Invalid attached Git scope");
  }
}
