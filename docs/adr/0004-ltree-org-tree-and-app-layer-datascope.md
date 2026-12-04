# PostgreSQL ltree organization tree and application-layer DataScope filter

We model **Departments** with PostgreSQL's native `ltree` column and GiST index (replacing comma-delimited ancestor strings and recursive CTEs) and enforce five-level **Data Scope** via a type-safe Drizzle SQL filter (`buildDataScopeFilter`) applied uniformly to both reads and mutations, rather than PostgreSQL Row-Level Security (RLS) in the single-tenant edition. Application-layer composition handles multi-role OR unions and Fail-Closed (`1 = 0`) semantics cleanly in testable TypeScript without requiring explicit transaction-scoped `SET LOCAL` session variables on every pooled query.

## Considered Options

- **Closure table or adjacency list with recursive CTEs**: Portable across SQL dialects, but heavier to query and maintain than single-statement `ltree` subtree (`<@`) and `subpath` moves in PostgreSQL.
- **PostgreSQL RLS for department/self Data Scope**: Impossible to bypass even with raw SQL, but complex multi-role OR + subtree policies are harder to debug/test and impose `SET LOCAL` transaction requirements under connection pooling.

## Consequences

- Every data-scoped business table must carry standard `dept_id BIGINT NOT NULL` and `created_by TEXT NOT NULL` columns.
- Because application-layer filtering relies on discipline, all scoped queries and mutations must flow through a centralized `buildDataScopeFilter` / Repository entry point, verified by real PostgreSQL + Redis Testcontainers integration tests on every change.
- Non-super-admin mutations must also enforce anti-privilege-escalation checks (cannot grant permissions beyond one's own set or modify/disable/impersonate **Super Admins**).
