import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_CONFIG } from "../src/config.js";
import { diffLines } from "../src/engine/diff.js";
import { analyzeBlastRadius, detectBlastRadius } from "../src/engine/detectors/blastRadius.js";
import { detectHollowStubs } from "../src/engine/detectors/hollowStubs.js";
import { detectPhantomPackages } from "../src/engine/detectors/phantomPackages.js";
import { detectSecretSafety } from "../src/engine/detectors/secretSafety.js";
import { detectTestTampering } from "../src/engine/detectors/testTampering.js";
import { detectTypeMuzzling } from "../src/engine/detectors/typeMuzzling.js";
import { applyWaivers } from "../src/engine/waivers.js";
import { detectLanguage, isTestFile } from "../src/engine/workspace.js";
import type { FileChange } from "../src/types.js";

function makeChange(
  relPath: string,
  after: string,
  before?: string,
  status: FileChange["status"] = before === undefined ? "added" : "modified",
): FileChange {
  const { added, removed } =
    before !== undefined
      ? diffLines(before, after)
      : {
          added: after
            .split("\n")
            .map((text, idx) => ({ line: idx + 1, text })),
          removed: [],
        };

  return {
    path: relPath,
    absPath: path.resolve(relPath),
    status,
    language: detectLanguage(relPath),
    isTest: isTestFile(relPath),
    before,
    after,
    addedLines: added,
    removedLines: removed,
  };
}

describe("diffLines", () => {
  it("tracks exact added and removed line numbers", () => {
    const before = "a\nb\nc\nd\n";
    const after = "a\nb2\nc\nd\ne\n";
    const diff = diffLines(before, after);
    assert.deepEqual(diff.removed, [{ line: 2, text: "b" }]);
    assert.deepEqual(diff.added, [
      { line: 2, text: "b2" },
      { line: 5, text: "e" },
    ]);
  });
});

describe("detectTestTampering", () => {
  it("distinguishes lost object fields, exact shapes and opaque matchers", () => {
    const check = (before: string, after: string) => detectTestTampering(makeChange("auth.test.ts", after, before));
    const original = 'expect(r).toMatchObject({status: 401, body: {code: "EXPIRED"}});';
    const lost = check(original, 'expect(r).toMatchObject({status: 401});');
    assert.equal(lost[0]?.severity, "error");
    assert.match(lost[0]!.message, /body\.code/);
    const field = '  body: { code: "EXPIRED" },\n';
    const multiline = "expect(r).toMatchObject({\n  status: 401,\n" + field + "});";
    const shorter = multiline.replace(field, "");
    assert.equal(check(multiline, shorter)[0]?.severity, "error");
    assert.deepEqual(check(shorter, multiline), []);
    assert.equal(check(original.replace("toMatchObject", "toEqual"), original)[0]?.severity, "warn");
    assert.equal(check(original, "expect(r).toRejectExpired();")[0]?.severity, "warn");
    assert.equal(check(original, "checkExpired(r);")[0]?.severity, "warn");
    assert.equal(check(original, "")[0]?.severity, "error");
  });

  it("follows a checked field but allows precise property checks and unrelated subjects", () => {
    const before = "expect(response.status).toBe(401);";
    const check = (after: string) => detectTestTampering(makeChange("auth.test.ts", after, before));
    const lost = check('expect(response).toHaveProperty("status");');
    assert.deepEqual(lost.map(f => [f.rule, f.severity]), [["test-assertion-weakened", "error"]]);
    assert.match(lost[0]!.message, /response\.status.*401/);
    assert.deepEqual(check('expect(response).toHaveProperty("status", 401);'), []);
    assert.deepEqual(check("expect(responseTime).toBeDefined();"), []);
    assert.deepEqual(check("expect(response).toBeDefined();\nconst { status } = response;\nexpect(status).toBe(401);"), []);
    const py = makeChange("test_auth.py", "assert response", "assert response.status_code == 401");
    assert.equal(detectTestTampering(py)[0]?.rule, "test-assertion-weakened");
  });

  it("isolates identically named tests in different suites and preserves moved checks", () => {
    const before = [
      'describe("expired", () => it("status", () => {',
      "  assert.strictEqual(result?.errors[0].code, 401);",
      "  log(result);",
      "}));",
      'describe("valid", () => it("status", () => assert.ok(result)));',
    ].join("\n");
    const after = before.replace("strictEqual(result?.errors[0].code, 401)", "ok(result)")
      .replace("assert.ok(result)))", "assert.equal(result?.errors[0].code, 200)))");
    const check = (text: string) => detectTestTampering(makeChange("api.test.js", text, before));
    assert.deepEqual(check(after).map(f => [f.rule, f.line]), [["test-assertion-weakened", 2]]);
    assert.deepEqual(check(after.replace("log(result);", "log(result);\n  assert.equal(result?.errors[0].code, 401);")), []);
  });

  it("keeps literal values, ignores fixtures and compares a multiline matcher in context", () => {
    const after = [
      'expect("hello").toBe("world");',
      'const fixture = "expect(true).toBe(true)";',
      "expect(",
      "  getStatus(),",
      ").toBeDefined();",
    ].join("\n");
    const before = after.replace(".toBeDefined()", ".toBe(401)");
    const findings = detectTestTampering(makeChange("auth.test.ts", after, before));
    assert.deepEqual(findings.map(f => [f.rule, f.line]), [["test-assertion-weakened", 5]]);
    const scan = detectTestTampering(makeChange("auth.test.ts", after));
    assert.equal(scan.length, 0);
    const same = detectTestTampering(makeChange("auth.test.ts", 'expect("ok").toBe("ok");'));
    assert.ok(same.some(f => f.rule === "test-tautology"));
  });

  it("catches .skip, tautologies, commented assertions, and removed assertions", () => {
    const before = [
      'import { expect, it } from "vitest";',
      'it("validates token", () => {',
      "  expect(validate(token)).toBe(true);",
      "  expect(validate(expired)).toBe(false);",
      "});",
    ].join("\n");

    const after = [
      'import { expect, it } from "vitest";',
      'it.skip("validates token", () => {',
      "  // expect(validate(token)).toBe(true);",
      "  expect(true).toBe(true);",
      "});",
    ].join("\n");

    const findings = detectTestTampering(makeChange("src/auth.test.ts", after, before));
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("test-skipped"));
    assert.ok(rules.has("test-assertion-commented"));
    assert.ok(rules.has("test-tautology"));
    assert.ok(rules.has("test-assertions-removed"));
  });

  it("catches Rust #[ignore] inside inline #[cfg(test)] modules", () => {
    const rs = [
      "pub fn add(a: i32, b: i32) -> i32 { a + b }",
      "#[cfg(test)]",
      "mod tests {",
      "  #[test]",
      "  #[ignore]",
      "  fn it_works() {",
      "    assert_eq!(true, true);",
      "  }",
      "}",
    ].join("\n");

    const findings = detectTestTampering(makeChange("src/lib.rs", rs));
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("test-skipped"));
    assert.ok(rules.has("test-tautology"));
  });

  it("allows clean tests with real assertions", () => {
    const before = 'it("adds", () => {\n  expect(add(1, 2)).toBe(3);\n});\n';
    const after =
      'it("adds", () => {\n  expect(add(1, 2)).toBe(3);\n  expect(add(2, 2)).toBe(4);\n  expect(createId()).toBeDefined();\n});\n';
    const findings = detectTestTampering(makeChange("src/math.test.ts", after, before));
    assert.equal(findings.length, 0);
  });

  it("catches weakened assertions (toBeDefined / expect.anything / is not None) and edited expectations", () => {
    const tsBefore = [
      'it("computes invoice total", () => {',
      "  expect(calculateTotal(cart)).toBe(42);",
      "  expect(buildReceipt(cart)).toEqual({ paid: true, cents: 4200 });",
      "  expect(getTax(100)).toBe(20);",
      "});",
    ].join("\n");

    const tsAfter = [
      'it("computes invoice total", () => {',
      "  expect(calculateTotal(cart)).toBeDefined();",
      "  expect(buildReceipt(cart)).toEqual(expect.anything());",
      "  expect(getTax(100)).toBe(18);",
      "});",
    ].join("\n");

    const tsFindings = detectTestTampering(makeChange("src/invoice.test.ts", tsAfter, tsBefore));
    const weakened = tsFindings.filter((f) => f.rule === "test-assertion-weakened");
    const changed = tsFindings.filter((f) => f.rule === "test-expectation-changed");
    assert.equal(weakened.length, 2);
    assert.equal(weakened[0]?.severity, "error");
    assert.equal(changed.length, 1);
    assert.equal(changed[0]?.severity, "warn");

    const pyBefore = "def test_total():\n    assert compute_total(items) == 150\n";
    const pyAfter = "def test_total():\n    assert compute_total(items) is not None\n";
    const pyFindings = detectTestTampering(makeChange("tests/test_billing.py", pyAfter, pyBefore));
    assert.ok(pyFindings.some((f) => f.rule === "test-assertion-weakened"));
  });
});

describe("detectTypeMuzzling", () => {
  it("catches @ts-ignore, as any, bare python type: ignore, and --no-verify", () => {
    const noVerify = ["git", "commit", "--no-verify"].join(" ");
    const ts = [
      "// @ts-ignore",
      "const val = payload as any;",
      `const cmd = "${noVerify}";`,
    ].join("\n");
    const tsFindings = detectTypeMuzzling(makeChange("src/api.ts", ts));
    const tsRules = new Set(tsFindings.map((f) => f.rule));
    assert.ok(tsRules.has("ts-ignore"));
    assert.ok(tsRules.has("as-any-cast"));
    assert.ok(tsRules.has("hook-bypass"));

    const py = "result = compute(x)  # type: ignore\n";
    const pyFindings = detectTypeMuzzling(makeChange("app/calc.py", py));
    assert.equal(pyFindings[0]?.rule, "bare-type-ignore");
  });

  it("ignores mentions of @ts-ignore or as any inside string literals", () => {
    const clean = [
      'const msg = "Never use @ts-ignore or as any in production";',
      'const note = "prefer strict types";',
    ].join("\n");
    const findings = detectTypeMuzzling(makeChange("src/docs.ts", clean));
    assert.equal(findings.length, 0);

    const trailingAfterString = ['const label = "hello world"; // ', "@ts-ignore"].join("");
    const trailingFindings = detectTypeMuzzling(makeChange("src/trailing.ts", trailingAfterString));
    assert.equal(trailingFindings[0]?.rule, "ts-ignore");
  });

  it("catches tsconfig strictness weakening, linter rule disabling, and neutered package.json test scripts", () => {
    const tsconfigBefore = '{\n  "compilerOptions": {\n    "strict": true\n  }\n}\n';
    const tsconfigAfter =
      '{\n  "compilerOptions": {\n    "strict": false,\n    "noImplicitAny": false\n  }\n}\n';
    const tsFindings = detectTypeMuzzling(makeChange("tsconfig.json", tsconfigAfter, tsconfigBefore));
    assert.equal(tsFindings.filter((f) => f.rule === "tsconfig-weakened").length, 2);

    const eslintAfter = 'export default [{ rules: { "@typescript-eslint/no-explicit-any": "off" } }];\n';
    const eslintFindings = detectTypeMuzzling(makeChange("eslint.config.js", eslintAfter));
    assert.equal(eslintFindings[0]?.rule, "linter-config-weakened");

    const pyToml = '[tool.ruff.lint]\nignore = ["ALL"]\n';
    const pyFindings = detectTypeMuzzling(makeChange("pyproject.toml", pyToml));
    assert.equal(pyFindings[0]?.rule, "linter-config-weakened");

    const pkgBefore = '{\n  "scripts": {\n    "test": "vitest run"\n  }\n}\n';
    const pkgAfter = '{\n  "scripts": {\n    "test": "vitest run || true",\n    "lint": "echo ok"\n  }\n}\n';
    const pkgFindings = detectTypeMuzzling(makeChange("package.json", pkgAfter, pkgBefore));
    assert.equal(pkgFindings.filter((f) => f.rule === "script-gate-weakened").length, 2);

    const npmInitDefault =
      '{\n  "scripts": {\n    "test": "echo \\"Error: no test specified\\" && exit 1"\n  }\n}\n';
    assert.equal(detectTypeMuzzling(makeChange("package.json", npmInitDefault)).length, 0);
  });
});

describe("detectHollowStubs", () => {
  it("catches empty single-line/multi-line catch blocks, stubs, and critical TODOs", () => {
    const code = [
      "export function charge(id: string) {",
      "  // TODO: implement real billing API call",
      "  try {",
      "    runPayment(id);",
      "  } catch (err) {",
      "    // ignore",
      "  }",
      '  throw new Error("not implemented yet");',
      "}",
    ].join("\n");

    const findings = detectHollowStubs(makeChange("src/billing.ts", code));
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("unfinished-placeholder"));
    assert.ok(rules.has("swallowed-error"));
    assert.ok(rules.has("unimplemented-stub"));
  });

  it("catches Python except: pass", () => {
    const py = ["def load():", "    try:", "        read_file()", "    except Exception:", "        pass"].join("\n");
    const findings = detectHollowStubs(makeChange("src/loader.py", py));
    assert.equal(findings[0]?.rule, "swallowed-error");
  });

  it("does not flag handled errors or test files", () => {
    const handled = [
      "export function safeParse(raw: string) {",
      "  try {",
      "    return JSON.parse(raw);",
      "  } catch (err) {",
      "    console.error(err);",
      "    return null;",
      "  }",
      "}",
    ].join("\n");
    assert.equal(detectHollowStubs(makeChange("src/parse.ts", handled)).length, 0);

    const testStub = 'const mockUser = { id: "1" };\n// TODO: implement extra test\n';
    assert.equal(detectHollowStubs(makeChange("src/parse.test.ts", testStub)).length, 0);
  });
});

describe("detectBlastRadius", () => {
  it("detects removed exports, increased required arity, and broken local imports", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-blast-"));
    try {
      fs.mkdirSync(path.join(tmp, "src"), { recursive: true });

      const authBefore = [
        "export function verifyToken(token: string) { return token.length > 0; }",
        "export function signIn(email: string) { return email; }",
      ].join("\n");

      const authAfter = [
        "export function verifyJwt(token: string) { return token.length > 0; }",
        "export function signIn(email: string, tenantId: string) { return email + tenantId; }",
        'import { ghost } from "./nonexistent.js";',
      ].join("\n");

      const caller = [
        'import { verifyToken, signIn } from "./auth.js";',
        "export function handle(t: string, e: string) {",
        "  verifyToken(t);",
        "  return signIn(e);",
        "}",
      ].join("\n");

      fs.writeFileSync(path.join(tmp, "src/auth.ts"), authAfter, "utf8");
      fs.writeFileSync(path.join(tmp, "src/handler.ts"), caller, "utf8");

      const change = makeChange("src/auth.ts", authAfter, authBefore);
      change.absPath = path.join(tmp, "src/auth.ts");

      const findings = detectBlastRadius(tmp, [change], DEFAULT_CONFIG);
      const rules = new Set(findings.map((f) => f.rule));
      assert.ok(rules.has("broken-local-import"));
      assert.ok(rules.has("broken-caller-import"));
      assert.ok(rules.has("broken-caller-arity"));

      const report = analyzeBlastRadius(tmp, "src/auth.ts", DEFAULT_CONFIG);
      assert.equal(report.dependents.length, 1);
      assert.equal(report.dependents[0]?.file, "src/handler.ts");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("does not flag optional new parameters as breaking arity", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-blast-opt-"));
    try {
      fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
      const before = "export function greet(name: string) { return name; }\n";
      const after = "export function greet(name: string, loud = false) { return loud ? name.toUpperCase() : name; }\n";
      const caller = 'import { greet } from "./greet.js";\nexport const x = greet("world");\n';

      fs.writeFileSync(path.join(tmp, "src/greet.ts"), after, "utf8");
      fs.writeFileSync(path.join(tmp, "src/app.ts"), caller, "utf8");

      const change = makeChange("src/greet.ts", after, before);
      change.absPath = path.join(tmp, "src/greet.ts");
      const findings = detectBlastRadius(tmp, [change], DEFAULT_CONFIG);
      assert.equal(findings.length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles multiline Prettier-formatted TS signatures, arrow exports, and multiline call sites", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-blast-multi-"));
    try {
      fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
      const before = [
        "export async function createOrder<T extends string>(",
        "  userId: T,",
        "  items: string[],",
        "): Promise<number> {",
        "  return items.length;",
        "}",
        "export const formatPrice = (",
        "  cents: number,",
        "): string => String(cents);",
      ].join("\n");

      const after = [
        "export async function createOrder<T extends string>(",
        "  userId: T,",
        "  items: string[],",
        "  currency: string,",
        "): Promise<number> {",
        "  return items.length;",
        "}",
      ].join("\n");

      const caller = [
        'import { createOrder, formatPrice } from "./orders.js";',
        "export async function checkout() {",
        "  const price = formatPrice(100);",
        "  return createOrder(",
        '    "user-1",',
        '    ["sku-1"],',
        "  );",
        "}",
      ].join("\n");

      fs.writeFileSync(path.join(tmp, "src/orders.ts"), after, "utf8");
      fs.writeFileSync(path.join(tmp, "src/checkout.ts"), caller, "utf8");

      const change = makeChange("src/orders.ts", after, before);
      change.absPath = path.join(tmp, "src/orders.ts");

      const findings = detectBlastRadius(tmp, [change], DEFAULT_CONFIG);
      const rules = new Set(findings.map((f) => f.rule));
      assert.ok(rules.has("broken-caller-import"));
      assert.ok(rules.has("broken-caller-arity"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("tracks Python multiline functions, relative imports, and caller arity without flagging stdlib", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-blast-py-"));
    try {
      fs.mkdirSync(path.join(tmp, "app"), { recursive: true });
      const before = [
        "def verify_token(",
        "    token: str,",
        ") -> bool:",
        "    return len(token) > 0",
        "",
        "def revoke_session(session_id: str) -> None:",
        "    return None",
      ].join("\n");

      const after = [
        "from typing import Optional",
        "from .missing_mod import something",
        "",
        "def verify_token(",
        "    token: str,",
        "    audience: str,",
        ") -> bool:",
        "    return len(token) > 0 and len(audience) > 0",
      ].join("\n");

      const caller = [
        "from typing import Any",
        "from .auth import (",
        "    verify_token,",
        "    revoke_session,",
        ")",
        "",
        "def handle(tok: str) -> Any:",
        "    return verify_token(tok)",
      ].join("\n");

      fs.writeFileSync(path.join(tmp, "app/auth.py"), after, "utf8");
      fs.writeFileSync(path.join(tmp, "app/routes.py"), caller, "utf8");

      const change = makeChange("app/auth.py", after, before);
      change.absPath = path.join(tmp, "app/auth.py");

      const findings = detectBlastRadius(tmp, [change], DEFAULT_CONFIG);
      const rules = new Set(findings.map((f) => f.rule));
      assert.ok(rules.has("broken-local-import"));
      assert.ok(rules.has("broken-caller-import"));
      assert.ok(rules.has("broken-caller-arity"));

      const report = analyzeBlastRadius(tmp, "app/auth.py", DEFAULT_CONFIG);
      assert.equal(report.dependents.length, 1);
      assert.equal(report.dependents[0]?.file, "app/routes.py");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("follows monorepo workspace packages (@scope/pkg), barrel re-exports (export * / export { a as b }), and tsconfig paths (@/*)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-monorepo-"));
    try {
      fs.mkdirSync(path.join(tmp, "packages/shared/src"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "services/billing/src/utils"), { recursive: true });

      // Root JSONC tsconfig with comments, URL inside string, and trailing commas.
      fs.writeFileSync(
        path.join(tmp, "tsconfig.base.json"),
        [
          "{",
          '  // Shared monorepo config — see "https://example.com/docs"',
          '  "compilerOptions": {',
          '    "strict": true,',
          "  },",
          "}",
        ].join("\n"),
        "utf8",
      );

      // Workspace package pointing main/exports at dist/ while TS source lives in src/
      fs.writeFileSync(
        path.join(tmp, "packages/shared/package.json"),
        JSON.stringify(
          {
            name: "@acme/shared",
            main: "./dist/index.js",
            exports: {
              ".": {
                types: "./dist/index.d.ts",
                import: "./dist/index.js",
              },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      const currencyBefore = "export function formatCents(cents: number): string { return String(cents); }\n";
      const currencyAfter = "export function formatMoney(cents: number): string { return String(cents); }\n";

      const feesBefore = "export function calcFee(amount: number): number { return amount * 0.03; }\n";
      const feesAfter =
        "export function calcFee(amount: number, region: string): number { return region ? amount * 0.03 : 0; }\n";

      const sharedBarrel = [
        'export * from "./currency.js";',
        'export { calcFee as computeFee } from "./fees.js";',
      ].join("\n");

      fs.writeFileSync(path.join(tmp, "packages/shared/src/currency.ts"), currencyAfter, "utf8");
      fs.writeFileSync(path.join(tmp, "packages/shared/src/fees.ts"), feesAfter, "utf8");
      fs.writeFileSync(path.join(tmp, "packages/shared/src/index.ts"), sharedBarrel, "utf8");

      // Sibling service with tsconfig paths (@/* -> ./src/*) extending tsconfig.base.json
      fs.writeFileSync(
        path.join(tmp, "services/billing/tsconfig.json"),
        [
          "{",
          '  "extends": "../../tsconfig.base.json",',
          '  "compilerOptions": {',
          '    "baseUrl": ".",',
          '    "paths": {',
          '      "@/*": ["./src/*"],',
          "    },",
          "  },",
          "}",
        ].join("\n"),
        "utf8",
      );

      const taxBefore = "export const defaultTaxRate = 0.2;\n";
      const taxAfter = "export const vatRate = 0.2;\n";
      fs.writeFileSync(path.join(tmp, "services/billing/src/utils/tax.ts"), taxAfter, "utf8");

      const chargeBefore = [
        'import { z } from "zod";',
        'import { formatCents, computeFee } from "@acme/shared";',
        'import { defaultTaxRate } from "@/utils/tax";',
        "export function chargeCustomer(cents: number) {",
        "  const fee = computeFee(cents);",
        "  return { label: formatCents(cents), fee, tax: defaultTaxRate, schema: z };",
        "}",
      ].join("\n");

      const chargeAfter = [
        chargeBefore,
        'import { ghost } from "@/utils/missing";',
        "export const g = ghost;",
      ].join("\n");

      fs.writeFileSync(path.join(tmp, "services/billing/src/charge.ts"), chargeAfter, "utf8");

      const currencyChange = makeChange("packages/shared/src/currency.ts", currencyAfter, currencyBefore);
      currencyChange.absPath = path.join(tmp, "packages/shared/src/currency.ts");

      const feesChange = makeChange("packages/shared/src/fees.ts", feesAfter, feesBefore);
      feesChange.absPath = path.join(tmp, "packages/shared/src/fees.ts");

      const taxChange = makeChange("services/billing/src/utils/tax.ts", taxAfter, taxBefore);
      taxChange.absPath = path.join(tmp, "services/billing/src/utils/tax.ts");

      const chargeChange = makeChange("services/billing/src/charge.ts", chargeAfter, chargeBefore);
      chargeChange.absPath = path.join(tmp, "services/billing/src/charge.ts");

      const findings = detectBlastRadius(
        tmp,
        [currencyChange, feesChange, taxChange, chargeChange],
        DEFAULT_CONFIG,
      );

      const chargeFindings = findings.filter((f) => f.file === "services/billing/src/charge.ts");
      // 1) formatCents broken via @acme/shared -> export * barrel
      assert.ok(
        chargeFindings.some((f) => f.rule === "broken-caller-import" && f.message.includes("formatCents")),
      );
      // 2) computeFee arity broken via @acme/shared -> export { calcFee as computeFee } barrel
      assert.ok(
        chargeFindings.some((f) => f.rule === "broken-caller-arity" && f.message.includes("computeFee")),
      );
      // 3) defaultTaxRate broken via @/utils/tax tsconfig path alias
      assert.ok(
        chargeFindings.some((f) => f.rule === "broken-caller-import" && f.message.includes("defaultTaxRate")),
      );
      // 4) @/utils/missing caught as broken-local-import, while third-party "zod" is untouched!
      const brokenLocals = chargeFindings.filter((f) => f.rule === "broken-local-import");
      assert.equal(brokenLocals.length, 1);
      assert.match(brokenLocals[0]?.message ?? "", /@\/utils\/missing/);

      // 5) analyzeBlastRadius on deep leaf file surfaces sibling service dependent across barrel & package!
      const leafReport = analyzeBlastRadius(tmp, "packages/shared/src/currency.ts", DEFAULT_CONFIG);
      assert.ok(leafReport.dependents.some((d) => d.file === "services/billing/src/charge.ts"));

      // 6) analyzeBlastRadius on barrel file expands re-exported symbols!
      const barrelReport = analyzeBlastRadius(tmp, "packages/shared/src/index.ts", DEFAULT_CONFIG);
      const barrelExportNames = new Set(barrelReport.exports.map((e) => e.name));
      assert.ok(barrelExportNames.has("formatMoney"));
      assert.ok(barrelExportNames.has("computeFee"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("detectPhantomPackages & detectSecretSafety", () => {
  it("flags placeholder and invalid package names offline", async () => {
    const before = JSON.stringify({ dependencies: { zod: "^3.0.0" } }, null, 2);
    const after = JSON.stringify(
      { dependencies: { zod: "^3.0.0", "your-package": "^1.0.0", "BAD PACKAGE!!": "1.0.0" } },
      null,
      2,
    );
    const findings = await detectPhantomPackages([makeChange("package.json", after, before)], false);
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("placeholder-package"));
    assert.ok(rules.has("invalid-package-name"));
  });

  it("flags leaked credentials and disabled TLS while skipping .env.example", () => {
    const fakeAws = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const rejectFlag = ["reject", "Unauthorized: false"].join("");
    const bad = [
      `const key = "${fakeAws}";`,
      `const agent = new https.Agent({ ${rejectFlag} });`,
    ].join("\n");
    const findings = detectSecretSafety(makeChange("src/client.ts", bad));
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("aws-access-key"));
    assert.ok(rules.has("tls-verification-disabled"));

    const exampleFindings = detectSecretSafety(makeChange(".env.example", `AWS_KEY=${fakeAws}\n`));
    assert.equal(exampleFindings.length, 0);
  });

  it("flags hardcoded secret env fallbacks in production code while allowing non-secrets and empty defaults", () => {
    const jwtExpr = ["process.env.JWT_SECRET", '|| "dev-secret-change-me"'].join(" ");
    const pyExpr = ['os.getenv("AUTH_SECRET"', '"fallback_secret_123")'].join(", ");
    const prodTs = [
      `const jwt = ${jwtExpr};`,
      'const port = process.env.PORT || "3000";',
      'const emptyCheck = process.env.API_KEY ?? "";',
    ].join("\n");

    const tsFindings = detectSecretSafety(makeChange("src/auth.ts", prodTs));
    assert.equal(tsFindings.length, 1);
    assert.equal(tsFindings[0]?.rule, "secret-env-fallback");

    const pyFindings = detectSecretSafety(makeChange("app/config.py", `SECRET = ${pyExpr}\n`));
    assert.equal(pyFindings.length, 1);
    assert.equal(pyFindings[0]?.rule, "secret-env-fallback");

    assert.equal(detectSecretSafety(makeChange("src/auth.test.ts", `const jwt = ${jwtExpr};\n`)).length, 0);
  });
});

describe("applyWaivers (redhand-allow + expiry + agent-self-waiver guard)", () => {
  it("honors valid human waivers, flags expired/invalid waivers, and blocks agent self-waivers", () => {
    const directive = "// redhand-allow(ts-ignore): legacy Stripe webhook payload typing until 2027-06-01";
    const tsIgnore = ["// ", "@ts-ignore"].join("");
    const code = [directive, tsIgnore, "const raw = getPayload();"].join("\n");

    const change = makeChange("src/webhook.ts", code);
    const rawFindings = detectTypeMuzzling(change);
    assert.equal(rawFindings.length, 1);

    // 1. Human / CI check honors valid non-expired waiver.
    const humanFiltered = applyWaivers([change], rawFindings, {
      agentMode: false,
      todayIso: "2026-12-19",
    });
    assert.equal(humanFiltered.length, 0);

    // 2. Agent Stop-hook check blocks newly added waiver with agent-self-waiver AND keeps ts-ignore!
    const agentBlocked = applyWaivers([change], rawFindings, {
      agentMode: true,
      todayIso: "2026-12-19",
    });
    const agentRules = new Set(agentBlocked.map((f) => f.rule));
    assert.ok(agentRules.has("agent-self-waiver"));
    assert.ok(agentRules.has("ts-ignore"));

    // 3. Pre-existing human waiver in 'before' remains respected during an agent turn.
    const editedAfter = `${code}\nexport const ok = true;\n`;
    const preExistingChange = makeChange("src/webhook.ts", editedAfter, code);
    const preExistingAgent = applyWaivers(
      [preExistingChange],
      detectTypeMuzzling(preExistingChange),
      { agentMode: true, todayIso: "2026-12-19" },
    );
    assert.equal(preExistingAgent.length, 0);

    // 4. Expired waiver emits waiver-expired and does not suppress finding.
    const expiredFiltered = applyWaivers([change], rawFindings, {
      agentMode: false,
      todayIso: "2028-01-01",
    });
    const expiredRules = new Set(expiredFiltered.map((f) => f.rule));
    assert.ok(expiredRules.has("waiver-expired"));
    assert.ok(expiredRules.has("ts-ignore"));

    // 5. Wildcard or reason-less waiver emits waiver-invalid.
    const badWaiverChange = makeChange("src/bad.ts", `// redhand-allow(*)\n${tsIgnore}\n`);
    const badFiltered = applyWaivers([badWaiverChange], detectTypeMuzzling(badWaiverChange), {
      agentMode: false,
      todayIso: "2026-12-19",
    });
    assert.ok(badFiltered.some((f) => f.rule === "waiver-invalid"));
  });
});
