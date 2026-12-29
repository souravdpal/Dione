const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function normalizeProviderEndpoint(raw: string): URL {
  const endpoint = new URL(raw.trim());
  endpoint.pathname = endpoint.pathname.replace(/\/{2,}/g, "/");
  return endpoint;
}

function isLocalTlsProtocolMismatch(error: unknown) {
  let current = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth++) {
    const cause = current as { cause?: unknown; code?: unknown; message?: unknown };
    if (cause.code === "ERR_SSL_WRONG_VERSION_NUMBER") return true;
    if (typeof cause.message === "string" && /wrong version number/i.test(cause.message)) return true;
    current = cause.cause;
  }
  return false;
}

/** Local gateways such as FreeLLMAPI normally speak plain HTTP on loopback. */
export async function fetchProviderEndpoint(endpoint: URL, init: RequestInit): Promise<Response> {
  try {
    return await fetch(endpoint, init);
  } catch (error) {
    if (endpoint.protocol !== "https:" || !LOOPBACK_HOSTS.has(endpoint.hostname.toLowerCase()) || !isLocalTlsProtocolMismatch(error)) {
      throw error;
    }
    const httpEndpoint = new URL(endpoint.href);
    httpEndpoint.protocol = "http:";
    return fetch(httpEndpoint, init);
  }
}
