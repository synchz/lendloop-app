import { describe, expect, it } from "vitest";

import { NOTIFY_FILE, codeOf, extractShared, firstJson, loadWorkflow, runCode } from "./support";

/*
 * The shared canonical JSON helper judges what a plain object is without the
 * functions the n8n task runner replaces. Every value is built inside the node, so
 * it belongs to the same realm as the helper, in plain Node and under the task
 * runner overrides. REQ-025-AC1, REQ-025-AC2, REQ-030-AC3, REQ-033-AC1.
 */

const block = extractShared(codeOf(loadWorkflow(NOTIFY_FILE), "Verify request"));

async function canonicalOf(expression: string, taskRunner: boolean, before = ""): Promise<unknown> {
  const code = `${block}\n${before}\nreturn [{ json: { out: canonical(${expression}) } }];`;
  const result = await runCode(code, { taskRunner });
  return firstJson(result).out;
}

const ACCEPTED: Array<[string, string, string]> = [
  ["an empty object", "{}", "{}"],
  ["an empty array", "[]", "[]"],
  ["nested empty containers", "[[], {}]", "[[],{}]"],
  ["a null-prototype object", "Object.create(null)", "{}"],
  ["an object created from Object.prototype", "Object.create(Object.prototype)", "{}"],
  ["an object with an own constructor key", "{ constructor: 1 }", '{"constructor":1}'],
  ["an object with own keys named like Object.prototype methods", "{ toString: 1, hasOwnProperty: 2 }", '{"hasOwnProperty":2,"toString":1}'],
  ["parsed JSON with an own __proto__ key holding an object", `JSON.parse('{"__proto__":{"a":1}}')`, '{"__proto__":{"a":1}}'],
  ["parsed JSON with an own constructor object", `JSON.parse('{"constructor":{"prototype":1}}')`, '{"constructor":{"prototype":1}}'],
  ["the largest safe integer", "Number.MAX_SAFE_INTEGER", "9007199254740991"],
  ["the smallest safe integer", "-Number.MAX_SAFE_INTEGER", "-9007199254740991"],
  ["zero", "0", "0"],
  ["a string that is not normalized (NFC applied)", "'e\\u0301'", '"é"'],
  ["keys ordered by code point, not by UTF-16 unit", "{ '\\ud83d\\ude00': 1, '\\uff5e': 2 }", '{"～":2,"\u{1F600}":1}'],
];

const REFUSED: Array<[string, string]> = [
  ["a Date", "new globalThis.Date(0)"],
  ["a Date inside an object", "{ at: new globalThis.Date(0) }"],
  ["a Date inside an array", "[new globalThis.Date(0)]"],
  ["a Map", "new Map()"],
  ["a Set", "new Set()"],
  ["a RegExp", "new RegExp('a')"],
  ["a boxed number", "new Number(1)"],
  ["a boxed string", "new String('a')"],
  ["an Error", "new Error('x')"],
  ["a class instance", "new (class Box { constructor() { this.a = 1; } })()"],
  ["an instance of a class that extends Object", "new (class Sub extends Object {})()"],
  ["an object whose prototype is another object", "Object.create({ a: 1 })"],
  ["an object whose prototype is a null-prototype object", "Object.create(Object.create(null))"],
  ["an object with a symbol key", "{ [Symbol('s')]: 1 }"],
  ["an object that fakes its tag", "{ [Symbol.toStringTag]: 'Object', a: 1 }"],
  ["an object with a getter", "{ get a() { return 1; } }"],
  ["a function", "() => 1"],
  ["a function inside an object", "{ f() {} }"],
  ["an undefined value", "{ a: undefined }"],
  ["undefined", "undefined"],
  ["NaN", "NaN"],
  ["Infinity", "Infinity"],
  ["negative zero", "-0"],
  ["a fraction", "1.5"],
  ["the first unsafe integer", "2 ** 53"],
  ["a BigInt", "10n"],
  ["a sparse array", "[1, , 2]"],
  ["a lone surrogate in a string", "'\\ud800'"],
  ["a lone low surrogate in a string", "'\\udc00'"],
  ["a lone surrogate in a key", "{ '\\udc00': 1 }"],
  ["two keys that are equal after normalization", "{ '\\u00e9': 1, 'e\\u0301': 2 }"],
];

describe.each([
  ["plain Node", false],
  ["the task runner overrides", true],
])("the plain-object check in %s", (_name, taskRunner) => {
  it.each(ACCEPTED)("accepts %s", async (_label, expression, expected) => {
    expect(await canonicalOf(expression, taskRunner)).toBe(expected);
  });

  it.each(REFUSED)("refuses %s", async (_label, expression) => {
    expect(await canonicalOf(expression, taskRunner)).toBeNull();
  });

  it("accepts nesting down to depth 32 and refuses depth 33", async () => {
    const nest = (levels: number) => `(() => { let v = 1; for (let i = 0; i < ${levels}; i += 1) v = [v]; return v; })()`;
    expect(await canonicalOf(nest(32), taskRunner)).toBe(`${"[".repeat(32)}1${"]".repeat(32)}`);
    expect(await canonicalOf(nest(33), taskRunner)).toBeNull();
  });

  it("refuses a Date handed in from outside the node", async () => {
    const code = `${block}\nreturn [{ json: { out: canonical($input.first().json.when) } }];`;
    const result = await runCode(code, { taskRunner, items: [{ json: { when: new Date(0) } }] });
    expect(firstJson(result).out).toBeNull();
  });
});

describe("the plain-object check in plain Node only", () => {
  it("refuses a property that is not enumerable", async () => {
    expect(await canonicalOf("Object.defineProperty({ a: 1 }, 'b', { value: 2, enumerable: false })", false)).toBeNull();
  });

  it("refuses an accessor defined with defineProperty", async () => {
    expect(await canonicalOf("Object.defineProperty({}, 'b', { get() { return 1; }, enumerable: true })", false)).toBeNull();
  });
});

describe("the plain-object check without the __proto__ accessor, under the task runner", () => {
  const strip = "delete Object.prototype.__proto__;";

  it.each([
    ["a Date", "new globalThis.Date(0)"],
    ["a Set", "new Set()"],
    ["a RegExp", "new RegExp('a')"],
    ["an object with an own constructor key", "{ constructor: 1 }"],
  ])("still refuses %s", async (_label, expression) => {
    expect(await canonicalOf(expression, true, strip)).toBeNull();
  });

  it("still accepts parsed JSON without a constructor key", async () => {
    expect(await canonicalOf(`JSON.parse('{"b":1,"a":[{"c":null}]}')`, true, strip)).toBe('{"a":[{"c":null}],"b":1}');
  });
});
