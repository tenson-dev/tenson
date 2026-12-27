import type { Database, FieldCryptoKeyRing } from "@tenson/db";

import type { SettingsReader } from "../../settings/reader";
import type { LoginLockout } from "../login-lockout";
import type { createMfaChallengeCookie, createSessionCookie, RevocableSession } from "../store";

export interface MfaServiceOptions {
  db: Database;
  authSecret: string;
  appUrl: string;
  trustedOrigins?: readonly string[];
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  settings: SettingsReader;
  loginLockout: LoginLockout;
  sessionCookie: ReturnType<typeof createSessionCookie>;
  mfaCookie: ReturnType<typeof createMfaChallengeCookie>;
  publishMfaReset: (sessions: readonly RevocableSession[]) => Promise<void>;
}
