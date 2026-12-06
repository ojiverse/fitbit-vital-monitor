import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : path.endsWith(".ts") ? [path] : [];
  });
}
function assertReadOnly(text: string) {
  expect(text).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP)\b/i);
  expect(text).not.toMatch(/\.\s*(?:put|delete)\s*\(/);
}
function dependencies(file: string): string[] {
  const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const result: string[] = [];
  for (const node of ast.statements) {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.isTypeOnly) continue;
      if (
        clause &&
        !clause.name &&
        clause.namedBindings &&
        ts.isNamedImports(clause.namedBindings) &&
        clause.namedBindings.elements.every((e) => e.isTypeOnly)
      )
        continue;
    } else if (node.isTypeOnly) continue;
    const specifier = node.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier)) continue;
    const name = specifier.text;
    if (name.startsWith(".")) result.push(resolve(dirname(file), `${name}.ts`));
    if (name.startsWith("@fitbit-vital-monitor/"))
      result.push(join(root, "packages", name.split("/")[1] ?? "", "src/index.ts"));
  }
  return result;
}
function assertBoundary(file: string, seen = new Set<string>()) {
  if (seen.has(file)) return;
  seen.add(file);
  expect(relative(root, file)).not.toMatch(
    /(?:^|\/)(?:google-health|collector|ingest|cron|token-store)(?:\/|\.ts$)/,
  );
  for (const dependency of dependencies(file)) assertBoundary(dependency, seen);
}

describe("read-side architecture", () => {
  it("contains no write SQL or R2 mutations", () => {
    for (const file of files(join(root, "packages/read-model/src")))
      assertReadOnly(readFileSync(file, "utf8"));
  });
  it("rejects planted SQL and R2 mutations", () => {
    for (const text of [
      "db.prepare('INSERT INTO vitals VALUES (?)')",
      "archive.put('key', value)",
      "archive.delete('key')",
    ]) {
      expect(() => assertReadOnly(text)).toThrow();
    }
  });
  it("interfaces and the read model cannot transitively import collection or Google code", () => {
    for (const dir of [
      "apps/worker/src/api",
      "apps/worker/src/metrics",
      "packages/read-model/src",
    ]) {
      for (const file of files(join(root, dir))) assertBoundary(file);
    }
  });
  it("rejects a planted forbidden dependency", () => {
    expect(() => assertBoundary(join(root, "apps/worker/src/google-health/client.ts"))).toThrow();
  });
});
