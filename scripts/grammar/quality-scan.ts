import ts from "typescript";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { root } from "./check-base.ts";

type Check = "selfproof" | "timing";
type Report = (node: ts.Node, reason: string) => void;
type Contract = { input: number; collection: number; fields: string[] };
// Empty field means the collection itself. [] denotes one array element.
const contracts: Record<string, Contract> = {
  checkTyped: { input: 0, collection: 1, fields: [""] },
  orderRight: { input: 1, collection: 0, fields: [".t", ".alts[]"] },
  gradeWritten: { input: 1, collection: 0, fields: [".a", ".r"] },
  gradeSlot: { input: 1, collection: 0, fields: [".answer"] },
  // A negative collection index refers to the receiver of a method call.
  grade: { input: 0, collection: -1, fields: [".answers"] },
};

function walk(node: ts.Node, visit: (n: ts.Node) => void) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function unwrap(n: ts.Node): ts.Node {
  while (
    ts.isAsExpression(n) ||
    ts.isParenthesizedExpression(n) ||
    ts.isNonNullExpression(n) ||
    ts.isSatisfiesExpression(n)
  )
    n = n.expression;
  return n;
}

const elementPath = (path: string) => path.replace(/\[[^\]]*\]$/, "[]");

function selfproof(file: ts.SourceFile, report: Report) {
  const scopes = new Map<ts.Node, Map<string, string[]>>();
  function bind(scope: ts.Node, name: ts.BindingName, paths: string[]) {
    if (ts.isIdentifier(name)) {
      if (!scopes.has(scope)) scopes.set(scope, new Map());
      scopes.get(scope)!.set(name.text, paths.length ? paths : [name.text + "@" + name.pos]);
      return;
    }
    for (const part of name.elements) {
      if (!ts.isBindingElement(part)) continue;
      const suffix = ts.isArrayBindingPattern(name) ? "[]" : "." + (part.propertyName ?? part.name).getText();
      bind(
        scope,
        part.name,
        paths.map((p) => p + suffix),
      );
    }
  }
  function paths(node: ts.Node | undefined): string[] {
    if (!node) return [];
    const n = unwrap(node);
    if (ts.isIdentifier(n)) {
      for (let scope: ts.Node | undefined = n.parent; scope; scope = scope.parent) {
        const found = scopes.get(scope)?.get(n.text);
        if (found) return found;
      }
      return [n.text];
    }
    if (ts.isPropertyAccessExpression(n)) return paths(n.expression).map((p) => p + "." + n.name.text);
    if (ts.isElementAccessExpression(n)) {
      const key =
        ts.isStringLiteral(n.argumentExpression) && !/^\d+$/.test(n.argumentExpression.text)
          ? "." + n.argumentExpression.text
          : "[" + n.argumentExpression.getText() + "]";
      return paths(n.expression).map((p) => p + key);
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "at")
      return paths(n.expression.expression).map((p) => p + "[]");
    if (ts.isArrayLiteralExpression(n))
      return n.elements.flatMap((e) => (ts.isSpreadElement(e) ? paths(e.expression) : paths(e)));
    if (
      ts.isBinaryExpression(n) &&
      [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(n.operatorToken.kind)
    )
      return [...paths(n.left), ...paths(n.right)];
    if (ts.isConditionalExpression(n)) return [...paths(n.whenTrue), ...paths(n.whenFalse)];
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      if (n.expression.getText() === "Array.from" && n.arguments.length === 1) return paths(n.arguments[0]);
      // Copying or taking a subset preserves provenance, transforming the elements does not.
      if (/^(?:filter|slice|values)$/.test(n.expression.name.text)) return paths(n.expression.expression);
    }
    return [];
  }
  walk(file, (n) => {
    if (ts.isImportSpecifier(n) && n.propertyName) bind(file, n.name, [n.propertyName.text]);
    if (ts.isVariableDeclaration(n)) {
      const owner = n.parent.parent;
      if (ts.isForOfStatement(owner)) {
        const iterator = owner.expression;
        if (
          ts.isArrayBindingPattern(n.name) &&
          ts.isCallExpression(iterator) &&
          ts.isPropertyAccessExpression(iterator.expression) &&
          iterator.expression.name.text === "entries"
        ) {
          const [index, item] = n.name.elements;
          if (index && ts.isBindingElement(index)) bind(owner, index.name, []);
          if (item && ts.isBindingElement(item))
            bind(
              owner,
              item.name,
              paths(iterator.expression.expression).map((p) => p + "[]"),
            );
          return;
        }
        bind(
          owner,
          n.name,
          paths(owner.expression).map((p) => p + "[]"),
        );
      } else bind(ts.isVariableStatement(owner) ? owner.parent : owner, n.name, paths(n.initializer));
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) {
      const scope = ts.findAncestor(n, (s) => ts.isBlock(s) || ts.isSourceFile(s));
      if (scope) bind(scope, n.left, paths(n.right));
    }
    if (ts.isParameter(n)) {
      const fn = n.parent;
      const call = fn.parent;
      if (
        ts.isCallExpression(call) &&
        ts.isPropertyAccessExpression(call.expression) &&
        /^(forEach|every|some|find|filter|map|flatMap|reduce)$/.test(call.expression.name.text) &&
        fn.parameters[call.expression.name.text === "reduce" ? 1 : 0] === n
      ) {
        bind(
          fn,
          n.name,
          paths(call.expression.expression).map((p) => p + "[]"),
        );
      } else bind(fn, n.name, []);
    }
    if (!ts.isCallExpression(n)) return;
    const fn = n.expression;
    if (ts.isPropertyAccessExpression(fn) && fn.name.text === "includes") {
      const elements = paths(n.arguments[0]).map(elementPath);
      if (paths(fn.expression).some((p) => elements.includes(p + "[]"))) report(n, "includes of own element");
      return;
    }
    const name = ts.isPropertyAccessExpression(fn) ? fn.name.text : paths(fn)[0];
    if (!Object.hasOwn(contracts, name)) return;
    const { input, collection, fields } = contracts[name];
    const source = collection === -1 && ts.isPropertyAccessExpression(fn) ? fn.expression : n.arguments[collection];
    const values = paths(n.arguments[input]).map(elementPath);
    if (paths(source).some((p) => fields.some((f) => values.includes(p + f) || values.includes(p + f + "[]")))) {
      report(n, name + " uses its own expected answer");
    }
  });
}

// Two different sources of instability: scheduler-dependent durations, and
// observing a network collection after a fixed delay instead of a readiness event.
function timing(file: ts.SourceFile, report: Report) {
  const readings = new Set<string>(),
    durations = new Set<string>(),
    constants = new Set<string>();
  const network = new Set<string>();
  const assignments: [string, ts.Node][] = [];
  const comparisons: ts.BinaryExpression[] = [];
  const delays: ts.CallExpression[] = [],
    assertions: ts.CallExpression[] = [];
  const mocked = new Set<ts.Node>();
  function clock(n: ts.Node) {
    if (!ts.isCallExpression(n) || !/^(?:performance|Date)\.now$/.test(n.expression.getText())) return false;
    for (let scope: ts.Node | undefined = n.parent; scope; scope = scope.parent) if (mocked.has(scope)) return false;
    return true;
  }
  const isReading = (n: ts.Node) => clock(unwrap(n)) || readings.has(unwrap(n).getText());
  const literal = (n: ts.Node) => ts.isNumericLiteral(unwrap(n)) || constants.has(n.getText());
  function depends(n: ts.Node, keys: Set<string>): boolean {
    if (ts.isIdentifier(n)) return keys.has(n.text);
    if (ts.isFunctionLike(n))
      return !!ts.forEachChild(n, (c) => (ts.isBlock(c) || ts.isExpression(c) ? depends(c, keys) : false));
    return !!ts.forEachChild(n, (c) => depends(c, keys));
  }
  function duration(n: ts.Node): boolean {
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.MinusToken &&
      isReading(n.left) &&
      isReading(n.right)
    )
      return true;
    if (ts.isIdentifier(n)) return durations.has(n.text);
    if (ts.isCallExpression(n)) {
      if (/^Math\.(max|min|floor|round|ceil)$/.test(n.expression.getText())) return n.arguments.some(duration);
      return durations.has(n.expression.getText());
    }
    if (ts.isBlock(n))
      return n.statements.some((s) => ts.isReturnStatement(s) && s.expression && duration(s.expression));
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return duration(n.body);
    if (ts.isPropertyAccessExpression(n)) return durations.has(n.getText());
    return (
      (ts.isBinaryExpression(n) || ts.isConditionalExpression(n) || ts.isParenthesizedExpression(n)) &&
      !!ts.forEachChild(n, duration)
    );
  }
  walk(file, (n) => {
    if (ts.isVariableDeclaration(n) && n.initializer) {
      if (ts.isIdentifier(n.name)) assignments.push([n.name.text, n.initializer]);
      else
        for (const el of n.name.elements)
          if (ts.isBindingElement(el) && el.propertyName) assignments.push([el.name.getText(), el.propertyName]);
    }
    if (ts.isPropertyAssignment(n)) assignments.push([n.name.getText(), n.initializer]);
    if (ts.isFunctionDeclaration(n) && n.name && n.body) assignments.push([n.name.text, n.body]);
    if (ts.isBinaryExpression(n)) {
      if (n.operatorToken.kind === ts.SyntaxKind.EqualsToken) assignments.push([n.left.getText(), n.right]);
      if (/^(?:[<>]=?|[!=]==?)$/.test(n.operatorToken.getText())) comparisons.push(n);
    }
    if (!ts.isCallExpression(n)) return;
    const name = n.expression.getText();
    if (
      /\.mock\.timers\.enable$|\.useFakeTimers$|\.setSystemTime$/.test(name) ||
      (/\.mock\.method$/.test(name) &&
        /^(?:Date|performance)$/.test(n.arguments[0]?.getText() ?? "") &&
        /^["']now["']$/.test(n.arguments[1]?.getText() ?? ""))
    ) {
      const scope = ts.findAncestor(n, ts.isFunctionLike) ?? file;
      mocked.add(scope);
    }
    if (
      /\.on$/.test(name) &&
      /^["'](?:request|response)["']$/.test(n.arguments[0]?.getText() ?? "") &&
      n.arguments[1]
    ) {
      walk(n.arguments[1], (c) => {
        if (ts.isPropertyAccessExpression(c) && /^(push|add|set)$/.test(c.name.text))
          network.add(c.expression.getText());
      });
    }
    if (/(?:waitForTimeout|sleep|delay)$/.test(name) && n.arguments[0]) delays.push(n);
    if (name === "setTimeout" && n.arguments[1]) {
      const parent = ts.findAncestor(n, ts.isAwaitExpression);
      if (parent && ts.isNewExpression(parent.expression) && parent.expression.expression.getText() === "Promise")
        delays.push(n);
    }
    if (/^(?:assert\b|assertCheck\b|expect\b|check\b)/.test(name)) assertions.push(n);
  });
  // Propagate through aliases and running maxima (including returned closures).
  for (;;) {
    const size = readings.size + durations.size + constants.size + network.size;
    for (const [name, rhs] of assignments) {
      if (isReading(rhs)) readings.add(name);
      if (literal(rhs)) constants.add(name);
      if (duration(rhs)) durations.add(name);
      if (network.size && depends(rhs, network)) network.add(name);
    }
    if (size === readings.size + durations.size + constants.size + network.size) break;
  }
  for (const c of comparisons) {
    const declaration = ts.findAncestor(c, ts.isVariableDeclaration);
    const alias = declaration && ts.isIdentifier(declaration.name) ? new Set([declaration.name.text]) : undefined;
    if (
      !assertions.some(
        (a) =>
          (a.pos <= c.pos && c.end <= a.end) ||
          (alias && a.pos > c.end && a.end <= declaration!.parent.parent.parent.end && depends(a, alias)),
      )
    )
      continue;
    if ((literal(c.right) && duration(c.left)) || (literal(c.left) && duration(c.right)))
      report(c, "wall clock assertion");
  }
  for (const a of assertions) {
    if (
      /^assert\.(?:strictEqual|equal|notStrictEqual|notEqual)$/.test(a.expression.getText()) &&
      a.arguments.length >= 2 &&
      ((literal(a.arguments[1]) && duration(a.arguments[0])) || (literal(a.arguments[0]) && duration(a.arguments[1])))
    ) {
      report(a, "wall clock assertion");
    }
    if (
      ts.isPropertyAccessExpression(a.expression) &&
      /^to(?:Equal|Be(?:LessThan|GreaterThan|LessThanOrEqual|GreaterThanOrEqual)?)$/.test(a.expression.name.text) &&
      a.arguments[0] &&
      literal(a.arguments[0]) &&
      ts.isCallExpression(a.expression.expression) &&
      a.expression.expression.arguments.some(duration)
    ) {
      report(a, "wall clock assertion");
    }
  }
  for (const d of delays) {
    if (!literal(d.arguments[d.expression.getText() === "setTimeout" ? 1 : 0])) continue;
    const stmt = ts.findAncestor(d, ts.isAwaitExpression)?.parent ?? d.parent;
    if (!ts.isExpressionStatement(stmt) || (!ts.isBlock(stmt.parent) && !ts.isSourceFile(stmt.parent))) continue;
    for (const s of stmt.parent.statements) {
      if (s.pos < stmt.end) continue;
      if (assertions.some((a) => a.pos >= s.pos && a.end <= s.end && depends(a, network))) {
        report(d, "fixed network observation window");
        break;
      }
      if (!ts.isVariableStatement(s) && !ts.isExpressionStatement(s)) break;
      if (s.getText().includes("await ")) break;
    }
  }
}

export function scan(check: Check, path: string, code: string) {
  const file = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
  const issues: string[] = [];
  (check === "selfproof" ? selfproof : timing)(file, (n, reason) => {
    issues.push(
      path +
        ":" +
        (file.getLineAndCharacterOfPosition(n.getStart()).line + 1) +
        " " +
        reason +
        " " +
        n.getText().slice(0, 100),
    );
  });
  return issues;
}

export function scanFiles(check: Check, files: string[] = []) {
  const targets = files.length
    ? files
    : globSync(["{src,scripts,worker}/**/*.test.{ts,tsx}", ...(check === "timing" ? ["scripts/**/e2e*.mjs"] : [])], {
        cwd: root,
      });
  if (!targets.length) throw Error("No test files found");
  return targets.flatMap((path) => scan(check, path, readFileSync(resolve(root, path), "utf8")));
}
