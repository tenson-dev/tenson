import type { Server } from "node:http";

export interface AdminProdServerOptions {
  readonly fetchHandler: (request: Request) => Promise<Response> | Response;
  readonly clientDistDir: string;
  readonly host?: string;
  readonly port?: number;
  readonly drainDelayMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly trustProxy?: boolean;
  readonly appUrl?: string;
  readonly signalTarget?: {
    on: (event: string, listener: () => void) => unknown;
    off: (event: string, listener: () => void) => unknown;
  };
  readonly exit?: (code: number) => void;
  readonly installSignals?: boolean;
  readonly quiet?: boolean;
}

export interface AdminProdServerHandle {
  readonly server: Server;
  readonly listen: () => Promise<{ host: string; port: number }>;
  readonly shutdown: (signal?: string) => Promise<number>;
  readonly uninstallSignals: () => void;
  readonly isDraining: () => boolean;
}

export declare function createAdminProdServer(
  options: AdminProdServerOptions,
): AdminProdServerHandle;
