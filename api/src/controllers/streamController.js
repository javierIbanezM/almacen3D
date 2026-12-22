import { renderEntitiesTick, renderSse, renderUpdate } from '../views/warehouseView.js';

const ENTITIES_TICK_MS = 250;

/**
 * CONTROLADOR de tiempo real: gestiona clientes SSE y difunde los cambios del modelo.
 *
 * Dos ritmos distintos: `tick` (cada `pollMs`, como mucho 1 vez/seg en SOURCE=sql) consulta la base de
 * datos y manda las posiciones que cambiaron; `entitiesTick` (cada 250 ms, no toca la base de datos, solo
 * lee el estado en memoria de los NPCs) manda solo su posicion, para que el movimiento se vea fluido en el
 * navegador aunque la base de datos no se pueda consultar mas de 1 vez por segundo.
 */
export function createStreamController(model, pollMs) {
  const clients = new Map();
  // Solo el visor con cursor usa el formato compacto. Los clientes anteriores conservan update completo.
  const history = [];
  let bytes = 0;
  function send(res, message, mobile = false) {
    if (res.destroyed || res.writableEnded) return clients.delete(res);
    if (mobile && res.writableNeedDrain) return;
    if (res.writableLength > 2 * 1024 * 1024) {
      clients.delete(res);
      res.destroy(); // EventSource reanudará desde el último evento confirmado.
      return;
    }
    res.write(message);
  }
  let polling = false;
  let timer = null;
  let entitiesTimer = null;
  // Ultima vez que el sondeo de la fuente (base de datos) salio bien: si pasa de STALE_MS el evento rapido avisa de
  // que los datos NO estan al dia (si no, los NPC se siguen moviendo y todo parece en vivo aunque la base de datos falle).
  const STALE_MS = 20_000;
  let lastOkAt = Date.now();
  let lastPallets = null; // ultima lista de palets enviada: si no ha cambiado, el evento lento no la repite

  return {
    connect(req, res) {
      res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.flushHeaders();
      res.write('retry: 3000\n\n');
      if (clients.size === 0) lastOkAt = Date.now(); // sin nadie mirando no se sondea: no cuenta como fallo
      const cursor = req.headers['last-event-id'] || req.query.cursor;
      if (cursor && cursor !== model.cursor) {
        const first = history.findIndex((entry) => entry.before === cursor);
        if (first < 0 || history.at(-1)?.after !== model.cursor) {
          res.end(renderSse('resync', {}));
          return;
        }
        for (let i = first; i < history.length; i++) send(res, history[i].message);
      }
      if (!res.destroyed) clients.set(res, Boolean(cursor));
      req.on('close', () => clients.delete(res));
    },

    async tick() {
      if (polling) return;
      // Sin nadie mirando no hace falta avanzar la simulacion (ni, en SOURCE=sql, consultar la base de datos).
      if (clients.size === 0) return;
      polling = true;
      try {
        const before = model.cursor;
        const changed = await model.refresh();
        const upd = renderUpdate(model, changed);
        if (upd.entities.pallets === lastPallets) {
          const { pallets, ...rest } = upd.entities; // eslint-disable-line no-unused-vars
          upd.entities = rest;
        } else {
          lastPallets = upd.entities.pallets;
        }
        const after = model.cursor;
        const entities = { pallets: upd.entities.pallets };
        const message = 'id: ' + after + '\n' + renderSse('update', { ...upd, entities, before });
        const size = Buffer.byteLength(message);
        history.push({ before, after, message, size });
        bytes += size;
        while (history.length > 64 || bytes > 4 * 1024 * 1024) bytes -= history.shift().size;
        lastOkAt = Date.now();
        let full;
        for (const [res, compact] of clients) {
          send(res, compact ? message : (full ??= renderSse('update', upd)));
        }
      } catch (err) {
        console.error('[stream] error:', err.message);
      } finally {
        polling = false;
      }
    },

    entitiesTick() {
      if (clients.size === 0) return;
      const msg = renderSse('entities', { ...renderEntitiesTick(model), stale: Date.now() - lastOkAt > STALE_MS });
      for (const res of clients.keys()) send(res, msg, true);
    },

    start() {
      timer = setInterval(() => void this.tick(), pollMs);
      entitiesTimer = setInterval(() => this.entitiesTick(), ENTITIES_TICK_MS);
    },
    stop() {
      if (timer) clearInterval(timer);
      if (entitiesTimer) clearInterval(entitiesTimer);
    },
  };
}
