/**
 * Cliente minimo contra la API de LUX: login (usuario/contrasena -> token), refresco automatico antes de que
 * caduque, y llamadas PUT /proc/{procedimiento}. Formato confirmado contra el servidor real (ver api/README.md):
 *  - POST {baseUrl}/login {username,password} -> {token, refreshToken, expiresAt}
 *  - PUT {baseUrl}/proc/{procedimiento} {..params, accion} con headers Authorization: Bearer <token>, Almacen: <almacen>
 *    -> array de filas.
 * expiresAt viene como ISO-8601 con un sufijo "[UTC]" que Date.parse no entiende; se recorta antes de parsear.
 */
function parseExpiry(expiresAt) {
  const iso = String(expiresAt ?? '').replace(/\[[^[\]]*\]$/, '');
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

export function createLuxClient({ baseUrl, username, password, warehouse, timeoutMs = 10000, refreshMarginMs = 60000 }) {
  let session; // { token, expiresAtMs }
  let loginInFlight;

  async function request(path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(`${baseUrl}${path}`, {
        method: path === '/login' ? 'POST' : 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(path === '/login' ? {} : { Authorization: `Bearer ${session?.token}`, Almacen: warehouse }),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async function doLogin() {
    const res = await request('/login', { username, password });
    if (!res.ok) throw new Error(`LUX login fallo: HTTP ${res.status}`);
    const data = await res.json();
    session = { token: data.token, expiresAtMs: parseExpiry(data.expiresAt) };
    return session.token;
  }

  async function getValidToken() {
    if (session && Date.now() + refreshMarginMs < session.expiresAtMs) return session.token;
    if (!loginInFlight) loginInFlight = doLogin().finally(() => { loginInFlight = undefined; });
    return loginInFlight;
  }

  /** Ejecuta PUT /proc/{procedimiento} {..params, accion}. Solo lectura (SELECT): no hay reintentos de escritura que gestionar. */
  async function callProc(procedimiento, accion, params = {}) {
    await getValidToken();
    const res = await request(`/proc/${procedimiento}`, { ...params, accion });
    if (res.status === 401) {
      // token invalidado por el servidor antes de lo esperado: un reintento tras login nuevo.
      session = undefined;
      await getValidToken();
      const retry = await request(`/proc/${procedimiento}`, { ...params, accion });
      if (!retry.ok) throw new Error(`LUX /proc/${procedimiento} fallo: HTTP ${retry.status}`);
      return retry.json();
    }
    if (!res.ok) throw new Error(`LUX /proc/${procedimiento} fallo: HTTP ${res.status}`);
    return res.json();
  }

  return { callProc };
}
