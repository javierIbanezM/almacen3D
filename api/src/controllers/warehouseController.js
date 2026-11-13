import { renderHealth, renderState } from '../views/warehouseView.js';

/** CONTROLADOR REST: traduce peticiones HTTP a llamadas al modelo y delega la respuesta a la vista. */
export function createWarehouseController(model) {
  return {
    health: (_req, res) => res.json(renderHealth(model)),
    state: (_req, res) => res.json(renderState(model)),
    layout: (_req, res) => res.json(model.layout),
    kpis: (_req, res) => res.json(model.kpis()),
    optimizer: (_req, res) => res.json(model.proposal()),
    search: (req, res) => {
      const q = String(req.query.q ?? '').slice(0, 64);
      res.json(model.search(q));
    },
  };
}
