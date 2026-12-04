# Static OpenAPI code generation over Hono RPC or tRPC

We define API routes with `@hono/zod-openapi` (unified on Zod v4 across the workspace), export a static `openapi.json` artifact, and generate a flat TypeScript client (`openapi-typescript` + `openapi-fetch` + `openapi-react-query`) for `apps/admin`, instead of sharing live inferred backend types via Hono RPC or tRPC. In a RuoYi-scale back-office with 150–300+ endpoints, chained route generics degrade TypeScript IDE and compiler performance, whereas static `.d.ts` generation keeps frontend typechecking fast, enforces explicit response DTOs (preventing accidental leaks of sensitive DB columns), and yields first-class OpenAPI 3.1 / Scalar docs plus multi-platform SDK compatibility.

## Considered Options

- **Hono RPC (`hc`)**: Minimal boilerplate, but chained generics degrade compiler performance at scale, produce no OpenAPI docs, and silently drop type inference if chaining discipline is broken.
- **tRPC v11 (`@trpc/tanstack-react-query`)**: Great TanStack Query DX in TS-only monorepos, but non-REST RPC paths and weak OpenAPI support restrict external API consumers and non-TS clients.
- **oRPC**: Promising hybrid of RPC and OpenAPI, but rejected to avoid betting core contract infrastructure on a younger ecosystem.

## Consequences

- Every business endpoint must explicitly declare both input and response Zod schemas; file uploads/downloads and Better Auth routes remain on native Hono routes where appropriate.
- CI must enforce a zero-drift check (`openapi:export` -> client `generate` -> clean `git diff`) so backend contract changes never drift from the generated frontend SDK.
