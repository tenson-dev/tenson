import * as oidc from "openid-client";
import { z } from "zod";

export const providerIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

const provisioningSchema = z.strictObject({
  deptId: z.number().int().positive(),
  roleId: z.number().int().positive(),
});

const oidcProviderSchema = z.strictObject({
  id: providerIdSchema,
  name: z.string().trim().min(1).max(80),
  issuer: z.url({ protocol: /^https$/ }).refine((value) => {
    const { username, password, search, hash } = new URL(value);
    return !username && !password && !search && !hash;
  }),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  autoProvision: provisioningSchema.optional(),
});

export const oidcProvidersSchema = z
  .array(oidcProviderSchema)
  .refine(
    (providers) => new Set(providers.map(({ id }) => id)).size === providers.length,
    "Each Identity Provider must have a unique id",
  );

type OidcProviderConfig = z.infer<typeof oidcProviderSchema>;

export interface SsoFlow {
  redirectUri: string;
  state: string;
  nonce: string;
  codeVerifier: string;
  reauthenticate: boolean;
}

export interface SsoIdentity {
  subject: string;
  verifiedEmail?: string;
  name?: string;
}

/** An adapter exchanges a code and verifies its identity, issuer and freshness at its own protocol boundary. */
export interface IdentityProvider {
  id: string;
  name: string;
  issuer: string;
  autoProvision?: z.infer<typeof provisioningSchema>;
  authorize(flow: SsoFlow): Promise<URL>;
  exchange(callback: URL, flow: SsoFlow): Promise<SsoIdentity>;
}

export function createOidcProvider(
  { id, name, issuer, clientId, clientSecret, autoProvision }: OidcProviderConfig,
  discoveryOptions: oidc.DiscoveryRequestOptions = {},
): IdentityProvider {
  const issuerUrl = new URL(issuer);
  let configuration: oidc.Configuration | undefined;
  async function getConfiguration() {
    configuration ??= await oidc.discovery(
      issuerUrl,
      clientId,
      undefined,
      oidc.ClientSecretBasic(clientSecret),
      {
        ...discoveryOptions,
        timeout: 10,
        execute: [...(discoveryOptions.execute ?? []), oidc.enableNonRepudiationChecks],
      },
    );
    return configuration;
  }
  return {
    id,
    name,
    issuer: issuerUrl.href,
    autoProvision,
    async authorize(flow) {
      const config = await getConfiguration();
      return oidc.buildAuthorizationUrl(config, {
        redirect_uri: flow.redirectUri,
        scope: "openid email profile",
        response_type: "code",
        code_challenge_method: "S256",
        code_challenge: await oidc.calculatePKCECodeChallenge(flow.codeVerifier),
        state: flow.state,
        nonce: flow.nonce,
        ...(flow.reauthenticate ? { max_age: "0" } : {}),
      });
    },
    async exchange(callback, flow) {
      const tokens = await oidc.authorizationCodeGrant(await getConfiguration(), callback, {
        pkceCodeVerifier: flow.codeVerifier,
        expectedState: flow.state,
        expectedNonce: flow.nonce,
        ...(flow.reauthenticate ? { maxAge: 0 } : {}),
      });
      const claims = tokens.claims()!;
      return {
        subject: claims.sub,
        verifiedEmail:
          claims.email_verified === true && typeof claims.email === "string"
            ? claims.email
            : undefined,
        name: typeof claims.name === "string" ? claims.name : undefined,
      };
    },
  };
}
