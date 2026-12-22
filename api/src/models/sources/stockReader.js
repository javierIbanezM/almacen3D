import { EXPEDICIONES } from '../plantLayout.js';

// Solo las ubicaciones que modela el visor (estanterias 602/603, cabeceras CAB2/CAB3, playas de los bloques 1-3):
// la tabla entera son ~50.000 filas y de ellas solo ~16.000 son de aqui (medido el 30-nov-2026: 1,9 s -> 0,4 s).
const STOCK_WHERE = `WHERE ubicacion LIKE '60[23]%' OR ubicacion LIKE 'CAB[23]%' OR ubicacion LIKE '[SE][123]%' OR ubicacion LIKE 'MC%' OR ubicacion LIKE 'BUF MC%' OR ubicacion LIKE '[MRV]COL%' OR ubicacion LIKE 'COL0%' OR ubicacion IN (${EXPEDICIONES.map((e) => `'${e}'`).join(', ')}) OR ubicacion LIKE 'VIOKOX%'`;
const SELECT_STOCK = `SELECT referencia, propietario, hu, ubicacion, cantidad, lote, albaran FROM dbo.stockSGADet ${STOCK_WHERE}`;
// "Huella" del stock en una sola fila (~0,1 s): si no cambia, no hace falta descargar la tabla.
const STOCK_CHECKSUM = `SELECT COUNT(*) AS n, CHECKSUM_AGG(BINARY_CHECKSUM(hu, ubicacion, cantidad, lote, referencia, propietario, albaran)) AS h FROM dbo.stockSGADet ${STOCK_WHERE}`;
const FULL_READ_MS = 120_000;

// No publicar una nueva huella hasta que termine la lectura. Si falla, reintentar en el siguiente sondeo.
export function createStockReader({ now = Date.now, trace = false } = {}) {
  let snapshot;
  let polls = 0, reads = 0, checkMs = 0, readMs = 0;
  return async function readStock(pool) {
    const start = performance.now();
    const ck = (await pool.request().query(STOCK_CHECKSUM)).recordset[0];
    const key = String(ck.n) + ':' + ck.h;
    const checked = performance.now();
    checkMs += checked - start;
    // Reconciliación periódica incluso cuando dos estados dan la misma huella.
    if (!snapshot || snapshot.key !== key || now() - snapshot.at >= FULL_READ_MS) {
      const rows = (await pool.request().query(SELECT_STOCK)).recordset;
      snapshot = { key, rows, at: now() };
      reads++;
      readMs += performance.now() - checked;
    }
    if (trace && ++polls === 60) {
      console.info('[stock] 60 sondeos', { checksAvgMs: Math.round(checkMs / polls), reads,
        readsAvgMs: reads ? Math.round(readMs / reads) : 0, rows: snapshot.rows.length });
      polls = reads = checkMs = readMs = 0;
    }
    return snapshot.rows;
  };
}
