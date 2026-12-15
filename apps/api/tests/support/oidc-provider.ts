import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";

export async function startOidcProvider() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const codes = new Map<string, URLSearchParams>();
  let issuer = "";
  let tokenExchanges = 0;
  let subject = "sso-test-user";
  let email = "sso-test@example.com";
  let invalidateNonce = false;
  let invalidatePkce = false;
  const server = createServer((request, response) => {
    const url = new URL(request.url!, issuer);
    function json(payload: unknown, status = 200) {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(payload));
    }
    if (url.pathname === "/.well-known/openid-configuration") {
      json({
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/keys",
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      });
    } else if (url.pathname === "/keys") {
      json({
        keys: [
          { ...publicKey.export({ format: "jwk" }), kid: "test-key", use: "sig", alg: "RS256" },
        ],
      });
    } else if (url.pathname === "/authorize") {
      const code = randomUUID();
      codes.set(code, url.searchParams);
      const callback = new URL(url.searchParams.get("redirect_uri")!);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", url.searchParams.get("state")!);
      response.writeHead(302, { Location: callback.href }).end();
    } else if (url.pathname === "/token") {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = new URLSearchParams(Buffer.concat(chunks).toString());
        const code = body.get("code")!;
        const original = codes.get(code);
        codes.delete(code);
        tokenExchanges += 1;
        const verifier = body.get("code_verifier") ?? "";
        if (
          !original ||
          invalidatePkce ||
          request.headers.authorization !==
            "Basic " + Buffer.from("admin:oidc%2Dtest%2Dsecret").toString("base64") ||
          original.get("redirect_uri") !== body.get("redirect_uri") ||
          original.get("code_challenge_method") !== "S256" ||
          original.get("code_challenge") !==
            createHash("sha256").update(verifier).digest("base64url")
        ) {
          return json({ error: "invalid_grant" }, 400);
        }
        const issuedAt = Math.floor(Date.now() / 1000);
        const header = { alg: "RS256", kid: "test-key" };
        const claims = {
          iss: issuer,
          aud: "admin",
          sub: subject,
          nonce: invalidateNonce ? "incorrect-nonce" : original.get("nonce"),
          auth_time: issuedAt,
          iat: issuedAt,
          exp: issuedAt + 300,
          email,
          email_verified: true,
          name: "OIDC Test User",
        };
        const payload = [header, claims]
          .map((entry) => Buffer.from(JSON.stringify(entry)).toString("base64url"))
          .join(".");
        const signature = sign("sha256", Buffer.from(payload), privateKey).toString("base64url");
        json({
          token_type: "Bearer",
          access_token: "oidc-test-access",
          id_token: payload + "." + signature,
        });
      })();
    } else {
      json({ error: "not_found" }, 404);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("OIDC test provider has no TCP address");
  issuer = `http://127.0.0.1:${address.port}`;
  return {
    issuer,
    setIdentity(nextSubject: string, nextEmail: string) {
      subject = nextSubject;
      email = nextEmail;
    },
    setBadNonce(value: boolean) {
      invalidateNonce = value;
    },
    setBadPkce(value: boolean) {
      invalidatePkce = value;
    },
    get tokenExchanges() {
      return tokenExchanges;
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
