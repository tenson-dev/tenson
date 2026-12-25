# Tenson Release Checklist & Verification Commands

Reference for Stage 2, Stage 3, and Stage 5 of `tenson-release`.

## 1. Files That Carry the Release Version (`X.Y.Z`)

Verify every group is aligned before tagging `vX.Y.Z`:

- **12 Workspace Manifests** (must all share the exact `"version"` string, enforced by `tests/architecture/oss-readiness.test.ts`):
  - `package.json`
  - `apps/admin/package.json`, `apps/api/package.json`, `apps/web/package.json`
  - `packages/agent/package.json`, `packages/api-client/package.json`, `packages/db/package.json`, `packages/metering/package.json`, `packages/shared/package.json`, `packages/ui/package.json`
  - `tooling/plop/package.json`, `tooling/tsconfig/package.json`
- **Changelog**:
  - `CHANGELOG.md` — non-empty `## [X.Y.Z] - YYYY-MM-DD` section directly under `## [Unreleased]`.
- **Container & Helm Defaults**:
  - `docker-compose.prod.yml` (`API_IMAGE`, `ADMIN_IMAGE` default tags)
  - `.env.production.example` (commented `API_IMAGE`, `ADMIN_IMAGE` examples)
  - `ops/helm/tenson/Chart.yaml` (`appVersion: "X.Y.Z"`, bump chart `version` as appropriate)
  - `ops/helm/tenson/values.yaml` (`api.image`, `admin.image`, `worker.image`)
- **Trilingual Docs & READMEs**:
  - `README.md`, `README.en.md`, `README.ja.md`
  - `apps/web/content/docs/deployment.mdx`, `deployment.en-US.mdx`, `deployment.ja-JP.mdx`

Quick check for stale tags after bumping (replace `OLD_VER` with the previous version):

```bash
git grep -n 'OLD_VER' -- ':!pnpm-lock.yaml' ':!.scratch/**' ':!docs/adr/**' ':!CHANGELOG.md'
```

## 2. Production Compose Topology Validation

```bash
AUTH_SECRET=ci_prod_config_secret_at_least_32_characters_0001 \
FIELD_ENCRYPTION_KEY=1111111111111111111111111111111111111111111111111111111111111111 \
BLIND_INDEX_KEY=2222222222222222222222222222222222222222222222222222222222222222 \
S3_ACCESS_KEY=ci_access_key \
S3_SECRET_KEY=ci_secret_key \
S3_ENDPOINT=http://rustfs:9000 \
S3_PUBLIC_ENDPOINT=https://files.example.com \
APP_URL=https://admin.example.com \
APP_DOMAIN=admin.example.com \
POSTGRES_PASSWORD=fixture_postgres_password \
REDIS_PASSWORD=fixture_redis_password \
docker compose --env-file .env.production.example -f docker-compose.prod.yml \
  --profile rustfs --profile migrate --profile ai-obs config --quiet
```

## 3. Full-History Gitleaks Scan (Matches `security.yml`)

Run before pushing `main` so synthetic test fixtures never break `security.yml` after push:

```bash
if [ -S "${HOME}/.orbstack/run/docker.sock" ]; then
  export DOCKER_HOST="unix://${HOME}/.orbstack/run/docker.sock"
fi
docker run --rm -v "$(pwd):/repo:ro" \
  zricethezav/gitleaks:v8.24.3@sha256:e1b35e12a8c6fa8901f060459cfb6b2fc4c484d3afbe3b029733a3bbfab07055 \
  detect --source=/repo --log-opts=--all --redact --exit-code=2
```

## 4. Post-Release Verification Commands

### Anonymous GHCR Dual-Arch Pullability

```bash
VER="X.Y.Z"
for img in tenson-api tenson-admin; do
  TOKEN=$(curl -sf "https://ghcr.io/token?service=ghcr.io&scope=repository:tenson-dev/${img}:pull" \
    | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(d.token||"");')
  for tag in "$VER" latest; do
    STATUS=$(curl -s -o "/tmp/ghcr-${img}-${tag}.json" -w "%{http_code}" \
      -H "Authorization: Bearer ${TOKEN}" \
      -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json" \
      "https://ghcr.io/v2/tenson-dev/${img}/manifests/${tag}")
    ARCHS=$(node -e 'try{const d=JSON.parse(require("fs").readFileSync("/tmp/ghcr-'"${img}-${tag}"'.json","utf8")); console.log((d.manifests||[]).map(m=>m.platform?.os+"/"+m.platform?.architecture).filter(x=>!x.includes("unknown")).join(", "));}catch{console.log("err")}')
    rm -f "/tmp/ghcr-${img}-${tag}.json"
    echo "ghcr.io/tenson-dev/${img}:${tag} -> HTTP ${STATUS} | platforms: ${ARCHS}"
  done
done
```

Expected: `HTTP 200` and `linux/amd64, linux/arm64` for all four tags.

### Live Cloudflare Pages Docs (`https://tenson.dev`)

```bash
for p in "/" "/docs/" "/en-US/docs/" "/ja-JP/docs/" "/api/search"; do
  curl -sI "https://tenson.dev${p}" \
    | awk -v p="$p" 'NR==1{s=$2} tolower($1)=="content-type:"{ct=$0} END{print p, "HTTP", s, "|", ct}'
done
```

Expected: `HTTP 200` on every path, and `content-type: application/json; charset=utf-8` on `/api/search` (enforced by `apps/web/public/_headers`).
