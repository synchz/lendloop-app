import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ERRORS_FILE, NOTIFY_FILE, ROOT, WORKFLOW_DIR, type Workflow } from "./support";

/*
 * Boundaries of the static rules that scripts/validate-workflows.mjs applies to Code
 * node source and to the export envelope: the high-entropy literal rule (length 32 and
 * entropy 4.2 per character), the readEnv rule (a second function, an arrow function,
 * bracket access to process.env) and the meta block and instance id rules. Each case
 * replaces the source of one Code node with a small synthetic source, so the result
 * depends on that source alone, and a control run shows the same file passes.
 * REQ-041-AC1, REQ-041-AC2, REQ-025-AC5. No real keys: every literal is made up here.
 */

const SCRIPT = join(ROOT, "scripts", "validate-workflows.mjs");
const SECRET_NAME = ["LENDLOOP", "WEBHOOK", "SECRET"].join("_");

type Files = Record<string, Workflow & Record<string, unknown>>;

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("LENDLOOP_")) delete env[key];
  return env;
}

function validateCopy(change: (files: Files) => void) {
  const dir = mkdtempSync(join(tmpdir(), "lendloop-code-rules-"));
  try {
    cpSync(WORKFLOW_DIR, dir, { recursive: true });
    const files: Files = {};
    for (const name of readdirSync(dir)) files[name] = JSON.parse(readFileSync(join(dir, name), "utf8")) as Files[string];
    change(files);
    for (const [name, workflow] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(workflow, null, 2));
    const result = spawnSync(process.execPath, [SCRIPT, "--dir", dir], { cwd: ROOT, encoding: "utf8", env: childEnv(), timeout: 60_000 });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Replaces the source of the first Code node of the error workflow. */
function withSource(source: string) {
  return validateCopy((files) => {
    const node = files[ERRORS_FILE].nodes.find((candidate) => candidate.type.endsWith(".code"));
    if (!node) throw new Error("no Code node");
    node.parameters.jsCode = source;
  });
}

function withLiteral(literal: string, quote: "'" | '"' | "`" = "'") {
  return withSource(`const kept = ${quote}${literal}${quote};\nreturn [{ json: { kept: 1 } }];`);
}

function expectPass(result: { status: number | null; output: string }) {
  expect(result.output).toContain("validate:workflows ok");
  expect(result.status).toBe(0);
}

function expectFail(result: { status: number | null; output: string }, fragment: string) {
  expect(result.status).not.toBe(0);
  expect(result.status).not.toBeNull();
  expect(result.output.toLowerCase()).toContain(fragment.toLowerCase());
  expect(result.output).not.toContain("validate:workflows ok");
}

// 32 characters, all different: 5 bits per character.
const DISTINCT_32 = ["Zq8Lw3Rt", "Vn5Kx2Jd", "Hc7Bm4Fy", "Gp9Ts6Aa"].join("");
// 32 characters, 20 different (12 twice, 8 once): 4.25 bits per character, just above 4.2.
const ENTROPY_4_25 = "abcdefghijk1abcdefghijk1mnopqrst";
// 32 characters, 18 different (14 twice, 4 once): 4.125 bits per character, just below 4.2.
const ENTROPY_4_125 = "abcdefghijk123abcdefghijk123mnop";

describe("the control: the synthetic source itself is accepted", () => {
  it("passes with no literal at all", () => {
    expectPass(withSource("return [{ json: { ok: 1 } }];"));
  });
});

describe("high-entropy literal: length", () => {
  it("refuses 32 characters", () => {
    expect(DISTINCT_32).toHaveLength(32);
    expectFail(withLiteral(DISTINCT_32), "high-entropy");
  });

  it("accepts 31 characters of the same kind", () => {
    expect(DISTINCT_32.slice(0, 31)).toHaveLength(31);
    expectPass(withLiteral(DISTINCT_32.slice(0, 31)));
  });

  it("refuses 64 characters", () => {
    expectFail(withLiteral(DISTINCT_32 + DISTINCT_32.split("").reverse().join("")), "high-entropy");
  });
});

describe("high-entropy literal: entropy per character", () => {
  it("refuses 4.25 bits per character, above the 4.2 threshold", () => {
    expect(ENTROPY_4_25).toHaveLength(32);
    expectFail(withLiteral(ENTROPY_4_25), "high-entropy");
  });

  it("accepts 4.125 bits per character, below the threshold", () => {
    expect(ENTROPY_4_125).toHaveLength(32);
    expectPass(withLiteral(ENTROPY_4_125));
  });

  it("accepts a repeated pattern of the right length and kind", () => {
    expectPass(withLiteral("a1b2".repeat(8)));
  });
});

describe("high-entropy literal: quoting", () => {
  it.each([
    ["single quotes", "'"],
    ["double quotes", '"'],
    ["backticks", "`"],
  ] as const)("refuses it in %s", (_name, quote) => {
    expectFail(withLiteral(DISTINCT_32, quote), "high-entropy");
  });

  // Known limit of the text check (docs/features/TASK-QUALITY.md): the scan takes the whole
  // template text, which holds "$", "{" and "}", so it is not made of key characters.
  // This pins today's behaviour; it is not a statement that the case is safe.
  it("known limit: a template literal with a substitution next to the literal is not flagged", () => {
    expectPass(withSource(`const part = 1;\nconst kept = \`${DISTINCT_32}\${part}\`;\nreturn [{ json: { kept } }];`));
  });

  it("refuses it when it is the argument of a call", () => {
    expectFail(withSource(`const kept = String('${DISTINCT_32}');\nreturn [{ json: { kept } }];`), "high-entropy");
  });

  it("refuses it after a literal that is not a key", () => {
    expectFail(withSource(`const a = 'a sentence, with spaces';\nconst kept = "${DISTINCT_32}";\nreturn [{ json: { a, kept } }];`), "high-entropy");
  });
});

describe("high-entropy literal: characters that make it something else", () => {
  it("refuses key characters other than letters and digits", () => {
    const text = "Zq8Lw3RtVn5Kx2JdHc7Bm4Fy_p9-s6+=";
    expect(text).toHaveLength(32);
    expectFail(withLiteral(text), "high-entropy");
  });

  it("accepts a text with a space inside", () => {
    const text = "Zq8Lw3RtVn5Kx2JdHc7Bm4Fy Gp9Ts6A";
    expect(text).toHaveLength(32);
    expectPass(withLiteral(text));
  });

  it("accepts a text with a dot, which is not a key character", () => {
    expectPass(withLiteral(`${DISTINCT_32}.`));
  });

  it("accepts a path that starts with a slash", () => {
    const text = `/${DISTINCT_32.slice(1)}`;
    expect(text).toHaveLength(32);
    expectPass(withLiteral(text));
  });

  it("accepts letters only and digits only", () => {
    expectPass(withLiteral("QwErTyUiOpAsDfGhJkLzXcVbNmZxCvBn"));
    expectPass(withLiteral("90817263544536271809918273645546"));
  });
});

describe("the signing secret is read only through readEnv", () => {
  const READ_ENV = "function readEnv(name) { return $env[name]; }";

  it("accepts the secret and another setting read through readEnv, with or without spaces", () => {
    expectPass(
      withSource(
        `${READ_ENV}\nconst a = readEnv('${SECRET_NAME}');\nconst b = readEnv( "${SECRET_NAME}" );\nconst c = readEnv('LENDLOOP_CONVEX_SITE_URL');\nreturn [{ json: { n: a && b && c ? 1 : 0 } }];`,
      ),
    );
  });

  it("accepts a quoted brace inside readEnv, so the body is still found", () => {
    expectPass(withSource(`function readEnv(name) { const close = '}'; return $env[name] || close; }\nreturn [{ json: { v: readEnv('X') } }];`));
  });

  it("accepts names that only contain $env or process", () => {
    expectPass(withSource("const $environment = 1;\nconst my$env = 2;\nconst processed = { env: 3 };\nreturn [{ json: { a: $environment + my$env + processed.env } }];"));
  });

  it("refuses a second readEnv function that reads $env, because only the first is taken out", () => {
    expectFail(
      withSource(`${READ_ENV}\nfunction readEnv(other) { return $env[other]; }\nreturn [{ json: { v: readEnv('X') } }];`),
      "outside readEnv",
    );
  });

  it("refuses $env used after a proper readEnv function", () => {
    expectFail(withSource(`${READ_ENV}\nconst v = $env.SOME_SETTING;\nreturn [{ json: { v } }];`), "outside readEnv");
  });

  it("refuses readEnv written as an arrow function, which is not the function that is allowed", () => {
    expectFail(withSource("const readEnv = (name) => $env[name];\nreturn [{ json: { v: readEnv('X') } }];"), "outside readEnv");
  });

  it("refuses readEnv written as a function expression", () => {
    expectFail(withSource("const readEnv = function (name) { return $env[name]; };\nreturn [{ json: { v: readEnv('X') } }];"), "outside readEnv");
  });

  it.each([
    ["process.env with a dot", "const v = process.env.SOME_SETTING;"],
    ["process.env with spaces around the dot", "const v = process . env . SOME_SETTING;"],
    ["process.env with a bracket after it", "const v = process.env['SOME_SETTING'];"],
    ["process with a bracket for env", "const v = process['env'];"],
    ["process with a bracket and a variable", "const key = 'env';\nconst v = process[key];"],
  ])("refuses %s", (_name, line) => {
    expectFail(withSource(`${READ_ENV}\n${line}\nreturn [{ json: { v: 1 } }];`), "outside readEnv");
  });

  it("refuses the secret's name in a call that is not readEnv, and in a template literal call", () => {
    expectFail(withSource(`${READ_ENV}\nconst v = readEnvLater('${SECRET_NAME}');\nreturn [{ json: { v } }];`), "names the signing secret");
    expectFail(withSource(`${READ_ENV}\nconst v = readEnv(\`${SECRET_NAME}\`);\nreturn [{ json: { v } }];`), "names the signing secret");
  });

  it("refuses the secret's name inside a comment, because the check reads text", () => {
    expectFail(withSource(`${READ_ENV}\n// ${SECRET_NAME}\nreturn [{ json: { v: 1 } }];`), "names the signing secret");
  });

  it("names the file and the node but not the code", () => {
    const result = withSource(`${READ_ENV}\nconst v = process.env.SOME_SETTING_VALUE_XYZ;\nreturn [{ json: { v } }];`);
    expectFail(result, ERRORS_FILE);
    expect(result.output).toContain("Code node");
    expect(result.output).not.toContain("SOME_SETTING_VALUE_XYZ");
  });
});

describe("a meta block", () => {
  const set = (value: unknown) => validateCopy((files) => void (files[NOTIFY_FILE].meta = value));

  it("is accepted when it is null", () => {
    expectPass(set(null));
  });

  it.each([
    ["an empty object", {}],
    ["an object with a flag", { templateCredsSetupCompleted: true }],
    ["an empty array", []],
    ["false", false],
    ["zero", 0],
    ["an empty string", ""],
  ])("is refused when it is %s", (_name, value) => {
    expectFail(set(value), "meta block");
  });

  it("is refused in every export, not only the first", () => {
    for (const file of [NOTIFY_FILE, ERRORS_FILE]) {
      const result = validateCopy((files) => void (files[file].meta = {}));
      expectFail(result, file);
    }
  });

  it("is refused together with an instance id, and neither value is printed", () => {
    const result = set({ instanceId: "synthetic-instance-nested-value" });
    expectFail(result, "meta block");
    expectFail(result, "instance id");
    expect(result.output).not.toContain("synthetic-instance-nested-value");
  });
});

describe("an instance id", () => {
  const VALUE = "synthetic-instance-deep-value";

  it("is refused at the top of an export, also with null meta", () => {
    const result = validateCopy((files) => {
      files[NOTIFY_FILE].meta = null;
      files[NOTIFY_FILE].instanceId = VALUE;
    });
    expectFail(result, "instance id");
    expect(result.output).not.toContain(VALUE);
  });

  it("is refused in the settings", () => {
    expectFail(validateCopy((files) => void (files[NOTIFY_FILE].settings.instanceId = VALUE)), "instance id");
  });

  it("is refused deep inside node parameters, and the place is named", () => {
    const result = validateCopy((files) => {
      const nodes = files[ERRORS_FILE].nodes;
      nodes[nodes.length - 1].parameters.options = { deep: { instanceId: VALUE } };
    });
    expectFail(result, "instance id");
    expect(result.output).toContain("parameters.options.deep.instanceId");
    expect(result.output).not.toContain(VALUE);
  });

  it("is refused inside an array of objects", () => {
    const result = validateCopy((files) => {
      const nodes = files[ERRORS_FILE].nodes;
      nodes[nodes.length - 1].parameters.list = [{ fine: 1 }, { inner: { instanceId: VALUE } }];
    });
    expectFail(result, "instance id");
    expect(result.output).toContain("list[1].inner.instanceId");
  });

  it("is refused whatever the case of the key, and with an empty value", () => {
    expectFail(validateCopy((files) => void (files[NOTIFY_FILE].settings.InstanceID = VALUE)), "instance id");
    expectFail(validateCopy((files) => void (files[NOTIFY_FILE].settings.instanceId = "")), "instance id");
  });
});
