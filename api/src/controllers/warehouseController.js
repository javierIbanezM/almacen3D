import { gzip } from 'node:zlib';
import { renderHealth, renderState } from '../views/warehouseView.js';

/** JSON comprimido si el navegador lo admite: el estado inicial son ~10 MB y comprimido queda en una fraccion. */
function sendJson(req, res, data) {
  if (!/gzip/.test(req.headers?.['accept-encoding'] ?? '')) return res.json(data);
  gzip(JSON.stringify(data), { level: 4 }, (err, body) => {
    if (err) return res.json(data);
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    res.end(body);
  });
}

/** CONTROLADOR REST: traduce peticiones HTTP a llamadas al modelo y delega la respuesta a la vista. */
export function createWarehouseController(model) {
  return {
    health: (_req, res) => res.json(renderHealth(model)),
    state: (req, res) => sendJson(req, res, renderState(model)),
    layout: (_req, res) => res.json(model.layout),
    kpis: (_req, res) => res.json(model.kpis()),
    optimizer: (_req, res) => res.json(model.proposal()),
    search: (req, res) => {
      const q = String(req.query.q ?? '').slice(0, 64);
      res.json(model.search(q));
    },
  };
}
