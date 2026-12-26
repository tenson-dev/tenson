## Summary

- What user-facing behavior or engineering invariant does this PR change?
- Link related issue(s) or spec/ticket paths if applicable.

## Checklist

- [ ] PR title follows Conventional Commits (`<type>(<scope>): <description>`, e.g. `feat(api): ...` or `fix(admin)!: ...`)
- [ ] Followed `AGENTS.md`, `GLOSSARY.md` domain terms, and relevant ADRs in `docs/adr/`
- [ ] Synced `zh-CN`, `en-US`, and `ja-JP` translations (if user-facing copy changed)
- [ ] Kept database schema changes to at most one new migration script without modifying existing migrations, and ran `pnpm db:check` (if `packages/db` changed)
- [ ] Ran `pnpm openapi:check` (if API routes or Zod schemas changed)
- [ ] Added or updated tests covering external behavior (not internal mocks)
- [ ] Ran `pnpm check` and affected test suites locally

## Verification

List the exact commands run and their outcomes:

```bash
pnpm check
pnpm test:unit
```
