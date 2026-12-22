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
  let cached;
  function optimizer(req, res, next) {
    const tag = 'W/"' + model.proposalVersion + '"';
    res.set({ ETag: tag, Vary: 'Accept-Encoding', 'Cache-Control': 'private, no-cache' });
    if (req.headers['if-none-match'] === tag) return res.status(304).end();
    if (cached?.tag !== tag) cached = { tag, json: JSON.stringify(model.proposal()) };
    const entry = cached;
    res.type('application/json');
    if (!req.acceptsEncodings('gzip')) return res.end(entry.json);
    // Una sola compresión por versión, también con varios visores simultáneos.
    entry.compressed ??= new Promise((resolve) => {
      gzip(entry.json, { level: 4 }, (err, body) => resolve(err ? null : body));
    });
    entry.compressed.then((body) => {
      if (res.destroyed) return;
      if (body) res.set('Content-Encoding', 'gzip');
      res.end(body ?? entry.json);
    }).catch(next);
  }
  return {
    health: (_req, res) => res.json(renderHealth(model)),
    state: (req, res) => sendJson(req, res, renderState(model)),
    layout: (_req, res) => res.json(model.layout),
    kpis: (_req, res) => res.json(model.kpis()),
    optimizer,
    search: (req, res) => {
      const q = String(req.query.q ?? '').slice(0, 64);
      res.json(model.search(q));
    },
  };
}
