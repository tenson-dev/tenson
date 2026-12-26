import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

import { forbiddenAuthReference, repoRoot, workspaceManifestPaths } from "./workspaces";

function listWorkspaceSources(): string[] {
  return workspaceManifestPaths.flatMap((manifest) => {
    const workspace = dirname(resolve(repoRoot, manifest));
    return globSync("**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts,mdx}", {
      cwd: workspace,
      exclude: ["**/{node_modules,dist,coverage,.output,.source,.tanstack,.turbo}"],
    }).map((file) => resolve(workspace, file));
  });
}

describe("ADR-0011 authentication boundaries", () => {
  it("keeps retired authentication packages out of all application and package workspaces", () => {
    const manifests = workspaceManifestPaths.map((manifest) => resolve(repoRoot, manifest));
    for (const file of [...manifests, ...listWorkspaceSources()]) {
      expect(
        readFileSync(file, "utf8"),
        `Retired authentication dependency in ${relative(repoRoot, file)}`,
      ).not.toMatch(forbiddenAuthReference);
    }
  });

  it("keeps credential primitives and token hashes inside the API Sessions module", () => {
    const authenticationTables =
      /\b(?:sysSessions|sysPasswordResetTokens|sysMfaTotp|sysMfaWebauthnCredentials|sysMfaRecoveryCodes|sysMfaChallenges|sys_sessions|sys_password_reset_tokens|sys_mfa_totp|sys_mfa_webauthn_credentials|sys_mfa_recovery_codes|sys_mfa_challenges)\b/u;
    const tokenHashColumns =
      /\b(?:tokenHash|token_hash|secretEncrypted|secret_encrypted|codeHash|code_hash)\b/u;
    const credentialPrimitiveImport =
      /["'][^"'\n]*\bsessions\/(?:cookie|password|token|mfa\/crypto)(?:\.[cm]?[jt]s)?["']/u;
    const unprojectedCredentialRead =
      /\bselect\s+\*\s+from\s+(?:(?:"public"|public)\.)?"?(?:sys_sessions|sys_password_reset_tokens|sys_mfa_totp|sys_mfa_webauthn_credentials|sys_mfa_recovery_codes|sys_mfa_challenges)\b|\.select\(\s*\)\s*\.from\(\s*(?:schema\.)?(?:sysSessions|sysPasswordResetTokens|sysMfaTotp|sysMfaWebauthnCredentials|sysMfaRecoveryCodes|sysMfaChallenges)\b/iu;

    for (const file of listWorkspaceSources()) {
      const location = relative(repoRoot, file).split(sep).join("/");
      // Test fixtures can inspect persisted hashes. The database package declares their columns.
      if (
        /\.(?:test|spec)\.[^.]+$/u.test(location) ||
        location.startsWith("apps/api/tests/support/") ||
        location.startsWith("apps/api/src/modules/sessions/") ||
        location === "packages/db/src/schema/auth.ts"
      ) {
        continue;
      }

      const source = readFileSync(file, "utf8");
      expect(source, `Credential primitive outside the Sessions module in ${location}`).not.toMatch(
        credentialPrimitiveImport,
      );
      if (authenticationTables.test(source)) {
        expect(source, `Credential hash outside the Sessions module in ${location}`).not.toMatch(
          tokenHashColumns,
        );
        expect(source, `Unprojected authentication table read in ${location}`).not.toMatch(
          unprojectedCredentialRead,
        );
      }
    }
  });

  it("keeps authentication in the API workspace", () => {
    expect(existsSync(resolve(repoRoot, "packages/auth"))).toBe(false);
  });
});
