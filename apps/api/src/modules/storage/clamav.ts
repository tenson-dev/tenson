import NodeClam from "clamscan";

import type { WorkerEnv } from "../../env";
import type { FileScanner } from "./scanner";

export function createClamAvScanner({
  CLAMAV_HOST: host,
  CLAMAV_PORT: port,
}: Pick<WorkerEnv, "CLAMAV_HOST" | "CLAMAV_PORT">): FileScanner | undefined {
  if (!host) return undefined;

  return {
    async scan(content, signal) {
      const client = await new NodeClam().init({
        clamscan: { active: false },
        clamdscan: { host, port, timeout: 30_000, localFallback: false, bypassTest: true },
      });
      signal.throwIfAborted();
      const { isInfected } = await client.scanStream(content);
      // clamd can return an indeterminate response, represented by null in node-clam.
      if (isInfected === false) return "clean";
      if (isInfected === true) return "infected";
      throw new Error("ClamAV returned no verdict");
    },
  };
}
