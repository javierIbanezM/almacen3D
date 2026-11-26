import { renderSse, renderUpdate } from '../views/warehouseView.js';

/** CONTROLADOR de tiempo real: gestiona clientes SSE y difunde los cambios del modelo. */
export function createStreamController(model, pollMs) {
  const clients = new Set();
  let polling = false;
  let timer = null;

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

    start() {
      timer = setInterval(() => void this.tick(), pollMs);
    },
    stop() {
      if (timer) clearInterval(timer);
    },
  };
}
