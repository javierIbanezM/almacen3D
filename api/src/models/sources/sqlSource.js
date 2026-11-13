import { STATUSES, classifyAbc, distanceToDock, rackNumber } from '../domain.js';

/**
 * Fuente SQL Server. Lee la vista dbo.vw_bodega_posiciones (ver db/schema.sql).
 * Columnas: id, zona, pasillo, lado, bahia, nivel, estado, sku, descripcion, cantidad, lote, ultima_mod
 * pasillo/bahia/nivel en base 1; lado: 0 = izquierda, 1 = derecha.
 */
const SELECT = `SELECT id, zona, pasillo, lado, bahia, nivel, estado, sku, descripcion, cantidad, lote, cliente, rotacion, ultima_mod
                FROM dbo.vw_bodega_posiciones`;

function mapRow(r) {
  const status = STATUSES.includes(r.estado) ? r.estado : 'free';
  return {
    id: String(r.id),
    zone: String(r.zona ?? 'A'),
    aisle: Number(r.pasillo) - 1,
    side: Number(r.lado) ? 1 : 0,
    bay: Number(r.bahia) - 1,
    level: Number(r.nivel) - 1,
    status,
    sku: r.sku ?? null,
    desc: r.descripcion ?? null,
    qty: Number(r.cantidad ?? 0),
    lot: r.lote ?? null,
    client: r.cliente ?? null,
    rot: Number(r.rotacion ?? 0),
  };
}

export function createSqlSource(env) {
  const config = {
    server: env.DB_SERVER,
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    options: { encrypt: env.DB_ENCRYPT === 'true', trustServerCertificate: env.DB_TRUST_CERT !== 'false' },
    pool: { max: 3 },
  };
  let pool;
  let sql;
  const byId = new Map();
  let since = new Date(0);
  const layout = { aisles: 1, bays: 1, levels: 1, docks: [], playas: [], stalls: [], building: null, compound: null, roads: null };
  let abc = new Map();

  function finalize(p) {
    p.rack = rackNumber(p.aisle, p.side);
    p.dist = distanceToDock(p, layout.docks);
    p.abc = p.sku ? (abc.get(p.sku) ?? 'C') : null;
  }

  function absorb(rows) {
    const changed = [];
    for (const r of rows) {
      const p = mapRow(r);
      finalize(p);
      byId.set(p.id, p);
      changed.push(p);
      if (r.ultima_mod && r.ultima_mod > since) since = r.ultima_mod;
      layout.aisles = Math.max(layout.aisles, p.aisle + 1);
      layout.bays = Math.max(layout.bays, p.bay + 1);
      layout.levels = Math.max(layout.levels, p.level + 1);
    }
    return changed;
  }

  return {
    mode: 'sql',
    layout,
    async init() {
      sql = (await import('mssql')).default;
      pool = await sql.connect(config);
      const first = absorb((await pool.request().query(SELECT)).recordset);
      const rotBySku = new Map();
      for (const p of first) if (p.sku) rotBySku.set(p.sku, Math.max(rotBySku.get(p.sku) ?? 0, p.rot));
      abc = classifyAbc(rotBySku);
      for (const p of first) finalize(p);
    },
    getPositions: () => [...byId.values()],
    getEntities: () => ({ workers: [], trucks: [], pallets: [] }),
    getOps: () => ({}),

    async poll() {
      const res = await pool.request().input('since', sql.DateTime2, since).query(`${SELECT} WHERE ultima_mod > @since`);
      return absorb(res.recordset);
    },
  };
}
