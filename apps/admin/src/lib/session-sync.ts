import type { createApiClient } from "@workspace/api-client";

const SESSION_CHANNEL = "admin.session";
let sessionRevision = 0;
let browserSession: { expire: () => void; publish: () => void } | undefined;

export function connectBrowserSession(onExpired: () => void, onChanged: () => void) {
  const receive = () => {
    sessionRevision += 1;
    onChanged();
  };
  const channel =
    typeof BroadcastChannel === "function" ? new BroadcastChannel(SESSION_CHANNEL) : null;
  const receiveStorage = (event: StorageEvent) => {
    if (event.key === SESSION_CHANNEL && event.newValue !== null) receive();
  };

  if (channel) channel.addEventListener("message", receive);
  else window.addEventListener("storage", receiveStorage);

  browserSession = {
    expire: onExpired,
    publish: () => {
      if (channel) channel.postMessage("changed");
      else {
        try {
          // The value only wakes sibling tabs. Each tab reads the authoritative Session from the API.
          window.localStorage.setItem(SESSION_CHANNEL, String(Date.now()));
          window.localStorage.removeItem(SESSION_CHANNEL);
        } catch (error) {
          if (!(
            error instanceof DOMException &&
            (error.name === "SecurityError" || error.name === "QuotaExceededError")
          ))
            throw error;
        }
      }
    },
  };

  return () => {
    browserSession = undefined;
    if (channel) channel.close();
    else window.removeEventListener("storage", receiveStorage);
  };
}

type ApiMiddleware = Parameters<ReturnType<typeof createApiClient>["fetchClient"]["use"]>[0];

const requestRevisions = new WeakMap<Request, number>();
const sessionChanges = new Set([
  "/api/auth/sign-out",
  "/api/users/{id}/impersonate",
  "/api/sessions/stop-impersonating",
]);
const publicRequests = new Set([
  "/api/auth/sign-in",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/altcha/challenge",
  "/api/auth-config",
  "/api/public/settings",
]);

export const sessionResponseMiddleware: ApiMiddleware = {
  onRequest({ request }) {
    requestRevisions.set(request, sessionRevision);
  },
  onResponse({ request, response, schemaPath }) {
    if (!browserSession) return;
    if (response.ok && request.method === "POST") {
      if (sessionChanges.has(schemaPath)) {
        sessionRevision += 1;
        browserSession.publish();
      } else if (schemaPath === "/api/auth/sign-in") {
        sessionRevision += 1;
      }
    }
    // Ignore late 401 responses that belonged to the Session before login or a tab change.
    if (
      response.status === 401 &&
      requestRevisions.get(request) === sessionRevision &&
      !publicRequests.has(schemaPath)
    ) {
      sessionRevision += 1;
      browserSession.expire();
    }
  },
};
