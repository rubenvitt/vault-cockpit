/**
 * Ruft Werkzeuge eines eigenen Dienstes über dessen MCP-Endpunkt auf (`POST /mcp`, JSON-RPC,
 * zustandslos), für Zunder und Lichtung. Liefert `structuredContent`.
 *
 * `monitor` (Zustandsseite) erfährt, ob der Dienst erreichbar ist und den Token annimmt: Netz-,
 * HTTP- und Protokollfehler zählen als Fehler, eine fachliche Ablehnung eines Werkzeugs
 * („Aufgabe nicht gefunden“) als Erfolg. Deren Code steht in `err.code`.
 */
export function createMcpCaller({ name: service, url, token, fetch = globalThis.fetch, timeoutMs = 10_000, monitor = null }) {
  const base = String(url).replace(/\/+$/, '');
  let nextId = 1;

  async function post(name, args) {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json',
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`${service} antwortet mit HTTP ${res.status}`);
    const msg = await res.json();
    if (msg.error) throw new Error(`${service}: ${msg.error.message ?? 'JSON-RPC-Fehler'}`);
    return msg;
  }

  return async function callTool(name, args) {
    let msg;
    try {
      msg = await post(name, args);
    } catch (err) {
      monitor?.fail(err);
      throw err;
    }
    monitor?.ok();
    const result = msg.result ?? {};
    if (result.isError) {
      const error = result.structuredContent?.error;
      const text = error?.message ?? result.content?.[0]?.text ?? 'unbekannter Fehler';
      throw Object.assign(new Error(`${service} lehnt ab: ${text}`), { code: error?.code ?? null });
    }
    return result.structuredContent;
  };
}
