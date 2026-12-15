# Bind encrypted fields to their records and rotate blind index keys independently

## Context

User phone numbers are encrypted at rest. List and Excel export can search their exact value within **Data Scope** and display a mask. Ciphertext that authenticated only its key version could be reused on another record. A full deterministic digest also leaves a distinct identifier for common values when a database copy is exposed.

## Decision

- Encrypt with AES-256-GCM using a fresh 12-byte IV and a 16-byte tag. The `v<N>:aad1` format authenticates an ordered tuple of the format, key version, table, column and stable record ID. A historical four-part ciphertext is read with version-only AAD during migration. The format selects the AAD before authentication. [Node.js crypto API](https://nodejs.org/docs/latest-v24.x/api/crypto.html)
- Use an independent HMAC-SHA256 **Blind Index** key. Each stored index includes the key version and truncation width. Equality finds candidates. Decrypt within **Data Scope** and verify the normalized phone before counting, paginating or exporting results. Truncation gives multiple inputs the same lookup value. The index still reveals bucket frequency and must be treated as sensitive.
- Search for a complete international phone number with `+` and the country calling code. Accept common separators and enforce the 15-digit international limit. `phone` rejects an invalid value with HTTP 400. `keyword` also matches username, name and email. [ITU-T E.164](https://www.itu.int/rec/T-REC-E.164/en)
- Add the incoming keys to the readers before promoting either write key. The old and new configurations can both read while the write keys are switched. `db:reencrypt` authenticates the current stored value and rewrites ciphertext and index in one row update. Each batch locks its rows, commits, then emits the resume cursor. Already-current rows remain untouched. [PostgreSQL row-level locks](https://www.postgresql.org/docs/17/explicit-locking.html#LOCKING-ROWS)

## Consequences

- Past versions and width are configuration during the rotation window. After a full verification scan, remove historical keys and set `FIELD_CRYPTO_ALLOW_LEGACY_FORMATS=false` to reject version-only AAD and stop considering unversioned indexes.
- The index still uses the existing text column and partial PostgreSQL index. Verify the width against the dataset and lookup latency. Narrower indexes admit more candidates and require more decryptions.
- Existing application releases which predate `aad1` require a coordinated initial cutover. Once all replicas understand the format, later key rotations use the rolling sequence in the [deployment guide](../../apps/web/content/docs/audit-and-crypto.en-US.mdx#rotate-keys-and-verify-the-rewrite).
