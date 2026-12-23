// Traces to Maple over the standard OpenTelemetry environment (effect/observability, OTLP/JSON). No new dependency.
import { FetchHttpClient, HttpMiddleware, UrlParams } from "effect/http"
import { OtlpSerialization, OtlpTracer } from "effect/observability"
import { Layer } from "effect"

/** The workload name (`noovoleum-auth-server` Deployment, ucoapp convention). Maple names a workload's stdout logs after its Deployment, so logs, audit records and traces read as one service; `deployment.environment` / namespace separate dev, staging and prod. */
export const SERVICE_NAME = process.env.OTEL_SERVICE_NAME ?? "noovoleum-auth-server"
export const SERVICE_VERSION = process.env.OTEL_SERVICE_VERSION ?? process.env.SOURCE_SHA ?? "dev"

/**
 * Traces only: Maple reads latency and errors from spans, the app has no Effect metrics to export, and its own logs go to stdout.
 * Needs `OTEL_TRACES_EXPORTER=otlp` beside `OTEL_EXPORTER_OTLP_ENDPOINT` (the cluster collector's :4318). With either unset the native
 * tracer stays and no span is created; a malformed endpoint fails the boot rather than running unobserved.
 */
export const Telemetry = OtlpTracer.layerFromConfig({
  resource: { serviceName: SERVICE_NAME, serviceVersion: SERVICE_VERSION },
}).pipe(Layer.provide(OtlpSerialization.layerJson), Layer.provide(FetchHttpClient.layer))

// Maple lists operations by span name; Effect's default is the bare method. The route pattern exists only after routing (the router
// records it as http.route), so "<METHOD> <path>" with id-like segments folded to :id keeps the operation list small. Hyphenated
// lowercase words are static route segments (openid-configuration, oauth-authorization-server), never ids, and stay visible.
const idLike = /^(\d+|[0-9a-f]{24,}|[A-Za-z0-9_-]{20,})$/
const routeWord = /^[a-z]+(-[a-z]+)*$/
export const SpanNames = Layer.succeed(HttpMiddleware.SpanNameGenerator, (request) =>
  `${request.method} ${new URL(request.url, "http://span").pathname.split("/").map((s) => (idLike.test(s) && !routeWord.test(s) ? ":id" : s)).join("/")}`)

// Every server span carries url.full and url.query, and Effect's default redaction covers only AWS/Google signing names. This IdP puts
// credentials in the query (authorization codes and states on the OAuth and link callbacks, Better Auth's verification and reset tokens),
// so every query value is redacted on spans, errors and Effect logs; the route (url.path, http.route) is what Maple needs. `/^/` matches
// every decoded name, including empty and whitespace-only ones; `/./` would not.
// ponytail: redacts harmless values too (client_id, audience); name the few worth keeping if a route ever needs them.
export const RedactedQuery = Layer.succeed(UrlParams.CurrentRedactedNames, [/^/])
