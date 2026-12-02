import ts from "typescript"

const UNKNOWN: unique symbol = Symbol("unknown")
type Value = string | number | boolean | null | undefined | RegExp | Value[] | { [key: string]: Value } | typeof UNKNOWN
type Env = Map<string, Value>
type Tri = boolean | typeof UNKNOWN
type Assumption = { expression: ts.Expression; expected: boolean }
type State = Assumption[]

const truth = (value: Value): Tri => value === UNKNOWN ? UNKNOWN : !!value
const valuesEqual = (a: Value, b: Value) => a !== UNKNOWN && b !== UNKNOWN && a === b

function regularExpression(node: ts.Node) {
  if (!ts.isRegularExpressionLiteral(node)) return UNKNOWN
  const text = node.text
  const match = /^\/(.*)\/([a-z]*)$/.exec(text)
  try { return match ? new RegExp(match[1]!, match[2]!) : new RegExp(text) } catch { return UNKNOWN }
}

function evaluate(node: ts.Expression | undefined, env: Env): Value {
  if (!node) return UNKNOWN
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
    || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) return evaluate(node.expression, env)
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false
  if (ts.isRegularExpressionLiteral(node)) return regularExpression(node)
  if (ts.isIdentifier(node)) {
    if (node.text === "undefined") return undefined
    return env.has(node.text) ? env.get(node.text)! : UNKNOWN
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.map((element) => evaluate(element, env))
  if (ts.isPropertyAccessExpression(node)) {
    const target = evaluate(node.expression, env)
    if (target === UNKNOWN) return UNKNOWN
    if (node.name.text === "length" && (Array.isArray(target) || typeof target === "string")) return target.length
    if (target !== null && (typeof target === "object" || typeof target === "function")) {
      const value = (target as Record<string, Value>)[node.name.text]
      return value === undefined ? UNKNOWN : value
    }
    return UNKNOWN
  }
  if (ts.isElementAccessExpression(node)) {
    const target = evaluate(node.expression, env), index = evaluate(node.argumentExpression, env)
    if (target === UNKNOWN || index === UNKNOWN) return UNKNOWN
    if (Array.isArray(target) && typeof index === "number") return target[index]
    if (target !== null && (typeof target === "object") && (typeof index === "string" || typeof index === "number")) {
      const value = (target as Record<string, Value>)[String(index)]
      return value === undefined ? UNKNOWN : value
    }
    return UNKNOWN
  }
  if (ts.isPrefixUnaryExpression(node)) {
    const value = evaluate(node.operand, env)
    if (node.operator === ts.SyntaxKind.ExclamationToken) {
      const state = truth(value)
      return state === UNKNOWN ? UNKNOWN : !state
    }
    if (node.operator === ts.SyntaxKind.TypeOfKeyword) return value === UNKNOWN ? UNKNOWN : typeof value
    if (node.operator === ts.SyntaxKind.PlusToken) return typeof value === "number" ? value : UNKNOWN
    if (node.operator === ts.SyntaxKind.MinusToken) return typeof value === "number" ? -value : UNKNOWN
    return UNKNOWN
  }
  if (ts.isConditionalExpression(node)) {
    const condition = truth(evaluate(node.condition, env))
    if (condition === true) return evaluate(node.whenTrue, env)
    if (condition === false) return evaluate(node.whenFalse, env)
    const yes = evaluate(node.whenTrue, env), no = evaluate(node.whenFalse, env)
    return valuesEqual(yes, no) ? yes : UNKNOWN
  }
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
      const left = truth(evaluate(node.left, env))
      if (left === false) return false
      const right = truth(evaluate(node.right, env))
      if (left === true) return right
      return right === false ? false : UNKNOWN
    }
    if (operator === ts.SyntaxKind.BarBarToken) {
      const left = truth(evaluate(node.left, env))
      if (left === true) return true
      const right = truth(evaluate(node.right, env))
      if (left === false) return right
      return right === true ? true : UNKNOWN
    }
    const left = evaluate(node.left, env)
    if (operator === ts.SyntaxKind.QuestionQuestionToken) {
      if (left === UNKNOWN) return UNKNOWN
      return left === null || left === undefined ? evaluate(node.right, env) : left
    }
    const right = evaluate(node.right, env)
    if (left === UNKNOWN || right === UNKNOWN) return UNKNOWN
    switch (operator) {
      case ts.SyntaxKind.EqualsEqualsEqualsToken: return left === right
      case ts.SyntaxKind.ExclamationEqualsEqualsToken: return left !== right
      case ts.SyntaxKind.EqualsEqualsToken: return left == right
      case ts.SyntaxKind.ExclamationEqualsToken: return left != right
      case ts.SyntaxKind.LessThanToken: return (left as number) < (right as number)
      case ts.SyntaxKind.LessThanEqualsToken: return (left as number) <= (right as number)
      case ts.SyntaxKind.GreaterThanToken: return (left as number) > (right as number)
      case ts.SyntaxKind.GreaterThanEqualsToken: return (left as number) >= (right as number)
      case ts.SyntaxKind.PlusToken:
        if (typeof left === "number" && typeof right === "number") return left + right
        if (typeof left === "string" && typeof right === "string") return left + right
        return UNKNOWN
      default: return UNKNOWN
    }
  }
  if (ts.isCallExpression(node)) {
    const args = node.arguments.map((argument) => evaluate(argument, env))
    if (ts.isPropertyAccessExpression(node.expression)) {
      const target = evaluate(node.expression.expression, env), name = node.expression.name.text, first = args[0]
      if (name === "test" && target instanceof RegExp && typeof first === "string") return target.test(first)
      if (name === "includes" && Array.isArray(target)) {
        if (first === UNKNOWN || target.some((item) => item === UNKNOWN)) return UNKNOWN
        return target.some((item) => valuesEqual(item, first))
      }
      if (name === "startsWith" && typeof target === "string" && typeof first === "string") return target.startsWith(first)
      if (name === "endsWith" && typeof target === "string" && typeof first === "string") return target.endsWith(first)
      if (name === "isArray" && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "Array") return first === UNKNOWN ? UNKNOWN : Array.isArray(first)
    }
    return UNKNOWN
  }
  return UNKNOWN
}

function bindPattern(name: ts.BindingName, value: Value, env: Env) {
  if (ts.isIdentifier(name)) { env.set(name.text, value); return }
  if (ts.isArrayBindingPattern(name)) {
    const values = Array.isArray(value) ? value : []
    name.elements.forEach((element, index) => {
      if (!ts.isOmittedExpression(element)) bindPattern(element.name, values[index], env)
    })
    return
  }
  for (const element of name.elements) bindPattern(element.name, UNKNOWN, env)
}

const unwrap = (node: ts.Expression): ts.Expression => {
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
    || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node) || ts.isAwaitExpression(node)) return unwrap(node.expression)
  return node
}

function directSuccess(node: ts.Expression) {
  const expression = unwrap(node)
  if (ts.isNewExpression(expression) && ts.isIdentifier(expression.expression) && expression.expression.text === "Response") return true
  return ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && expression.expression.text === "reply"
}

function scanFunction(
  fn: ts.FunctionDeclaration,
  pathVariable: string,
  parts: string[],
  method: string,
  sourceFile: ts.SourceFile,
  matches: string[],
) {
  const base: Env = new Map([
    [pathVariable, parts],
    ["r", { method }],
    ["method", method],
  ])

  const consistent = (assumption: Assumption, env: Env) => {
    const actual = truth(evaluate(assumption.expression, env))
    return actual === UNKNOWN || actual === assumption.expected
  }

  const record = (node: ts.Node, env: Env, states: State[]) => {
    if (!states.some((state) => state.every((assumption) => consistent(assumption, env)))) return
    const at = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    const label = `${sourceFile.fileName}:${at.line + 1}`
    if (!matches.includes(label)) matches.push(label)
  }

  function unique(states: State[]) {
    const seen = new Map<string, State>()
    for (const state of states) {
      const key = state.map((assumption) => `${assumption.expected ? "+" : "-"}${assumption.expression.getText(sourceFile)}`).join("\n")
      if (!seen.has(key)) seen.set(key, state)
    }
    return [...seen.values()]
  }

  function scanStatements(statements: readonly ts.Statement[], env: Env, initial: State[]): State[] {
    let states = initial
    for (const statement of statements) {
      if (!states.length) break
      states = scanStatement(statement, env, states)
    }
    return states
  }

  function scanBranch(statement: ts.Statement, env: Env, states: State[]) {
    return scanStatement(statement, new Map(env), states)
  }

  function scanIf(statement: ts.IfStatement, env: Env, states: State[]): State[] {
    const out: State[] = []
    for (const state of states) {
      const positive: State = [...state, { expression: statement.expression, expected: true }]
      const negative: State = [...state, { expression: statement.expression, expected: false }]
      const actual = truth(evaluate(statement.expression, env))
      if (actual !== false && positive.every((assumption) => consistent(assumption, env)))
        out.push(...scanBranch(statement.thenStatement, env, [positive]))
      if (actual !== true && negative.every((assumption) => consistent(assumption, env))) {
        if (statement.elseStatement) out.push(...scanBranch(statement.elseStatement, env, [negative]))
        else out.push(negative)
      }
    }
    return unique(out)
  }

  function scanBody(body: ts.ConciseBody, env: Env, states: State[]) {
    if (ts.isBlock(body)) scanStatements(body.statements, new Map(env), states)
    else {
      scanWrappers(body, env, states)
      if (directSuccess(body)) record(body, env, states)
    }
  }

  function scanWrappers(node: ts.Node, env: Env, states: State[]) {
    const visit = (current: ts.Node): void => {
      if (ts.isCallExpression(current) && ts.isIdentifier(current.expression)
        && ["transaction", "readSnapshot", "asActor"].includes(current.expression.text)) {
        for (const argument of current.arguments) {
          if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) {
            for (const state of states) scanBody(argument.body, new Map(env), [state])
          } else visit(argument)
        }
        return
      }
      ts.forEachChild(current, visit)
    }
    visit(node)
  }

  function scanReturn(statement: ts.ReturnStatement, env: Env, states: State[]) {
    if (statement.expression) {
      scanWrappers(statement.expression, env, states)
      if (directSuccess(statement.expression)) record(statement, env, states)
    }
  }

  function scanStatement(statement: ts.Statement, env: Env, states: State[]): State[] {
    if (ts.isIfStatement(statement)) return scanIf(statement, env, states)
    if (ts.isBlock(statement)) return scanStatements(statement.statements, new Map(env), states)
    if (ts.isReturnStatement(statement)) { scanReturn(statement, env, states); return [] }
    if (ts.isThrowStatement(statement)) return []
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const value = declaration.initializer ? evaluate(declaration.initializer, env) : UNKNOWN
        if (!(ts.isIdentifier(declaration.name) && declaration.name.text === pathVariable)) bindPattern(declaration.name, value, env)
        if (declaration.initializer) scanWrappers(declaration.initializer, env, states)
      }
      return states
    }
    if (ts.isExpressionStatement(statement)) { scanWrappers(statement.expression, env, states); return states }
    if (ts.isTryStatement(statement)) return scanStatements(statement.tryBlock.statements, new Map(env), states)
    return states
  }

  scanStatements(fn.body!.statements, base, [[]])
}

export function checkEngineRoute(source: string, method: string, path: string) {
  const sourceFile = ts.createSourceFile("server/engine.ts", source, ts.ScriptTarget.ES2023, true, ts.ScriptKind.TS)
  const parts = path.split("/").filter(Boolean).slice(2).map((part) => part.startsWith(":") ? "a1" : part)
  const matches: string[] = []
  for (const [name, pathVariable] of [["consumer", "parts"], ["engine", "p"]] as const) {
    const fn = sourceFile.statements.find((statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === name)
    if (!fn?.body) throw new Error(`server/engine.ts: ${name} function not found`)
    scanFunction(fn, pathVariable, parts, method, sourceFile, matches)
  }
  return { matched: matches.length > 0, matches }
}
