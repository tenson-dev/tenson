import { dockerExecutor } from "./docker.ts";
import { createGateway } from "./gateway.ts";

const server = createGateway(process.env.SANDBOX_GATEWAY_TOKEN, dockerExecutor()).listen(
  8090,
  "0.0.0.0",
);

// Closing active responses aborts their jobs. Keep the event loop alive for
// docker rm and workspace cleanup before the gateway container stops.
function shutdown() {
  server.close();
  server.closeAllConnections();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
