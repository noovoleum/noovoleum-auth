import ts from "typescript"

export type EngineRouteResult = {
  matched: boolean
  matches: Array<{ assumptions: string[]; response: string }>
  problems: string[]
}

type Value =
  | { kind: "unknown" }
  | { kind: "string"; value: string }
  | { kind: "number"; value: number }
  | { kind: "boolean"; value: boolean }
  | { kind: "array"; values: Value[] }
  | { kind: "regexp"; source: string; flags: string }
  | { kind: "object"; properties: Map<string, Value> }

const UNKNOWN: Value = { kind: "unknown" }
type Env = Map<string, Value>
type Deps = { route: boolean; runtime: boolean }
type State = { assumptions: Array<{ expression: ts.Expression; truth: boolean }> }
type Problem = { key: string; text: string }

const WRAPPERS = new Set(["asActor", "transaction", "readSnapshot"])
// The checker accepts only the dispatch shapes server/engine.ts actually uses and refuses the rest with a source
// location. Each exact text below is one of those shapes; editing it in the engine is a refusal, not a new model.
// engine's forwarding prologue: the two declarations, then the immediate return.
const PROLOGUE = 'const u = new URL(r.url), p = u.pathname.slice("/v1/engine/".length).split("/").map(decodeURIComponent)'
const FORWARD = 'if (["authorization", "changes"].includes(p[0]!)) return await consumer(r, p, u)'
// consumer's long-poll: the only try/finally accepted, with this exact waiter from the real wakeup helper.
const WAITING = "const waiting = Number(wait) ? await authorizationWakeup(app.app,client,Number(wait),r.signal) : undefined"
const WAKEUP_IMPORT = 'import { authorizationWakeup } from "./wakeup.ts"'
// The guard that separates template attachments from template operations (ponytail: specific to that one overlap).
const ATTACHMENT_GUARD = 'p[4] === "members" && ID.test(p[5] ?? "")'
const isErrCall = (node: ts.Node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "err"
const unwrap = (expression: ts.Expression) => {
  while (ts.isAwaitExpression(expression) || ts.isParenthesizedExpression(expression)) expression = expression.expression
  return expression
}
// `err(…)` is typed `never` (it throws), so a bare `err(…)` statement ends the path like `throw`.
const exits = (expression: ts.Expression): boolean => isErrCall(unwrap(expression))
const LOGICAL = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]
const routeName = (env: Env, name: string) => env.has(`#route:${name}`)

const truth = (v: Value): boolean | "UNKNOWN" => {
  if (v.kind === "boolean") return v.value
  if (v.kind === "string") return v.value.length > 0
  if (v.kind === "number") return v.value !== 0
  return "UNKNOWN"
}

function evaluate(node: ts.Node | undefined, env: Env): Value {
  if (!node) return UNKNOWN
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) || ts.isTypeAssertionExpression(node)) return evaluate(node.expression, env)
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { kind: "string", value: node.text }
  if (ts.isNumericLiteral(node)) return { kind: "number", value: Number(node.text) }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { kind: "boolean", value: true }
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { kind: "boolean", value: false }
  if (ts.isRegularExpressionLiteral(node)) {
    const lastSlash = node.text.lastIndexOf("/")
    return { kind: "regexp", source: node.text.slice(1, lastSlash), flags: node.text.slice(lastSlash + 1) }
  }
  if (ts.isArrayLiteralExpression(node)) return { kind: "array", values: node.elements.map((element) => evaluate(element, env)) }
  if (ts.isIdentifier(node)) return env.get(node.text) ?? UNKNOWN
  if (ts.isElementAccessExpression(node)) {
    const target = evaluate(node.expression, env)
    const index = evaluate(node.argumentExpression, env)
    if (target.kind === "array" && index.kind === "number" && Number.isInteger(index.value)) return target.values[index.value] ?? { kind: "string", value: "" }
    if (target.kind === "object" && index.kind === "string") return target.properties.get(index.value) ?? UNKNOWN
    return UNKNOWN
  }
  if (ts.isPropertyAccessExpression(node)) {
    if (ts.isIdentifier(node.expression) && node.expression.text === "r" && node.name.text === "method") {
      const request = env.get("r")
      if (request?.kind === "object") return request.properties.get("method") ?? UNKNOWN
    }
    if (node.name.text === "length") {
      const target = evaluate(node.expression, env)
      if (target.kind === "array") return { kind: "number", value: target.values.length }
      if (target.kind === "string") return { kind: "number", value: target.value.length }
    }
    const target = evaluate(node.expression, env)
    if (target.kind === "object") return target.properties.get(node.name.text) ?? UNKNOWN
    return UNKNOWN
  }
  if (ts.isPrefixUnaryExpression(node)) {
    const value = evaluate(node.operand, env)
    if (node.operator === ts.SyntaxKind.ExclamationToken) {
      const result = truth(value)
      return result === "UNKNOWN" ? UNKNOWN : { kind: "boolean", value: !result }
    }
    if (node.operator === ts.SyntaxKind.PlusToken && value.kind === "number") return value
    if (node.operator === ts.SyntaxKind.MinusToken && value.kind === "number") return { kind: "number", value: -value.value }
    return UNKNOWN
  }
  if (ts.isTypeOfExpression(node)) {
    const value = evaluate(node.expression, env)
    if (value.kind === "unknown") return UNKNOWN
    const type = value.kind === "array" ? "object" : value.kind === "regexp" ? "object" : value.kind
    return { kind: "string", value: type }
  }
  if (ts.isCallExpression(node)) {
    if (ts.isPropertyAccessExpression(node.expression)) {
      const target = evaluate(node.expression.expression, env)
      const args = node.arguments.map((argument) => evaluate(argument, env))
      // A `g`/`y` regex keeps lastIndex between calls, so its result depends on history: unresolved, never evidence.
      if (node.expression.name.text === "test" && target.kind === "regexp" && /[gy]/.test(target.flags)) return UNKNOWN
      if (node.expression.name.text === "test" && target.kind === "regexp" && args[0]?.kind === "string") {
        try {
          return { kind: "boolean", value: new RegExp(target.source, target.flags).test(args[0].value) }
        } catch {
          return UNKNOWN
        }
      }
      if (node.expression.name.text === "includes" && target.kind === "array" && args.length) {
        return { kind: "boolean", value: target.values.some((value) => JSON.stringify(value) === JSON.stringify(args[0])) }
      }
      if ((node.expression.name.text === "includes" || node.expression.name.text === "startsWith" || node.expression.name.text === "endsWith") && target.kind === "string" && args[0]?.kind === "string") {
        const method = node.expression.name.text as "includes" | "startsWith" | "endsWith"
        return { kind: "boolean", value: target.value[method](args[0].value) }
      }
    }
    return UNKNOWN
  }
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken) {
      const left = truth(evaluate(node.left, env))
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
        if (left === false) return { kind: "boolean", value: false }
        const right = truth(evaluate(node.right, env))
        if (left === true) return right === "UNKNOWN" ? UNKNOWN : { kind: "boolean", value: right }
        return right === false ? { kind: "boolean", value: false } : UNKNOWN
      }
      if (left === true) return { kind: "boolean", value: true }
      const right = truth(evaluate(node.right, env))
      if (left === false) return right === "UNKNOWN" ? UNKNOWN : { kind: "boolean", value: right }
      return right === true ? { kind: "boolean", value: true } : UNKNOWN
    }
    if (operator === ts.SyntaxKind.QuestionQuestionToken) {
      const left = evaluate(node.left, env)
      const empty = left.kind === "unknown" ? "UNKNOWN" : left.kind === "string" && left.value === "" ? true : false
      if (empty === false) return left
      if (empty === true) return evaluate(node.right, env)
      return UNKNOWN
    }
    const left = evaluate(node.left, env)
    const right = evaluate(node.right, env)
    if (operator === ts.SyntaxKind.PlusToken && left.kind === "string" && right.kind === "string") return { kind: "string", value: left.value + right.value }
    if ([ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken].includes(operator)) {
      if (left.kind !== "number" || right.kind !== "number") return UNKNOWN
      if (operator === ts.SyntaxKind.LessThanToken) return { kind: "boolean", value: left.value < right.value }
      if (operator === ts.SyntaxKind.LessThanEqualsToken) return { kind: "boolean", value: left.value <= right.value }
      if (operator === ts.SyntaxKind.GreaterThanToken) return { kind: "boolean", value: left.value > right.value }
      return { kind: "boolean", value: left.value >= right.value }
    }
    if (operator === ts.SyntaxKind.EqualsEqualsEqualsToken || operator === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
      if (left.kind === "unknown" || right.kind === "unknown") return UNKNOWN
      const equal = JSON.stringify(left) === JSON.stringify(right)
      return { kind: "boolean", value: operator === ts.SyntaxKind.EqualsEqualsEqualsToken ? equal : !equal }
    }
  }
  return UNKNOWN
}

function deps(node: ts.Node | undefined, env: Env, routeVars: Set<string>, constantVars: Set<string>): Deps {
  const none = { route: false, runtime: false }
  if (!node) return none
  const merge = (...items: Deps[]): Deps => ({ route: items.some((item) => item.route), runtime: items.some((item) => item.runtime) })
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) || ts.isTypeAssertionExpression(node) || ts.isTypeOfExpression(node)) return deps(node.expression, env, routeVars, constantVars)
  if (ts.isPrefixUnaryExpression(node)) return deps(node.operand, env, routeVars, constantVars)
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return none
  if (ts.isIdentifier(node)) {
    if (node.text === "r") return { route: false, runtime: true }
    if (routeVars.has(node.text)) return { route: true, runtime: false }
    if (constantVars.has(node.text)) return none
    return { route: false, runtime: true }
  }
  if (ts.isPropertyAccessExpression(node)) {
    if (ts.isIdentifier(node.expression) && node.expression.text === "r") {
      return node.name.text === "method" ? { route: true, runtime: false } : { route: false, runtime: true }
    }
    return deps(node.expression, env, routeVars, constantVars)
  }
  if (ts.isElementAccessExpression(node)) return merge(deps(node.expression, env, routeVars, constantVars), deps(node.argumentExpression, env, routeVars, constantVars))
  if (ts.isCallExpression(node)) {
    const callee = ts.isIdentifier(node.expression) && !routeVars.has(node.expression.text) && !constantVars.has(node.expression.text) ? none : deps(node.expression, env, routeVars, constantVars)
    return merge(callee, ...node.arguments.map((argument) => deps(argument, env, routeVars, constantVars)))
  }
  if (ts.isArrayLiteralExpression(node)) return merge(...node.elements.map((element) => deps(element, env, routeVars, constantVars)))
  if (ts.isObjectLiteralExpression(node)) return merge(...node.properties.map((property) => deps(property, env, routeVars, constantVars)))
  if (ts.isBinaryExpression(node)) return merge(deps(node.left, env, routeVars, constantVars), deps(node.right, env, routeVars, constantVars))
  if (ts.isConditionalExpression(node)) return merge(deps(node.condition, env, routeVars, constantVars), deps(node.whenTrue, env, routeVars, constantVars), deps(node.whenFalse, env, routeVars, constantVars))
  if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) return deps(node.expression, env, routeVars, constantVars)
  if (ts.isPropertyAssignment(node)) return deps(node.initializer, env, routeVars, constantVars)
  if (ts.isTemplateExpression(node)) return merge(...node.templateSpans.map((span) => deps(span.expression, env, routeVars, constantVars)))
  return none
}

function consistent(assumptions: State["assumptions"], parts: Value[], method: string, env: Env) {
  for (const assumption of assumptions) {
    const branchEnv: Env = new Map(env)
    branchEnv.set("parts", { kind: "array", values: parts })
    const result = truth(evaluate(assumption.expression, branchEnv))
    if (result !== "UNKNOWN" && result !== assumption.truth) return false
  }
  return true
}

function scanFunction(fn: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction, sourceFile: ts.SourceFile, parts: Value[], method: string, consumer: ts.FunctionDeclaration | undefined) {
  const methodValue: Value = { kind: "string", value: method }
  const partsValue: Value = { kind: "array", values: parts }
  const pathVariable = ts.isFunctionDeclaration(fn) && fn.name?.text === "consumer" ? "parts" : "p"
  const routeVars = new Set(["method", pathVariable])
  const constantVars = new Set<string>()
  const routeIndices = new Map<string, number>()
  const base: Env = new Map()
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer || !ts.isRegularExpressionLiteral(declaration.initializer)) continue
      base.set(declaration.name.text, evaluate(declaration.initializer, base))
      constantVars.add(declaration.name.text)
    }
  }
  base.set("method", methodValue)
  base.set(pathVariable, partsValue)
  base.set("r", { kind: "object", properties: new Map([["method", methodValue]]) })
  const matches: Array<{ assumptions: string[]; response: string }> = []
  const problems: Problem[] = []
  const seenProblems = new Set<string>()

  const problem = (node: ts.Node, message: string) => {
    const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    const key = `${position.line + 1}:${position.character + 1}:${message}`
    if (seenProblems.has(key)) return
    seenProblems.add(key)
    problems.push({ key, text: `server/engine.ts:${position.line + 1}:${position.character + 1}: ${message}` })
  }

  const callName = (node: ts.CallExpression) => {
    const expression = node.expression
    return ts.isIdentifier(expression) ? expression.text : ts.isPropertyAccessExpression(expression) ? expression.name.text : ""
  }

  const whitelistedRouteCall = (node: ts.CallExpression, env: Env) => {
    if (!ts.isPropertyAccessExpression(node.expression)) return false
    const name = node.expression.name.text
    if (!["test", "includes", "startsWith", "endsWith"].includes(name)) return false
    const target = evaluate(node.expression.expression, env)
    const args = node.arguments.map((argument) => evaluate(argument, env))
    if (name === "test") return target.kind === "regexp" && args[0]?.kind === "string"
    if (name === "includes") return target.kind !== "unknown" && args.every((argument) => argument.kind !== "unknown")
    return target.kind === "string" && args[0]?.kind === "string"
  }

  const validateRouteExpression = (node: ts.Node, env: Env) => {
    const visit = (current: ts.Node) => {
      if (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) return
      // The skipped operand of a decided `&&`/`||` never runs, so it is not validated.
      if (ts.isBinaryExpression(current) && (current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || current.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
        visit(current.left)
        const left = truth(evaluate(current.left, env))
        if (left !== (current.operatorToken.kind === ts.SyntaxKind.BarBarToken)) visit(current.right)
        return
      }
      const dependency = deps(current, env, routeVars, constantVars)
      if (ts.isCallExpression(current)) {
        const routeMethod = ts.isPropertyAccessExpression(current.expression) && ["test", "includes", "startsWith", "endsWith"].includes(current.expression.name.text) && current.arguments.some((argument) => deps(argument, env, routeVars, constantVars).route)
        if (routeMethod) {
          if (!whitelistedRouteCall(current, env) || evaluate(current, env).kind === "unknown") problem(current, `unresolved route-selecting call '${current.getText(sourceFile)}'`)
        } else {
          if (!dependency.route) return
          if (!dependency.runtime) {
            if (!whitelistedRouteCall(current, env)) problem(current, `unsupported route-selecting call '${current.expression.getText(sourceFile)}'`)
            else if (evaluate(current, env).kind === "unknown") problem(current, `unresolved route-selecting call '${current.getText(sourceFile)}'`)
          } else return
        }
      } else if (dependency.route && !dependency.runtime && evaluate(current, env).kind === "unknown") {
        problem(current, `unresolved route-selecting expression '${current.getText(sourceFile)}'`)
      }
      ts.forEachChild(current, visit)
    }
    visit(node)
  }

  // A response is success evidence only when its status is absent (200) or a numeric literal under 400. Any other
  // explicit status (a ternary, a variable, 4xx/5xx) is refused as evidence rather than evaluated.
  const literalStatus = (status: ts.Node | undefined) => !status ? 200 : ts.isNumericLiteral(status) ? Number(status.text) : undefined
  const statusOf = (expression: ts.Expression): number | undefined => {
    const unwrapped = unwrap(expression)
    if (ts.isNewExpression(unwrapped) && ts.isIdentifier(unwrapped.expression) && unwrapped.expression.text === "Response") {
      const init = unwrapped.arguments?.[1]
      if (!init) return 200
      if (!ts.isObjectLiteralExpression(init)) return undefined
      const property = init.properties.find((item) => item.name?.getText(sourceFile) === "status")
      if (!property) return init.properties.some((item) => !ts.isPropertyAssignment(item)) ? undefined : 200
      return ts.isPropertyAssignment(property) ? literalStatus(property.initializer) : undefined
    }
    if (ts.isCallExpression(unwrapped) && ["reply", "respond"].includes(callName(unwrapped))) return literalStatus(unwrapped.arguments[1])
    return undefined
  }

  const containsWrapperCall = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node) && WRAPPERS.has(callName(node))) return true
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return false
    return ts.forEachChild(node, containsWrapperCall) === true
  }

  const directSuccess = (expression: ts.Expression): string | undefined => {
    let unwrapped = expression
    while (ts.isParenthesizedExpression(unwrapped) || ts.isAwaitExpression(unwrapped) || ts.isAsExpression(unwrapped)) unwrapped = unwrapped.expression
    if (ts.isCallExpression(unwrapped) && ["reply", "respond"].includes(callName(unwrapped)) && unwrapped.arguments.some((argument) => containsWrapperCall(argument))) return undefined
    const status = statusOf(unwrapped)
    return status !== undefined && status < 400 ? unwrapped.getText(sourceFile).slice(0, 120) : undefined
  }

  // Path segments read by the parts of `node` that actually run: the skipped side of a short-circuit or ternary reads nothing.
  const collectPathIndices = (node: ts.Node, env: Env, out: Set<number>) => {
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && ["p", "parts"].includes(node.expression.text) && ts.isNumericLiteral(node.argumentExpression)) out.add(Number(node.argumentExpression.text))
    else if (ts.isIdentifier(node)) {
      const index = routeIndices.get(node.text)
      if (index !== undefined) out.add(index)
    }
    if (ts.isCallExpression(node) && !whitelistedRouteCall(node, env)) return
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
      collectPathIndices(node.left, env, out)
      const left = evaluate(node.left, env)
      const runsRight = node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ? left.kind === "string" && left.value === ""
        : truth(left) === (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
      if (runsRight) collectPathIndices(node.right, env, out)
      return
    }
    if (ts.isConditionalExpression(node)) {
      collectPathIndices(node.condition, env, out)
      const condition = truth(evaluate(node.condition, env))
      if (condition !== "UNKNOWN") collectPathIndices(condition ? node.whenTrue : node.whenFalse, env, out)
      return
    }
    ts.forEachChild(node, (child) => collectPathIndices(child, env, out))
  }

  // Segments a predicate pins when it evaluates to `want`: only operands that ran and decided the outcome count.
  const pinned = (node: ts.Expression, env: Env, want: boolean, out: Set<number>) => {
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) || ts.isAsExpression(node)) return pinned(node.expression, env, want, out)
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return pinned(node.operand, env, !want, out)
    if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
      const and = node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      // `a && b` is true (`a || b` false) only when both ran with that value.
      if (want === and) { pinned(node.left, env, want, out); pinned(node.right, env, want, out); return }
      const left = truth(evaluate(node.left, env))
      if (left === "UNKNOWN") return // which operand decided is unknown: pins nothing
      if (left === want) return pinned(node.left, env, want, out) // decided by the left; the right never ran
      pinned(node.left, env, left, out)
      pinned(node.right, env, want, out)
      return
    }
    if (truth(evaluate(node, env)) === want) collectPathIndices(node, env, out)
  }

  const record = (states: State[], env: Env, response: string) => {
    const state = states[states.length - 1]
    if (!state) return
    if (!consistent(state.assumptions, parts, method, env)) return
    const covered = new Set<number>()
    const branchEnv: Env = new Map(env)
    branchEnv.set("parts", partsValue)
    for (const assumption of state.assumptions) pinned(assumption.expression, branchEnv, assumption.truth, covered)
    for (let index = 0; index < parts.length; index++) if (!covered.has(index)) return
    // An attachment-shaped path (orgs/:org/templates/:id/members/:member) is credited only under the exact ATTACHMENT_GUARD,
    // so neither a template operation nor a rewritten attachment check can stand in for the attachment arm.
    const at = (index: number) => parts[index]?.kind === "string" ? (parts[index] as { value: string }).value : undefined
    if (parts.length === 6 && at(0) === "orgs" && at(2) === "templates" && at(4) === "members"
      && !state.assumptions.some((assumption) => assumption.truth && assumption.expression.getText(sourceFile) === ATTACHMENT_GUARD)) return
    matches.push({ assumptions: state.assumptions.map((assumption) => `${assumption.truth ? "" : "!"}${assumption.expression.getText(sourceFile)}`), response })
  }

  let scanningConsumer = false
  const scanConsumer = (env: Env, states: State[]) => {
    if (!consumer?.body || scanningConsumer) return
    scanningConsumer = true
    routeVars.add("parts")
    const childEnv: Env = new Map(env)
    childEnv.set("parts", env.get(pathVariable) ?? partsValue)
    scanStatements(consumer.body.statements, childEnv, states)
    scanningConsumer = false
  }

  const scanBody = (body: ts.ConciseBody, env: Env, states: State[]) => {
    if (ts.isBlock(body)) scanStatements(body.statements, env, states)
    else {
      scanExpressionCalls(body, env, states)
      const response = directSuccess(body)
      if (response) record(states, env, response)
    }
  }

  // The one supported forwarding is engine's exact prologue: PROLOGUE as the first statement of the try directly in
  // engine's body, FORWARD immediately after it, and no earlier statement touching r, p, u or consumer. Any other shape is
  // refused rather than modelled (no mutation or alias analysis).
  const supportedForward = (node: ts.CallExpression) => {
    if (scanningConsumer || pathVariable !== "p" || !consumer || !fn.body || !ts.isBlock(fn.body)) return false
    if (consumer.parameters.map((param) => param.name.getText(sourceFile)).join(",") !== "r,parts,u" || fn.parameters[0]?.name.getText(sourceFile) !== "r") return false
    const forward = node.parent?.parent?.parent, block = forward?.parent, attempt = block?.parent
    if (!forward || !ts.isIfStatement(forward) || forward.getText(sourceFile) !== FORWARD || !block || !ts.isBlock(block) || !attempt || !ts.isTryStatement(attempt) || attempt.tryBlock !== block || attempt.parent !== fn.body) return false
    if (block.statements[0]?.getText(sourceFile) !== PROLOGUE || block.statements[1] !== forward) return false
    const touches = (current: ts.Node): boolean => (ts.isIdentifier(current) && ["r", "p", "u", "consumer"].includes(current.text)) || ts.forEachChild(current, touches) === true
    return !fn.body.statements.slice(0, fn.body.statements.indexOf(attempt)).some(touches)
  }

  // A ternary or short-circuit that selects on the route gets the same validation as an `if`; an arm it cannot resolve
  // is not evidence. A runtime-only condition (headers, body, database) may take either arm.
  // Arms with no wrapper callback or consumer call can never become evidence, so a data ternary needs no validation.
  const canEvidence = (node: ts.Node): boolean => {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return false
    if (ts.isCallExpression(node) && (WRAPPERS.has(callName(node)) || (ts.isIdentifier(node.expression) && node.expression.text === "consumer"))) return true
    return ts.forEachChild(node, canEvidence) === true
  }
  const selectedArms = (condition: ts.Expression, env: Env, arms: ts.Node[]): boolean | "BOTH" | "NONE" => {
    if (!arms.some(canEvidence)) return "BOTH"
    const routed = deps(condition, env, routeVars, constantVars).route
    if (routed) validateRouteExpression(condition, env)
    const value = truth(evaluate(condition, env))
    if (value !== "UNKNOWN") return value
    return routed ? "NONE" : "BOTH"
  }

  function scanExpressionCalls(node: ts.Node, env: Env, states: State[]) {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) || ts.isTypeAssertionExpression(node)) {
      scanExpressionCalls(node.expression, env, states)
      return
    }
    if (ts.isConditionalExpression(node)) {
      scanExpressionCalls(node.condition, env, states)
      const arms = selectedArms(node.condition, env, [node.whenTrue, node.whenFalse])
      if (arms === true || arms === "BOTH") scanExpressionCalls(node.whenTrue, env, assume(states, node.condition, true))
      if (arms === false || arms === "BOTH") scanExpressionCalls(node.whenFalse, env, assume(states, node.condition, false))
      return
    }
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
      scanExpressionCalls(node.left, env, states)
      const kind = node.operatorToken.kind
      if (kind === ts.SyntaxKind.QuestionQuestionToken) {
        // Refused, not modelled: nullish versus empty segment is not something the checker tracks.
        if (canEvidence(node.right)) problem(node, "unsupported '??' before a response callback")
        return
      }
      const arms = selectedArms(node.left, env, [node.right])
      const and = kind === ts.SyntaxKind.AmpersandAmpersandToken
      if (arms === "BOTH" || arms === and) scanExpressionCalls(node.right, env, assume(states, node.left, and))
      return
    }
    if (ts.isCallExpression(node)) {
      const name = callName(node)
      if (name === "consumer" && ts.isIdentifier(node.expression)) {
        if (supportedForward(node)) scanConsumer(env, states)
        else problem(node, `unsupported consumer forwarding '${node.getText(sourceFile)}'`)
        return
      }
      if (!WRAPPERS.has(name) && name !== "respond" && node.arguments.some(canEvidence)) {
        problem(node, `response callback is not the returned value in '${name}(…)'`)
        return
      }
      const callbacks: ts.ConciseBody[] = []
      for (const argument of node.arguments) {
        if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) {
          if (WRAPPERS.has(name)) callbacks.push(argument.body)
        } else scanExpressionCalls(argument, env, states)
      }
      for (const callback of callbacks) scanBody(callback, env, states)
      return
    }
    if (canEvidence(node)) problem(node, "response callback is not the returned value")
  }
  const assume = (states: State[], expression: ts.Expression, truth: boolean): State[] => states.map((state) => ({ assumptions: [...state.assumptions, { expression, truth }] }))

  const scanIf = (statement: ts.IfStatement, env: Env, states: State[]): State[] => {
    if (deps(statement.expression, env, routeVars, constantVars).route) validateRouteExpression(statement.expression, env)
    const actual = truth(evaluate(statement.expression, env))
    const positive: State[] = []
    const negative: State[] = []
    for (const state of states) {
      if (actual !== false) positive.push({ assumptions: [...state.assumptions, { expression: statement.expression, truth: true }] })
      if (actual !== true) negative.push({ assumptions: [...state.assumptions, { expression: statement.expression, truth: false }] })
    }
    // Each arm continues with exactly the states that fell through it, so an exit nested anywhere inside stays an exit.
    const continuations = scanStatements([statement.thenStatement], new Map(env), positive)
    continuations.push(...(statement.elseStatement ? scanStatements([statement.elseStatement], new Map(env), negative) : negative))
    return continuations
  }

  // consumer's long-poll: `finally { waiting?.close() }` in the same block as the unmodified WAITING declaration (the
  // only `waiting` binding in consumer), with authorizationWakeup imported from the real helper. Nothing else.
  const longPollCleanup = (statement: ts.TryStatement) => {
    if (!scanningConsumer || !consumer?.body || !sourceFile.statements.some((item) => item.getText(sourceFile) === WAKEUP_IMPORT)) return false
    if (statement.finallyBlock!.statements.map((item) => item.getText(sourceFile)).join("\n") !== "waiting?.close()") return false
    const site = statement.parent
    if (!ts.isBlock(site) || !site.statements.some((item) => item.getText(sourceFile) === WAITING)) return false
    let bindings = 0
    const count = (current: ts.Node) => {
      if (ts.isIdentifier(current) && current.text === "waiting" && !ts.isPropertyAccessExpression(current.parent)) bindings += ts.isVariableDeclaration(current.parent) || ts.isParameter(current.parent) || ts.isBindingElement(current.parent) || (ts.isBinaryExpression(current.parent) && current.parent.left === current && current.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && current.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ? 1 : 0
      ts.forEachChild(current, count)
    }
    count(consumer.body)
    return bindings === 1
  }

  const declaredNames = (name: ts.BindingName): string[] => ts.isIdentifier(name) ? [name.text]
    : name.elements.flatMap((element) => ts.isOmittedExpression(element) ? [] : declaredNames(element.name))

  const directPathIndex = (expression: ts.Expression): number | undefined => {
    let current: ts.Expression = expression
    while (ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current) || ts.isAsExpression(current)) current = current.expression
    if (ts.isElementAccessExpression(current) && ts.isIdentifier(current.expression) && ["p", "parts"].includes(current.expression.text) && ts.isNumericLiteral(current.argumentExpression)) return Number(current.argumentExpression.text)
    return undefined
  }

  const bindPattern = (name: ts.BindingName, value: Value, env: Env): string[] => {
    if (ts.isIdentifier(name)) {
      env.set(name.text, value)
      return [name.text]
    }
    const names: string[] = []
    name.elements.forEach((element, index) => {
      if (!ts.isBindingElement(element) || ts.isOmittedExpression(element)) return
      let child = UNKNOWN
      if (ts.isArrayBindingPattern(name) && value.kind === "array") child = value.values[index] ?? UNKNOWN
      else if (ts.isObjectBindingPattern(name) && value.kind === "object" && ts.isIdentifier(element.name)) child = value.properties.get(element.name.text) ?? UNKNOWN
      names.push(...bindPattern(element.name, child, env))
    })
    return names
  }

  const statementHasRouteSelection = (statement: ts.Statement, env: Env) => {
    let selected = false
    const visit = (node: ts.Node) => {
      if (selected || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return
      if (ts.isExpressionStatement(node) || ts.isIfStatement(node) || ts.isSwitchStatement(node) || ts.isForStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isReturnStatement(node)) {
        const expression = ts.isExpressionStatement(node) ? node.expression : ts.isIfStatement(node) || ts.isSwitchStatement(node) ? node.expression : ts.isForStatement(node) ? node.condition : ts.isWhileStatement(node) || ts.isDoStatement(node) ? node.expression : node.expression
        if (expression && deps(expression, env, routeVars, constantVars).route) selected = true
      }
      ts.forEachChild(node, visit)
    }
    visit(statement)
    return selected
  }

  // Returns the states that fall through the statements (an empty list once every path has returned or thrown).
  function scanStatements(statements: ts.NodeArray<ts.Statement> | readonly ts.Statement[], env: Env, initialStates: State[]): State[] {
    let states = initialStates
    for (const statement of statements) {
      if (!states.length) break
      if (ts.isBlock(statement)) {
        states = scanStatements(statement.statements, new Map(env), states)
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (!declaration.initializer) continue
          if (ts.isIdentifier(declaration.name) && declaration.name.text === pathVariable) continue
          // Re-declaring a route-bound name in an inner scope is refused, not modelled; a later unrelated declaration of a
          // name drops the route metadata the earlier binding left behind.
          const shadowed = declaredNames(declaration.name).find((name) => routeName(env, name))
          if (shadowed) {
            problem(declaration, `redeclares route-bound name '${shadowed}'`)
            states = []
            break
          }
          for (const name of declaredNames(declaration.name)) { routeIndices.delete(name); routeVars.delete(name) }
          const dependency = deps(declaration.initializer, env, routeVars, constantVars)
          const names = bindPattern(declaration.name, evaluate(declaration.initializer, env), env)
          if (ts.isIdentifier(declaration.name)) {
            const index = directPathIndex(declaration.initializer)
            if (index !== undefined) routeIndices.set(declaration.name.text, index)
          } else if (ts.isArrayBindingPattern(declaration.name) && ts.isIdentifier(declaration.initializer) && ["p", "parts"].includes(declaration.initializer.text)) {
            declaration.name.elements.forEach((element, index) => {
              if (!ts.isOmittedExpression(element) && ts.isIdentifier(element.name)) routeIndices.set(element.name.text, index)
            })
          }
          if (dependency.route && !dependency.runtime) for (const name of names) routeVars.add(name)
          for (const name of names) if (routeVars.has(name) || routeIndices.has(name)) env.set(`#route:${name}`, UNKNOWN)
        }
      } else if (ts.isIfStatement(statement)) {
        states = scanIf(statement, env, states)
      } else if (ts.isReturnStatement(statement)) {
        if (statement.expression) {
          scanExpressionCalls(statement.expression, env, states)
          const response = directSuccess(statement.expression)
          if (response) record(states, env, response)
        }
        states = []
      } else if (ts.isExpressionStatement(statement) && (ts.isConditionalExpression(unwrap(statement.expression)) || (ts.isBinaryExpression(unwrap(statement.expression)) && LOGICAL.includes((unwrap(statement.expression) as ts.BinaryExpression).operatorToken.kind))) && deps(statement.expression, env, routeVars, constantVars).route) {
        // `r.method === "DELETE" && err(…)` as a statement: refused rather than modelled, except where the left operand is
        // already decided for this method/path and the right side therefore never runs (siblings stay clean).
        const expression = unwrap(statement.expression)
        const skipped = ts.isBinaryExpression(expression) && expression.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken
          && truth(evaluate(expression.left, env)) === (expression.operatorToken.kind === ts.SyntaxKind.BarBarToken)
        if (!skipped) {
          problem(statement, "unsupported expression statement: a route-dependent short-circuit or ternary")
          states = []
        }
      } else if (ts.isThrowStatement(statement) || (ts.isExpressionStatement(statement) && exits(statement.expression))) {
        states = []
      } else if (ts.isSwitchStatement(statement)) {
        if (deps(statement.expression, env, routeVars, constantVars).route) problem(statement, "unsupported route-selecting switch statement")
      } else if (ts.isTryStatement(statement)) {
        // A `finally` runs after the try's return and can replace it (`finally { err(…) }` turns a success into a refusal).
        // Only consumer's long-poll cleanup (longPollCleanup) is accepted. A catch only runs after a throw, which is never success
        // evidence, so paths that resume after a catch are dropped rather than followed.
        if (statement.finallyBlock && !longPollCleanup(statement)) {
          problem(statement, "unsupported try statement: its finally block can override the route's result")
          states = []
        } else states = scanStatements(statement.tryBlock.statements, new Map(env), states)
      } else if ((ts.isForStatement(statement) || ts.isForInStatement(statement) || ts.isForOfStatement(statement) || ts.isWhileStatement(statement) || ts.isDoStatement(statement)) && statementHasRouteSelection(statement, env)) {
        problem(statement, "unsupported route-selecting loop")
      }
    }
    return states
  }

  if (fn.body && ts.isBlock(fn.body)) scanStatements(fn.body.statements, base, [{ assumptions: [] }])
  return { matches, problems: problems.map((item) => item.text) }
}

export function checkEngineRoute(engineSource: string, method: string, path: string): EngineRouteResult {
  const sourceFile = ts.createSourceFile("engine.ts", engineSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const engine = sourceFile.statements.find((statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement) && statement.name?.text === "engine")
  const consumer = sourceFile.statements.find((statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement) && statement.name?.text === "consumer")
  if (!engine) throw new Error("engine not found in server/engine.ts")
  const parts = path.replace(/^\/v1\/engine\/?/, "").split("/").filter(Boolean).map((segment) => ({ kind: "string" as const, value: segment.startsWith(":") ? "a1" : segment }))
  const result = scanFunction(engine, sourceFile, parts, method, consumer)
  return { matched: result.matches.length > 0, matches: result.matches, problems: result.problems }
}
