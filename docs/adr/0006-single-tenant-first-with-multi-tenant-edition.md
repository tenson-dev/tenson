# Single-tenant edition first with isolated multi-tenant SaaS evolution

We deliver the platform in two distinct editions—implementing all core modules (Specs 01–09) strictly as a single-tenant enterprise back-office first, and introducing the multi-tenant SaaS edition as a dedicated final evolution stage (Spec 10) adding native **Tenant** scoping (`sys_tenants`, `tenant_id` foreign keys across domain tables and `sys_sessions`) and PostgreSQL RLS as the tenant isolation floor. Keeping single-tenant free of runtime `if (isMultiTenant)` branches avoids schema bloat, dual cache-key logic, and transaction-scoped RLS overhead before multi-tenancy is needed.

## Considered Options

- **Multi-tenant from day one**: Eliminates later migration, but complicates every table, unique constraint, seed script, cache key, and UI flow for single-tenant deployments.
- **Runtime feature-flagged dual-mode codebase**: Lets one deployment toggle modes, but leaks conditional tenant checks into every query and test suite.

## Consequences

- All single-tenant business queries and mutations must still pass through centralized Repository / `buildDataScopeFilter` boundaries so adding tenant scoping and RLS in the multi-tenant edition remains localized and predictable.
- `GLOSSARY.md` reserves **Tenant** for the multi-tenant edition so naming stays consistent across both editions.
