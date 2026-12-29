import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Page } from "@playwright/test";

/*
 * The scripted accessibility tree pass, shared by the signed-out pass
 * (tests/accessibility/a11y-tree-pass.spec.ts) and the signed-in pass
 * (tests/e2e/clerk/a11y-tree-pass.spec.ts).
 *
 * For one loaded page it records the accessibility tree (page.ariaSnapshot) and
 * checks, from the page's own DOM:
 *   - every form control has an accessible name (label, aria-label, aria-labelledby or title);
 *   - there is one h1 and no heading level is skipped on the way down;
 *   - the page has a main landmark (and the signed-in frame a banner and a navigation);
 *   - every image has an alt attribute;
 *   - every button and link has a name;
 *   - the first Tab press reaches the skip link, and every element reached in the
 *     first Tab presses shows a visible focus indicator;
 *   - the browser reported no Content Security Policy violation.
 *
 * With LENDLOOP_A11Y_EVIDENCE_DIR set, the tree and the results are written there as
 * text files, one per page. Nothing typed into a form is ever on the page when the
 * tree is taken, any value given in `redact` is replaced before writing, and tool
 * ids in request form addresses are written as <id>.
 */

export type Check = { name: string; ok: boolean; detail: string };
export type PassResult = { label: string; url: string; checks: Check[]; tree: string; tabOrder: string[] };

const TAB_PRESSES = 12;

/** Records CSP violations from the first script on every page of this context. Call before the first goto. */
export async function watchCspViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const store: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations = store;
    document.addEventListener("securitypolicyviolation", (event) => {
      store.push(`${event.effectiveDirective} blocked ${event.blockedURI || "(inline)"}`);
    });
  });
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) {
      void page
        .evaluate((text) => (window as unknown as { __cspViolations?: string[] }).__cspViolations?.push(text), message.text())
        .catch(() => undefined);
    }
  });
}

async function domChecks(page: Page, signedIn: boolean): Promise<Check[]> {
  return page.evaluate((needFrame) => {
    const checks: { name: string; ok: boolean; detail: string }[] = [];
    const visible = (element: Element) => {
      const box = (element as HTMLElement).getBoundingClientRect();
      const style = getComputedStyle(element);
      return style.visibility !== "hidden" && style.display !== "none" && (box.width > 0 || box.height > 0);
    };
    const textOf = (ids: string) =>
      ids
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")
        .trim();
    const nameOf = (element: Element): string => {
      const html = element as HTMLElement;
      const labels = Array.from((html as HTMLInputElement).labels ?? []).map((label) => label.textContent ?? "");
      const images = Array.from(html.querySelectorAll("img[alt]")).map((img) => img.getAttribute("alt") ?? "");
      return (
        (html.getAttribute("aria-label") ?? "").trim() ||
        textOf(html.getAttribute("aria-labelledby") ?? "") ||
        labels.join(" ").trim() ||
        (html.getAttribute("title") ?? "").trim() ||
        (["BUTTON", "A"].includes(html.tagName) || /^(button|link)$/.test(html.getAttribute("role") ?? "")
          ? `${html.textContent ?? ""} ${images.join(" ")}`.trim()
          : "")
      );
    };
    const describe = (element: Element) => {
      const html = element as HTMLElement;
      return `${html.tagName.toLowerCase()}${html.id ? `#${html.id}` : ""}${html.className ? `.${String(html.className).split(" ")[0]}` : ""}`;
    };

    const controls = Array.from(document.querySelectorAll("input:not([type=hidden]), select, textarea")).filter(
      (element) => !element.closest("[aria-hidden=true]"),
    );
    const unnamedControls = controls.filter((element) => nameOf(element) === "");
    checks.push({
      name: "form controls have an accessible name",
      ok: unnamedControls.length === 0,
      detail: `${controls.length} controls, ${unnamedControls.length} without a name${unnamedControls.length ? `: ${unnamedControls.map(describe).join(", ")}` : ""}`,
    });

    const headings = Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6")).filter(visible);
    const levels = headings.map((heading) => Number(heading.tagName[1]));
    const skips: string[] = [];
    for (let index = 1; index < levels.length; index += 1) {
      if (levels[index] > levels[index - 1] + 1) skips.push(`h${levels[index - 1]} to h${levels[index]}`);
    }
    const h1 = levels.filter((level) => level === 1).length;
    checks.push({
      name: "one h1 and no skipped heading level",
      ok: h1 === 1 && levels[0] === 1 && skips.length === 0,
      detail: `outline ${headings.map((heading) => `h${heading.tagName[1]} "${(heading.textContent ?? "").trim()}"`).join(", ")}${skips.length ? `; skipped: ${skips.join(", ")}` : ""}`,
    });

    const landmarks = {
      main: document.querySelectorAll("main, [role=main]").length,
      banner: document.querySelectorAll("header:not(main header, article header, section header, aside header, nav header), [role=banner]").length,
      navigation: document.querySelectorAll("nav, [role=navigation]").length,
      contentinfo: document.querySelectorAll("footer:not(main footer, article footer, section footer, aside footer, nav footer), [role=contentinfo]").length,
    };
    checks.push({
      name: "landmarks exist",
      ok: landmarks.main === 1 && (!needFrame || (landmarks.banner >= 1 && landmarks.navigation >= 1)),
      detail: `main ${landmarks.main}, banner ${landmarks.banner}, navigation ${landmarks.navigation}, contentinfo ${landmarks.contentinfo}`,
    });

    const images = Array.from(document.querySelectorAll("img"));
    const noAlt = images.filter((img) => !img.hasAttribute("alt"));
    checks.push({
      name: "images have alt",
      ok: noAlt.length === 0,
      detail: `${images.length} images, ${noAlt.length} without alt`,
    });

    const actions = Array.from(document.querySelectorAll("button, a[href], [role=button], [role=link]")).filter(
      (element) => !element.closest("[aria-hidden=true]"),
    );
    const unnamedActions = actions.filter((element) => nameOf(element) === "");
    checks.push({
      name: "buttons and links have a name",
      ok: unnamedActions.length === 0,
      detail: `${actions.length} buttons and links, ${unnamedActions.length} without a name${unnamedActions.length ? `: ${unnamedActions.map(describe).join(", ")}` : ""}`,
    });

    return checks;
  }, signedIn);
}

// The focused element's text and whether it shows a focus indicator (outline or box shadow).
async function focusState(page: Page): Promise<{ text: string; skipLink: boolean; indicator: boolean } | null> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active === null || active === document.body) return null;
    const style = getComputedStyle(active);
    const outline = style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0;
    const shadow = style.boxShadow !== "none" && style.boxShadow !== "";
    const label = Array.from((active as HTMLInputElement).labels ?? [])
      .map((element) => element.textContent ?? "")
      .join(" ");
    const name = active.getAttribute("aria-label") || label || active.textContent || "";
    const text = `${name.replace(/\s+/g, " ").trim() || active.tagName.toLowerCase()}`;
    return { text, skipLink: active.classList.contains("skip-link"), indicator: outline || shadow };
  });
}

/** Runs the pass on the page as it is now (loaded, nothing typed) and returns the result. */
export async function treePass(page: Page, label: string, options: { signedIn: boolean; redact?: string[] }): Promise<PassResult> {
  const redact = (value: string) =>
    (options.redact ?? []).filter((secret) => secret !== "").reduce((text, secret) => text.split(secret).join("<redacted>"), value);

  const tree = redact(await page.locator("body").ariaSnapshot());
  const checks = await domChecks(page, options.signedIn);

  // Tab order from the top of the page, without the address bar: focus the document first.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  const tabOrder: string[] = [];
  const missingIndicator: string[] = [];
  let firstIsSkip = false;
  for (let press = 0; press < TAB_PRESSES; press += 1) {
    await page.keyboard.press("Tab");
    const state = await focusState(page);
    if (state === null) break;
    if (press === 0) firstIsSkip = state.skipLink;
    // A date input keeps focus across its day, month and year parts: count it once.
    if (tabOrder.at(-1) === redact(state.text)) continue;
    if (tabOrder.includes(redact(state.text))) break;
    tabOrder.push(redact(state.text));
    if (!state.indicator) missingIndicator.push(redact(state.text));
  }
  checks.push({
    name: "first Tab reaches the skip link",
    ok: firstIsSkip,
    detail: `first focus: ${tabOrder[0] ?? "(none)"}`,
  });
  checks.push({
    name: "focus is visible",
    ok: tabOrder.length > 0 && missingIndicator.length === 0,
    detail: `${tabOrder.length} elements reached, ${missingIndicator.length} without a focus indicator${missingIndicator.length ? `: ${missingIndicator.join(", ")}` : ""}`,
  });

  const violations = await page.evaluate(() => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? []);
  checks.push({
    name: "no Content Security Policy violation",
    ok: violations.length === 0,
    detail: violations.length === 0 ? "none reported" : redact(violations.join("; ")),
  });

  return { label, url: new URL(page.url()).pathname, checks, tree, tabOrder };
}

// Tool ids in request form addresses are replaced, so the saved text holds no row id.
function withoutIds(text: string): string {
  return text.replace(/\/tools\/[^/\s"]+\/request/g, "/tools/<id>/request");
}

/** The result as text: the checks, the Tab order, then the accessibility tree. */
export function formatPass(result: PassResult): string {
  const lines = [
    `Page: ${result.label}`,
    `Final URL path: ${result.url}`,
    "",
    "Checks:",
    ...result.checks.map((check) => `  [${check.ok ? "pass" : "FAIL"}] ${check.name}: ${check.detail}`),
    "",
    "Tab order (first presses):",
    ...result.tabOrder.map((text, index) => `  ${index + 1}. ${text}`),
    "",
    "Accessibility tree (page.ariaSnapshot of <body>):",
    result.tree,
    "",
  ];
  return withoutIds(lines.join("\n"));
}

/** Writes the result when LENDLOOP_A11Y_EVIDENCE_DIR is set; does nothing otherwise. */
export function saveEvidence(result: PassResult, fileName: string): void {
  const dir = process.env.LENDLOOP_A11Y_EVIDENCE_DIR;
  if (dir === undefined || dir.trim() === "") return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, fileName), formatPass(result), "utf8");
}
