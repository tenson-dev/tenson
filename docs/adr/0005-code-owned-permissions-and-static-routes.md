# Code-owned permission catalog and static routes over database-driven dynamic menus

We declare all **Permission** codes in `@workspace/shared` and keep TanStack Router routes and sidebar menu trees statically defined in `apps/admin`, syncing `sys_permissions` from code via an idempotent seed solely so administrators can bind permissions to **Roles** in the UI. Unlike RuoYi-Vue's runtime dynamic route mounting from database component paths, TanStack Router depends on static file-based route trees for compile-time type safety, autocomplete, and bundle tree-shaking.

## Considered Options

- **Database-driven dynamic routes and component paths (RuoYi-Vue style)**: Allows editing menu structure online, but breaks compile-time route typing, disables tree-shaking, and introduces runtime component-resolution drift.
- **Static routes with DB metadata overrides (editable display names/icons/order)**: Preserves route safety, but adds an extra Menu CRUD module and synchronization surface that is unnecessary initially.

## Consequences

- There is no runtime "Menu Management" CRUD screen; adding a new protected page or button means updating the shared permission contract, running the idempotent permission seed, and wiring the static route/menu entry.
- Frontend route guards (`beforeLoad`) and `<Can>` components are purely UX filters; `apps/api` remains the sole security boundary.
