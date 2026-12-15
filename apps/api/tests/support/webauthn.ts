import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";

function cborUint(major: number, value: number): Buffer {
  const prefix = major << 5;
  if (value < 24) return Buffer.from([prefix | value]);
  if (value < 256) return Buffer.from([prefix | 24, value]);
  if (value < 65536) {
    const buf = Buffer.alloc(3);
    buf[0] = prefix | 25;
    buf.writeUInt16BE(value, 1);
    return buf;
  }
  const buf = Buffer.alloc(5);
  buf[0] = prefix | 26;
  buf.writeUInt32BE(value, 1);
  return buf;
}

function cborInt(value: number): Buffer {
  return value >= 0 ? cborUint(0, value) : cborUint(1, -1 - value);
}

function cborBytes(data: Buffer): Buffer {
  return Buffer.concat([cborUint(2, data.length), data]);
}

function cborText(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([cborUint(3, bytes.length), bytes]);
}

function cborMap(entries: Array<[Buffer, Buffer]>): Buffer {
  return Buffer.concat([cborUint(5, entries.length), ...entries.flat()]);
}

function encodeEs256CosePublicKey(x: Buffer, y: Buffer): Buffer {
  return cborMap([
    [cborInt(1), cborInt(2)], // kty: EC2
    [cborInt(3), cborInt(-7)], // alg: ES256
    [cborInt(-1), cborInt(1)], // crv: P-256
    [cborInt(-2), cborBytes(x)], // x
    [cborInt(-3), cborBytes(y)], // y
  ]);
}

export function createSoftwarePasskey(rpId: string, origin: string) {
  const credentialIdBytes = randomBytes(32);
  const credentialId = credentialIdBytes.toString("base64url");
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const x = Buffer.from(jwk.x!, "base64url");
  const y = Buffer.from(jwk.y!, "base64url");
  const coseKey = encodeEs256CosePublicKey(x, y);
  const rpIdHash = createHash("sha256").update(rpId).digest();

  return {
    credentialId,

    createRegistrationResponse(
      challenge: string,
      overrides?: { origin?: string; counter?: number },
    ) {
      const clientDataJSON = Buffer.from(
        JSON.stringify({
          type: "webauthn.create",
          challenge,
          origin: overrides?.origin ?? origin,
          crossOrigin: false,
        }),
      );
      const flags = Buffer.from([0x45]); // UP (0x01) | UV (0x04) | AT (0x40)
      const signCount = Buffer.alloc(4);
      signCount.writeUInt32BE(overrides?.counter ?? 0, 0);
      const aaguid = Buffer.alloc(16);
      const credIdLen = Buffer.alloc(2);
      credIdLen.writeUInt16BE(credentialIdBytes.length, 0);
      const authData = Buffer.concat([
        rpIdHash,
        flags,
        signCount,
        aaguid,
        credIdLen,
        credentialIdBytes,
        coseKey,
      ]);
      const attestationObject = cborMap([
        [cborText("fmt"), cborText("none")],
        [cborText("attStmt"), cborMap([])],
        [cborText("authData"), cborBytes(authData)],
      ]);

      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response: {
          clientDataJSON: clientDataJSON.toString("base64url"),
          attestationObject: attestationObject.toString("base64url"),
          transports: ["internal"],
        },
        clientExtensionResults: {},
      };
    },

    createAuthenticationResponse(
      challenge: string,
      counter: number,
      overrides?: { origin?: string },
    ) {
      const clientDataJSON = Buffer.from(
        JSON.stringify({
          type: "webauthn.get",
          challenge,
          origin: overrides?.origin ?? origin,
          crossOrigin: false,
        }),
      );
      const flags = Buffer.from([0x05]); // UP (0x01) | UV (0x04)
      const signCount = Buffer.alloc(4);
      signCount.writeUInt32BE(counter, 0);
      const authenticatorData = Buffer.concat([rpIdHash, flags, signCount]);
      const clientDataHash = createHash("sha256").update(clientDataJSON).digest();
      const signer = createSign("sha256");
      signer.update(Buffer.concat([authenticatorData, clientDataHash]));
      const signature = signer.sign(privateKey);

      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response: {
          clientDataJSON: clientDataJSON.toString("base64url"),
          authenticatorData: authenticatorData.toString("base64url"),
          signature: signature.toString("base64url"),
        },
        clientExtensionResults: {},
      };
    },
  };
}
