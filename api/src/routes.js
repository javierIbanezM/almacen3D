import { Router } from 'express';

export function createRoutes(warehouse, stream) {
  const r = Router();
  r.get('/health', warehouse.health);
  r.get('/state', warehouse.state);
  r.get('/layout', warehouse.layout);
  r.get('/kpis', warehouse.kpis);
  r.get('/optimizer', warehouse.optimizer);
  r.get('/buscar', warehouse.search);
  r.get('/stream', stream.connect);
  return r;
}
