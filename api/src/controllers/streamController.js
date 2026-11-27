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
  const clients = new Set();
  let polling = false;
  let timer = null;
  let entitiesTimer = null;

  return {
    connect(req, res) {
      res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.flushHeaders();
      res.write('retry: 3000\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
    },

    async tick() {
      if (polling) return;
      // Sin nadie mirando no hace falta avanzar la simulacion (ni, en SOURCE=sql, consultar la base de datos).
      if (clients.size === 0) return;
      polling = true;
      try {
        const changed = await model.refresh();
        const msg = renderSse('update', renderUpdate(model, changed));
        for (const c of clients) c.write(msg);
      } catch (err) {
        console.error('[stream] error:', err.message);
      } finally {
        polling = false;
      }
    },

    entitiesTick() {
      if (clients.size === 0) return;
      const msg = renderSse('entities', renderEntitiesTick(model));
      for (const c of clients) c.write(msg);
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
