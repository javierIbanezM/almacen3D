import { computeKpis, matches } from './domain.js';
import { buildProposal } from './optimizer.js';

/**
 * MODELO: unico punto de acceso a los datos del almacen.
 * Envuelve una fuente (demo o SQL Server) y mantiene el contador de movimientos.
 */
export function createWarehouseModel(source, stepSeconds = 1) {
  let movements = 0;
  let cache = { at: 0, value: null };

  return {
    mode: source.mode,
    get layout() {
      return source.layout;
    },
    init: () => source.init(),
    positions: () => source.getPositions(),
    entities: () => source.getEntities(),
    kpis: () => ({ ...computeKpis(source.getPositions(), movements), ops: source.getOps() }),
    search(q) {
      return source
        .getPositions()
        .filter((p) => matches(p, q))
        .slice(0, 50);
    },
    /** Propuesta de reorganizacion por rotacion (cacheada 5 s). */
    proposal() {
      if (!cache.value || Date.now() - cache.at > 5000) cache = { at: Date.now(), value: buildProposal(source.getPositions()) };
      return cache.value;
    },
    /** Consulta cambios en la fuente y devuelve las posiciones modificadas. */
    async refresh() {
      const changed = await source.poll(stepSeconds);
      movements += changed.length;
      return changed;
    },
  };
}
