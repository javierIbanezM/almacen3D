import { randomUUID } from 'node:crypto';
import { reusePallets } from './palletSnapshot.js';
import { computeKpis, matches } from './domain.js';
import { buildProposal } from './optimizer.js';

/**
 * MODELO: unico punto de acceso a los datos del almacen.
 * Envuelve una fuente (demo o SQL Server) y mantiene el contador de movimientos.
 */
export function createWarehouseModel(source, stepSeconds = 1) {
  let movements = 0;
  const epoch = randomUUID();
  let sequence = 0;
  let proposalVersion = 0;
  let cache = null;
  let pallets;

  return {
    mode: source.mode,
    get cursor() { return epoch + ':' + sequence; },
    get proposalVersion() { return epoch + ':' + proposalVersion + ':' + (source.rotationVersion ?? 0); },
    get layout() {
      return source.layout;
    },
    init: () => source.init(),
    positions: () => source.getPositions(),
    entities(mobileOnly = false) {
      const current = source.getEntities(mobileOnly);
      if (mobileOnly || !current.pallets) return current;
      if (current.pallets !== pallets) pallets = reusePallets(pallets, current.pallets);
      return { ...current, pallets };
    },
    kpis: () => ({ ...computeKpis(source.getPositions(), movements), ops: source.getOps() }),
    search(q) {
      const results = [];
      for (const p of source.getPositions()) {
        if (matches(p, q)) results.push(p);
        if (results.length === 50) break;
      }
      return results;
    },
    /** El optimizador solo consume posiciones, incluida la rotación ABC. */
    proposal() {
      // El histórico SQL puede terminar incluso sin clientes SSE ni sondeos.
      const version = this.proposalVersion;
      if (cache?.version !== version) cache = { version, value: buildProposal(source.getPositions()) };
      return cache.value;
    },
    /** Consulta cambios en la fuente y devuelve las posiciones modificadas. */
    async refresh() {
      const changed = await source.poll(stepSeconds);
      sequence++;
      if (changed.length) {
        cache = null;
        proposalVersion++;
      }
      movements += changed.length;
      return changed;
    },
  };
}
