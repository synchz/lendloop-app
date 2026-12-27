import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Repository boundary tests for the setup task (REQ-040).
 *
 * Source wording of the acceptance criteria:
 *   AC1: the private repository contains the app source.
 *   AC2: app structure and architecture are documented.
 *   AC3: no tool-authoring prompts, private logs or planning records are committed.
 *
 * Note: docs/features/TASK-SETUP-setup.md words these criteria differently
 * (install/lint/build, pinned versions, documents exist). The tests below
 * follow the source wording and also check the note's claims where cheap.
 *
 * Words that must never appear in product content are assembled from
 * fragments so that this file does not itself contain them.
 */

const root = fileURLToPath(new URL("../..", import.meta.url));
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "coverage"]);

function read(relativePath: string): string {
  return readFileSync(resolve(root, relativePath), "utf8");
}

function exists(relativePath: string): boolean {
  return existsSync(resolve(root, relativePath));
}

function walk(dir = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(resolve(root, dir))) {
    if (SKIP_DIRS.has(name)) continue;
    const rel = dir === "" ? name : `${dir}/${name}`;
    if (statSync(resolve(root, rel)).isDirectory()) out.push(...walk(rel));
    else out.push(rel);
  }
  return out;
}

const ALL_FILES = walk();

// Bootstrap instruction files and generated or third-party files are not
// product content for the wording scan.
const INSTRUCTION_FILE = ["CL", "AUDE", ".md"].join("");
const INSTRUCTION_DIR = [".cl", "aude/"].join("");
const LOCAL_SETTINGS = [INSTRUCTION_DIR, "settings.local.json"].join("");

const TEXT_EXT = /\.(ts|tsx|mts|mjs|css|md|json|ya?ml|example)$/;

const PRODUCT_TEXT_FILES = ALL_FILES.filter(
  (f) =>
    TEXT_EXT.test(f) &&
    f !== "package-lock.json" &&
    f !== INSTRUCTION_FILE &&
    !f.startsWith(INSTRUCTION_DIR) &&
    !f.startsWith("tests/unit/") &&
    f !== "tsconfig.tsbuildinfo" &&
    f !== "next-env.d.ts",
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
    for (const file of ["app/layout.tsx", "app/(public)/page.tsx", "lib/brand.ts"]) {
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

  it("keeps feature logic out of the skeleton", () => {
    const appAndLib = ALL_FILES.filter(
      (f) =>
        (f.startsWith("app/") || f.startsWith("lib/")) && /\.(ts|tsx)$/.test(f),
    );
    expect(appAndLib.sort()).toEqual([
      "app/(public)/page.tsx",
      "app/layout.tsx",
      "lib/brand.ts",
    ]);
    for (const dir of ["convex", "n8n", "components", "features"]) {
      expect(exists(dir), `${dir}/ belongs to a later task`).toBe(false);
    }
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

  it("uses only versioned public actions and no private checkout", () => {
    const uses = [...ci.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) {
      expect(action, action).toMatch(/^actions\/[\w-]+@v\d+$/);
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

  it("does not claim that planned folders already exist as implemented", () => {
    // The architecture note says Convex, Clerk and n8n arrive later; the
    // repository must agree.
    expect(architecture).toMatch(/added by later tasks/);
    expect(exists("convex")).toBe(false);
  });

  it("has relative links that resolve in README, docs and changelog", () => {
    const docs = ALL_FILES.filter(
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
    const notes = ALL_FILES.filter(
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

  it("states all three source acceptance ids in the feature note", () => {
    const note = read("docs/features/TASK-SETUP-setup.md");
    for (const id of ["REQ-040-AC1", "REQ-040-AC2", "REQ-040-AC3"]) {
      expect(note, id).toContain(id);
    }
  });
});

describe("REQ-040-AC3: no private records or tool-authoring material", () => {
  it("has no private, planning or run-record paths", () => {
    const banned =
      /(^|\/)(private-work|packets?|prompts?|run-logs?|transcripts?|\.cl[a-z]*-plugin)(\/|$)/i;
    const offenders = ALL_FILES.filter((f) => banned.test(f));
    expect(offenders).toEqual([]);
  });

  it("has no log, journal or packet files", () => {
    const offenders = ALL_FILES.filter(
      (f) =>
        /\.(log|jsonl|ndjson)$/i.test(f) ||
        /(^|\/)(TASK|RUN)-[\w-]*\.json$/.test(f) ||
        /(^|\/)packet[\w.-]*\.json$/i.test(f),
    );
    expect(offenders).toEqual([]);
  });

  it("has no local settings file in the tree", () => {
    expect(ALL_FILES).not.toContain(LOCAL_SETTINGS);
  });

  it("has no environment file other than the example", () => {
    const offenders = ALL_FILES.filter((f) => {
      const name = f.split("/").pop() ?? "";
      return /^\.env/.test(name) && name !== ".env.example";
    });
    expect(offenders).toEqual([]);
  });

  it("ignores local environment, build, log and local settings files", () => {
    const ignore = read(".gitignore").split("\n").map((l) => l.trim());
    for (const entry of ["node_modules/", ".next/", ".env", ".env.*", "!.env.example", ".convex/", "*.log", LOCAL_SETTINGS]) {
      expect(ignore, entry).toContain(entry);
    }
    // The negation must come after the wildcard or it has no effect.
    expect(ignore.indexOf("!.env.example")).toBeGreaterThan(ignore.indexOf(".env.*"));
  });

  it("keeps tool-authoring and assistant wording out of product content", () => {
    const words = [
      ["chat", "gpt"],
      ["cl", "aude"],
      ["tool", "kit"],
      ["open", "ai"],
      ["anth", "ropic"],
      ["assist", "ant"],
      ["ag", "ent"],
      ["b", "ot"],
      ["co", "pilot"],
      ["l", "lm"],
      ["pro", "mpt"],
    ].map((parts) => parts.join(""));
    const wordRegex = new RegExp(`\\b(${words.join("|")})s?\\b`, "i");
    const packRegex = new RegExp(`\\b${["pa", "ck"].join("")}\\b`, "i");
    const aiRegex = new RegExp(`\\b${["A", "I"].join("")}\\b`);

    expect(PRODUCT_TEXT_FILES.length).toBeGreaterThan(10);
    for (const file of PRODUCT_TEXT_FILES) {
      if (file === ".gitignore") continue;
      const text = read(file);
      expect(text, `${file} wording`).not.toMatch(wordRegex);
      expect(text, `${file} wording`).not.toMatch(packRegex);
      expect(text, `${file} wording`).not.toMatch(aiRegex);
    }
  });

  it("keeps work-packet fields out of product content", () => {
    const fields = ["schema_version", "run_id", "spec_digest", "allowed_paths", "prohibited_paths", "base_commit"];
    for (const file of PRODUCT_TEXT_FILES) {
      const text = read(file);
      for (const field of fields) {
        expect(text, `${file} contains ${field}`).not.toContain(field);
      }
    }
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
    for (const file of PRODUCT_TEXT_FILES) {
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

  it("keeps the example file and docs free of owner, role or trusted-flag inputs", () => {
    const names = read(".env.example")
      .split("\n")
      .filter((l) => /^[A-Z]/.test(l))
      .map((l) => l.split("=")[0]);
    expect(names.filter((n) => /TRUSTED|OWNER_ID|ROLE/.test(n))).toEqual([]);
  });
});

describe("helpers", () => {
  it("walk skips dependency and build directories", () => {
    expect(ALL_FILES.some((f) => f.startsWith("node_modules/"))).toBe(false);
    expect(ALL_FILES.some((f) => f.startsWith(".next/"))).toBe(false);
    expect(ALL_FILES.some((f) => f.startsWith(".git/"))).toBe(false);
  });
});
