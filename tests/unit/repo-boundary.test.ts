import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Repository boundary tests for the setup task (REQ-040).
 *
 * Every check runs against tracked files only, so ignored local files such as
 * .env.local, *.log, .next or local settings cannot affect the result.
 */

const root = fileURLToPath(new URL("../..", import.meta.url));

function read(relativePath: string): string {
  return readFileSync(resolve(root, relativePath), "utf8");
}

function exists(relativePath: string): boolean {
  return existsSync(resolve(root, relativePath));
}

const TRACKED_FILES = execFileSync("git", ["ls-files", "-z"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter((f) => f !== "" && exists(f));

const TEXT_EXT = /\.(ts|tsx|mts|mjs|css|md|json|ya?ml|example)$/;

// Every tracked text file except the lockfile is scanned for secret-shaped
// values, including the unit tests themselves.
const TEXT_FILES = TRACKED_FILES.filter(
  (f) =>
    (TEXT_EXT.test(f) || f === ".gitignore") && f !== "package-lock.json",
);

const PIN = /^\d+\.\d+\.\d+$/;

describe("REQ-040-AC1: app source is present and reproducible", () => {
  it("contains the skeleton source files", () => {
    for (const file of [
      "app/layout.tsx",
      "app/globals.css",
      "app/(public)/page.tsx",
      "lib/brand.ts",
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      "eslint.config.mjs",
      "vitest.config.mts",
      "next.config.ts",
    ]) {
      expect(exists(file), `${file} must exist`).toBe(true);
    }
  });

  it("keeps source files non-empty", () => {
    for (const file of [
      "app/layout.tsx",
      "app/(public)/page.tsx",
      "lib/brand.ts",
    ]) {
      expect(read(file).trim().length, `${file} is empty`).toBeGreaterThan(0);
    }
  });

  it("is marked private and cannot be published by accident", () => {
    const pkg = JSON.parse(read("package.json")) as Record<string, unknown>;
    expect(pkg.private).toBe(true);
    expect(pkg).not.toHaveProperty("publishConfig");
  });

  it("keeps the lockfile root in step with package.json", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const lock = JSON.parse(read("package-lock.json")) as {
      lockfileVersion: number;
      packages: Record<
        string,
        {
          version?: string;
          resolved?: string;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        }
      >;
    };
    expect(lock.lockfileVersion).toBeGreaterThanOrEqual(3);
    const rootEntry = lock.packages[""];
    expect(rootEntry.dependencies).toEqual(pkg.dependencies);
    expect(rootEntry.devDependencies).toEqual(pkg.devDependencies);
  });

  it("resolves every direct dependency in the lockfile to its pinned version", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const lock = JSON.parse(read("package-lock.json")) as {
      packages: Record<string, { version?: string }>;
    };
    const direct = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const [name, version] of Object.entries(direct)) {
      expect(PIN.test(version), `${name} pin`).toBe(true);
      expect(lock.packages[`node_modules/${name}`]?.version, `${name} locked`).toBe(
        version,
      );
    }
  });

  it("installs only from the public npm registry", () => {
    const lock = JSON.parse(read("package-lock.json")) as {
      packages: Record<string, { resolved?: string }>;
    };
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (entry.resolved === undefined) continue;
      expect(entry.resolved, `${path} source`).toMatch(
        /^https:\/\/registry\.npmjs\.org\//,
      );
    }
  });

  it("declares a Node engine that matches the README and CI", () => {
    const pkg = JSON.parse(read("package.json")) as {
      engines?: { node?: string };
    };
    expect(pkg.engines?.node).toBe(">=24");
    expect(read("README.md")).toMatch(/Node 24/);
    expect(read(".github/workflows/ci.yml")).toMatch(/node-version:\s*24\b/);
  });

  it("enables strict TypeScript", () => {
    const ts = JSON.parse(read("tsconfig.json")) as {
      compilerOptions: { strict?: boolean };
    };
    expect(ts.compilerOptions.strict).toBe(true);
  });

  it("limits unit test discovery to tests/unit", () => {
    expect(read("vitest.config.mts")).toContain("tests/unit/**/*.test.ts");
  });
});

describe("REQ-040-AC1: CI is self-contained and least-privilege", () => {
  const ci = read(".github/workflows/ci.yml");

  it("runs every check script that exists in package.json", () => {
    const pkg = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    const used = [...ci.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]);
    expect(used).toEqual(
      expect.arrayContaining(["lint", "typecheck", "test:unit", "build"]),
    );
    for (const script of used) {
      expect(pkg.scripts, `ci uses missing script ${script}`).toHaveProperty(script);
    }
  });

  it("installs from the lockfile before running checks", () => {
    expect(ci).toContain("npm ci");
    expect(ci).not.toMatch(/npm (install|i)\b/);
    expect(ci.indexOf("npm ci")).toBeLessThan(ci.indexOf("npm run lint"));
  });

  it("does not use secrets, privileged triggers or ignored failures", () => {
    expect(ci).not.toMatch(/secrets\./);
    expect(ci).not.toMatch(/pull_request_target/);
    expect(ci).not.toMatch(/continue-on-error/);
    expect(ci).toMatch(/permissions:\s*\n\s+contents:\s*read/);
  });

  it("does not persist checkout credentials", () => {
    expect(ci).toMatch(/persist-credentials:\s*false/);
  });

  it("uses only public actions pinned to a version tag or a commit SHA", () => {
    const uses = [...ci.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) {
      expect(action, action).toMatch(/^actions\/[\w-]+@(v\d+|[0-9a-f]{40})$/);
    }
    expect(ci).not.toMatch(/\.\.\//);
    expect(ci).not.toMatch(/submodules/);
  });
});

describe("REQ-040-AC2: structure and architecture are documented", () => {
  const architecture = read("docs/architecture.md");

  it("describes stack, layout, dependency direction and rules", () => {
    for (const heading of [
      "## Stack",
      "## Planned folder layout",
      "## Dependency direction",
      "## Rules that shape the design",
    ]) {
      expect(architecture, heading).toContain(heading);
    }
    expect(architecture).toContain("UI → Convex API → domain");
    for (const part of ["Next.js", "Clerk", "Convex", "n8n"]) {
      expect(architecture, part).toContain(part);
    }
  });

  it("names every top-level folder the project instructions define", () => {
    for (const folder of ["`app/`", "`convex/`", "`n8n/workflows/`", "`tests/`", "`docs/`", "`lib/`"]) {
      expect(architecture, folder).toContain(folder);
    }
  });

  it("states that later tasks add Convex, Clerk and n8n", () => {
    expect(architecture).toMatch(/added by later tasks/);
  });

  // GitHub heading anchors: lower case, punctuation other than hyphens and
  // underscores removed, spaces to hyphens; a repeated heading gets -1, -2 and so on.
  function headingAnchors(markdown: string): Set<string> {
    const anchors = new Set<string>();
    const seen = new Map<string, number>();
    let inFence = false;
    for (const line of markdown.split("\n")) {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      const heading = inFence ? null : /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
      if (heading === null) continue;
      const text = heading[1]
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/`/g, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .trim()
        .replace(/\s/g, "-");
      const count = seen.get(text) ?? 0;
      seen.set(text, count + 1);
      anchors.add(count === 0 ? text : `${text}-${count}`);
    }
    for (const m of markdown.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) anchors.add(m[1]);
    return anchors;
  }

  it("has relative links that resolve in README, docs and changelog", () => {
    const docs = TRACKED_FILES.filter(
      (f) => f.endsWith(".md") && (f === "README.md" || f === "CHANGELOG.md" || f.startsWith("docs/")),
    );
    expect(docs.length).toBeGreaterThanOrEqual(5);
    for (const doc of docs) {
      const links = [...read(doc).matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]);
      for (const link of links) {
        if (/^(https?:|mailto:|#)/.test(link)) continue;
        const target = resolve(root, dirname(doc), link.split("#")[0]);
        expect(existsSync(target), `${doc} -> ${link}`).toBe(true);
      }
    }
  });

  it("has relative links whose anchors match a heading in the target file", () => {
    const docs = TRACKED_FILES.filter((f) => f.endsWith(".md"));
    let checked = 0;
    for (const doc of docs) {
      const links = [...read(doc).matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]);
      for (const link of links) {
        if (/^(https?:|mailto:)/.test(link) || !link.includes("#")) continue;
        const [file, anchor] = link.split("#");
        if (anchor === "") continue;
        const target = file === "" ? resolve(root, doc) : resolve(root, dirname(doc), file);
        if (!existsSync(target) || !target.endsWith(".md")) continue;
        checked += 1;
        const anchors = headingAnchors(readFileSync(target, "utf8"));
        expect(anchors.has(decodeURIComponent(anchor).toLowerCase()), `${doc} -> ${link}`).toBe(true);
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it("links the README to the architecture, feature index and changelog", () => {
    const readme = read("README.md");
    expect(readme).toContain("(docs/architecture.md)");
    expect(readme).toContain("(docs/features/README.md)");
    expect(readme).toContain("(CHANGELOG.md)");
  });

  it("documents every script from package.json in the README", () => {
    const pkg = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    const readme = read("README.md");
    for (const script of Object.keys(pkg.scripts)) {
      expect(readme, script).toContain(`npm run ${script}`);
    }
  });

  it("indexes every feature note and the changelog references the setup note", () => {
    const index = read("docs/features/README.md");
    const notes = TRACKED_FILES.filter(
      (f) => f.startsWith("docs/features/") && f.endsWith(".md") && f !== "docs/features/README.md",
    );
    expect(notes.length).toBeGreaterThan(0);
    for (const note of notes) {
      expect(index, note).toContain(`(${note.replace("docs/features/", "")})`);
    }
    const changelog = read("CHANGELOG.md");
    expect(changelog).toContain("## [Unreleased]");
    expect(changelog).toContain("docs/features/TASK-SETUP-setup.md");
  });

  it("uses the same section order in the note, the index and the PR template", () => {
    const sections = [
      "Requirement",
      "Use cases",
      "Acceptance criteria",
      "What was implemented",
      "Out of scope and known limits",
      "Tests and evidence",
      "Follow-ups",
    ];
    const headingsOf = (text: string) =>
      [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());

    const note = headingsOf(read("docs/features/TASK-SETUP-setup.md"));
    expect(note).toEqual(sections);

    const template = headingsOf(read(".github/pull_request_template.md"));
    expect(template.slice(0, sections.length)).toEqual(sections);

    const index = read("docs/features/README.md");
    let last = -1;
    for (const section of sections) {
      const at = index.indexOf(section);
      expect(at, `index lists ${section}`).toBeGreaterThan(last);
      last = at;
    }
  });

  it("states the acceptance criteria in the feature note", () => {
    const lines = read("docs/features/TASK-SETUP-setup.md")
      .split("\n")
      .map((l) => l.trim().replace(/^- /, ""));
    for (const line of [
      "REQ-040-AC1: Private GitHub repository contains the app source.",
      "REQ-040-AC2: App structure and architecture are documented.",
      "REQ-040-AC3: No private build prompts, private logs or private planning records are committed.",
    ]) {
      expect(lines, line).toContain(line);
    }
  });
});

describe("REQ-040-AC3: no logs, local files or secret-shaped values are committed", () => {
  it("checks tracked files only", () => {
    // Ignored local files must never be part of the checked file list.
    if (exists(".env.local")) {
      expect(TRACKED_FILES).not.toContain(".env.local");
    }
    expect(TRACKED_FILES).toContain(".env.example");
    const otherEnvFiles = TRACKED_FILES.filter((f) => {
      const name = f.split("/").pop() ?? "";
      return /^\.env/.test(name) && f !== ".env.example";
    });
    expect(otherEnvFiles).toEqual([]);
    expect(TRACKED_FILES.some((f) => f.startsWith("node_modules/"))).toBe(false);
    expect(TRACKED_FILES.some((f) => f.startsWith(".next/"))).toBe(false);
    expect(TRACKED_FILES.some((f) => f.startsWith(".git/"))).toBe(false);
  });

  it("has no log or journal files", () => {
    const offenders = TRACKED_FILES.filter((f) => /\.(log|jsonl|ndjson)$/i.test(f));
    expect(offenders).toEqual([]);
  });

  it("has no local settings file in the tree", () => {
    expect(TRACKED_FILES).not.toContain(".claude/settings.local.json");
  });

  it("tracks no local tool guidance files: no CLAUDE.md, no AGENTS.md and nothing under .claude/", () => {
    const offenders = TRACKED_FILES.filter((f) => {
      const name = f.split("/").pop() ?? "";
      return name === "CLAUDE.md" || name === "AGENTS.md" || f === ".claude" || f.startsWith(".claude/");
    });
    expect(offenders).toEqual([]);
  });

  it("ignores local environment, build, log and local settings files", () => {
    const ignore = read(".gitignore").split("\n").map((l) => l.trim());
    for (const entry of [
      "node_modules/",
      ".next/",
      ".env",
      ".env.*",
      "!.env.example",
      ".convex/",
      "*.log",
      ".claude/settings.local.json",
    ]) {
      expect(ignore, entry).toContain(entry);
    }
    // The negation must come after the wildcard or it has no effect.
    expect(ignore.indexOf("!.env.example")).toBeGreaterThan(ignore.indexOf(".env.*"));
  });

  it("ignores local tool guidance files, under the local editor and tool settings comment", () => {
    const ignore = read(".gitignore").split("\n").map((l) => l.trim());
    const heading = ignore.indexOf("# local editor and tool settings");
    expect(heading).toBeGreaterThanOrEqual(0);
    for (const entry of ["CLAUDE.md", "AGENTS.md", ".claude/"]) {
      expect(ignore, entry).toContain(entry);
      expect(ignore.indexOf(entry), `${entry} sits under the local settings comment`).toBeGreaterThan(heading);
    }
    // No negation brings a guidance file back.
    expect(ignore.filter((l) => /^!.*(CLAUDE\.md|AGENTS\.md|\.claude)/.test(l))).toEqual([]);
  });

  it("git really ignores the guidance files and the local settings file", () => {
    const probes = ["CLAUDE.md", "AGENTS.md", "docs/CLAUDE.md", ".claude/rules/example.md", ".claude/settings.local.json"];
    const ignored = execFileSync("git", ["check-ignore", "--no-index", "--stdin"], {
      cwd: root,
      encoding: "utf8",
      input: probes.join("\n"),
    })
      .split("\n")
      .filter((l) => l !== "");
    expect(ignored.sort()).toEqual([...probes].sort());
  });

  it("keeps secret-shaped values out of the tree", () => {
    const patterns: RegExp[] = [
      /\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{8,}/,
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      /\bAKIA[0-9A-Z]{16}\b/,
      /\bgh[pousr]_[A-Za-z0-9]{20,}/,
      /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
      /\b[a-z0-9-]+\.convex\.(cloud|site)\b/,
    ];
    expect(TEXT_FILES.length).toBeGreaterThan(10);
    expect(TEXT_FILES).toContain("tests/unit/repo-boundary.test.ts");
    for (const file of TEXT_FILES) {
      const text = read(file);
      for (const pattern of patterns) {
        expect(text, `${file} matches ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it("keeps the environment example free of real values and public secrets", () => {
    const lines = read(".env.example")
      .split("\n")
      .filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
    const names = lines.map((l) => l.split("=")[0]);
    expect(new Set(names).size, "duplicate names").toBe(names.length);
    for (const line of lines) {
      expect(line, "no spaces or values").toMatch(/^[A-Z][A-Z0-9_]*=$/);
    }
    for (const name of names) {
      if (/SECRET|PRIVATE|TOKEN|PASSWORD/.test(name)) {
        expect(name, `${name} would be exposed to the browser`).not.toMatch(
          /^NEXT_PUBLIC_/,
        );
      }
    }
  });

  it("keeps the example file free of owner, role or trusted-flag inputs", () => {
    const names = read(".env.example")
      .split("\n")
      .filter((l) => /^[A-Z]/.test(l))
      .map((l) => l.split("=")[0]);
    expect(names.filter((n) => /TRUSTED|OWNER_ID|ROLE/.test(n))).toEqual([]);
  });
});
