import { classifyAbc, distanceToDock, rackNumber, zoneFor } from '../domain.js';
import { createTaskEngine, mkWorker } from '../taskEngine.js';
import {
  LANE_Z,
  LEVEL_H,
  SPAWN_Z,
  STALL_Z,
  TRUCK_Z,
  DOCK_WALL_Z,
  TURN_Z,
  YARD_Z,
  advance,
  aisleX,
  bayZ,
  bufferSlotXZ,
  chamfer,
  createNav,
  slotCount,
  slotXZ,
  truckSlotXZ,
  CORRIDOR_Z,
} from '../world.js';
import { buildPlantLayout, BLOCK_AISLES, PLANT_AISLES, PLANT_BAYS, EXPEDICIONES } from '../plantLayout.js';
import { createMovementWatcher } from '../../watcher/movementWatcher.js';
import { createPlanificadorWatcher } from '../../watcher/planificadorWatcher.js';
import { createTrilateralDriver } from '../trilateralDriver.js';
import { createPlayaBoard } from '../playaBoard.js';
import { createBajadaDetector, scanBajadas } from '../bajadas.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORK = 1.6; // segundos de coger o dejar un palet

/**
 * Fuente SQL Server: lee la tabla real dbo.stockSGADet (una fila por palet/handling-unit con stock).
 * Columnas usadas: hu (identificador unico del palet/handling-unit -> campo "sku" del visor), referencia
 * (codigo de producto, se repite si hay varios palets del mismo articulo -> campo "desc"/Producto),
 * propietario (cliente), ubicacion, cantidad, lote.
 *
 * `ubicacion` es un codigo compacto que hay que parsear (ver parseUbicacion):
 *  - Racks:     "602" + letra de cara (A-T) + bahia (3 digitos) + nivel (2 digitos) + 2 digitos que se ignoran.
 *               Ej. "602A0980101" = cara A, bahia 98, nivel 1.
 *  - Cabeceras: "CAB2" + letra de cara (A-T) + hueco (1 digito, 1-6). Ej. "CAB2A1" = cara A, hueco 1.
 *  - Playas:    "S" (salida/expediciones) o "E" (entrada/descarga) + numero de playa (201-210). Ej. "S201".
 *               No trae hueco dentro de la playa (no hay dato de fila/columna); se reparten por orden.
 *
 * Cada calle real tiene DOS caras de estanteria enfrentadas, con un letra distinta cada una (A y B para la
 * primera calle -la mas cercana al muelle M5 / playa 201-, C y D para la siguiente, etc.), y la calle
 * siguiente va espalda con espalda con la cara "par" de la anterior (sin pasillo de por medio). La primera
 * letra de cada pareja (A, C, E...) es la cara izquierda (entrada de mercancia, zona verde); la segunda
 * (B, D, F...) la derecha (salida de pedidos, zona roja). Con AISLES=10 (10 calles reales) esto cubre
 * exactamente las letras A a T.
 *
 * La bahia (posicion dentro del pasillo) va de 12 a 131 en el dato real (BAYS=120): "602A0980101" tiene
 * bahia 098 -> bay interno 86 (098 - 12).
 *
 * Las bahias 69 a 74 (ambas inclusive) no existen fisicamente en ninguna cara: no hay que generarlas como
 * huecos "libres" ni aceptarlas si llegan en un dato real (no deberia pasar, pero se descartan por si acaso).
 *
 * Los niveles 2 y 3 tampoco existen en ninguna cara: de la 1 se pasa directamente a la 4 (mismo tratamiento
 * que las bahias que faltan: ni se generan como huecos libres ni se aceptan si llegan en un dato real).
 */
// Solo las ubicaciones que modela el visor (estanterias 602/603, cabeceras CAB2/CAB3, playas de los bloques 1-3):
// la tabla entera son ~50.000 filas y de ellas solo ~16.000 son de aqui (medido el 30-nov-2026: 1,9 s -> 0,4 s).
const STOCK_WHERE = `WHERE ubicacion LIKE '60[23]%' OR ubicacion LIKE 'CAB[23]%' OR ubicacion LIKE '[SE][123]%' OR ubicacion LIKE 'MC%' OR ubicacion LIKE 'BUF MC%' OR ubicacion LIKE '[MRV]COL%' OR ubicacion LIKE 'COL0%' OR ubicacion IN (${EXPEDICIONES.map((e) => `'${e}'`).join(', ')}) OR ubicacion LIKE 'VIOKOX%'`;
const SELECT_STOCK = `SELECT referencia, propietario, hu, ubicacion, cantidad, lote, albaran FROM dbo.stockSGADet ${STOCK_WHERE}`;
// "Huella" del stock en una sola fila (~0,1 s): si no cambia, no hace falta descargar la tabla.
const STOCK_CHECKSUM = `SELECT COUNT(*) AS n, CHECKSUM_AGG(BINARY_CHECKSUM(hu, ubicacion, cantidad, lote, referencia, propietario)) AS h FROM dbo.stockSGADet ${STOCK_WHERE}`;
const FULL_READ_MS = 120_000;

// Una entrada por bloque de estanterias: el bloque 2 son los pasillos 0-9 y el bloque 3 los 10-19 (misma estructura).
const BLOCKS = [
  { zone: '602', cab: 'CAB2', firstBay: 12, bays: 120 },
  { zone: '603', cab: 'CAB3', firstBay: 9, bays: 123 },
];
const LETTER_A = 'A'.charCodeAt(0);
const MISSING_BAY_FIRST = 69;
const MISSING_BAY_LAST = 74;
const isMissingBay = (bahiaNum) => bahiaNum >= MISSING_BAY_FIRST && bahiaNum <= MISSING_BAY_LAST;
// Los niveles 2 y 3 no existen en ninguna cara de ninguna calle: de la 1 se pasa directamente a la 4.
const MISSING_LEVEL_FIRST = 2;
const MISSING_LEVEL_LAST = 3;
const isMissingLevel = (nivelNum) => nivelNum >= MISSING_LEVEL_FIRST && nivelNum <= MISSING_LEVEL_LAST;

/** Reconstruye el codigo de ubicacion real (602 + cara + bahia + nivel + "01") a partir de la posicion interna. */
export function encodeUbicacion(aisle, side, bay, level, totalAisles) {
  const block = Math.floor(aisle / BLOCK_AISLES);
  const { zone, firstBay } = BLOCKS[block];
  const pair = blockSize(totalAisles) - 1 - (aisle % BLOCK_AISLES);
  const letterIdx = pair * 2 + (side === 1 ? 0 : 1);
  const letter = String.fromCharCode(LETTER_A + letterIdx);
  const bahia = String(bay + firstBay).padStart(3, '0');
  const nivel = String(level + 1).padStart(2, '0');
  return `${zone}${letter}${bahia}${nivel}01`;
}

/** Letra de cara (A, B, C...) -> (pasillo interno, lado). Ver cabecera del fichero. */
/** Pasillos de cada bloque (con menos de 10 en total, p.ej. en pruebas, solo hay bloque 2). */
const blockSize = (totalAisles) => Math.min(totalAisles, BLOCK_AISLES);

export function decodeFaceLetter(letter, totalAisles) {
  const idx = String(letter).toUpperCase().charCodeAt(0) - LETTER_A;
  if (idx < 0 || idx >= blockSize(totalAisles) * 2) return null;
  const pair = Math.floor(idx / 2);
  const aisle = blockSize(totalAisles) - 1 - pair;
  const side = idx % 2 === 0 ? 1 : 0; // 0 = derecha (D, salida, roja) · 1 = izquierda (I, entrada, verde)
  return { aisle, side };
}

/** Parsea un codigo de `ubicacion` real. Devuelve null si no coincide con ninguno de los tres formatos. */
export function parseUbicacion(ubicacion, totalAisles) {
  const u = String(ubicacion ?? '').trim().toUpperCase();
  const blockOf = (key) => BLOCKS.findIndex((b, i) => u.startsWith(b[key]) && i * BLOCK_AISLES < totalAisles);
  const rackBlock = blockOf('zone');
  if (rackBlock >= 0 && u.length >= 9) {
    const face = decodeFaceLetter(u[3], totalAisles);
    if (!face) return null;
    const bahiaNum = Number(u.slice(4, 7));
    if (isMissingBay(bahiaNum)) return null; // bahias 69-74: no existen en ninguna cara
    const nivelNum = Number(u.slice(7, 9));
    if (isMissingLevel(nivelNum)) return null; // niveles 2-3: no existen en ninguna cara
    return { type: 'rack', aisle: face.aisle + rackBlock * BLOCK_AISLES, side: face.side, bay: bahiaNum - BLOCKS[rackBlock].firstBay, level: nivelNum - 1 };
  }
  const cabBlock = blockOf('cab');
  if (cabBlock >= 0 && u.length > 5) {
    const face = decodeFaceLetter(u[4], totalAisles);
    if (!face) return null;
    const slot = Number(u.slice(5)) - 1;
    return { type: 'cab', aisle: face.aisle + cabBlock * BLOCK_AISLES, side: face.side === 0 ? 'right' : 'left', slot };
  }
  if ((u[0] === 'S' || u[0] === 'E') && /^\d{3}(\.\d+)?$/.test(u.slice(1))) {
    // El feed de movimientos en vivo (p_visorMovimiento) añade a veces un sub-hueco, p.ej. "S210.6": se ignora,
    // solo importa la playa.
    return { type: 'playa', kind: u[0] === 'S' ? 'des' : 'rec', playa: u.slice(1).split('.')[0] };
  }
  // Mini-playa de 5 huecos junto a un pilar: mismo numero que su playa par + "A" (hacia el interior) o "B"
  // (hacia los camiones). El mismo hueco fisico puede llevar E o S segun lo que haya en cada momento (ver
  // world.js: PILLAR_SLOT_*), asi que el tipo (recepcion/expedicion) lo da el prefijo real, no el hueco.
  if ((u[0] === 'S' || u[0] === 'E') && /^\d{3}[AB]$/.test(u.slice(1))) {
    return { type: 'playa', kind: u[0] === 'S' ? 'des' : 'rec', playa: u.slice(1) };
  }
  return null;
}

/**
 * Ubicacion de un movimiento en vivo (log de LUX mobile + p_visorMovimiento) -> {type:'rack'|'cab'|'playa', ...},
 * o null si no pertenece a este almacen (602/CAB2/E2xx/S2xx). Las playas de entrada (E2xx, preaviso) y de
 * salida (S2xx, expedicion) cuentan igual: un NPC real lleva palets de cabecera a playa en los dos sentidos.
 */
export function classifyLiveLocation(code, totalAisles) {
  return parseUbicacion(code, totalAisles);
}

/**
 * Zonas de preparacion de pedidos del bloque 1: mesas de consolidacion ("MC 2", "MC2", "BUF MC 7") y la hilera de
 * colmenas ("MCOL0206", "RCOL0103", "VCOL0101", "COL0209": modulo + posicion; `t` = fraccion a lo largo de la hilera).
 */
export function classifyZona(code) {
  const u = String(code ?? '').trim().toUpperCase();
  // Expediciones terminadas: se dibujan como playas de salida (ficticias, ver plantLayout.js).
  const agencia = u.replace(/^VIOKOX\d+$/, 'VIOKOX'); // VIOKOX1, VIOKOX2... van todas a la misma playa
  if (EXPEDICIONES.includes(agencia)) return { type: 'playa', kind: 'des', playa: agencia };
  const mesa = /^(?:BUF )?MC ?([1-8])$/.exec(u);
  if (mesa) return { type: 'mesa', mesa: Number(mesa[1]) };
  const col = /^[MRV]?COL(\d{2})(\d{2})$/.exec(u);
  if (col) return { type: 'colmena', t: Math.min(1, (Math.min(4, Math.max(1, Number(col[1]))) - 1 + Math.min(40, Number(col[2])) / 40) / 4) };
  return null;
}

// Viajes que puede tener en cola la persona de las mesas; si se terminan mas de golpe, el resto sale ya en su playa.
const MAX_VIAJES_MESA = 20;

export function createSqlSource(env) {
  // La nave es la del plano (ver plantLayout.js): AISLES/BAYS del .env no aplican a este modo.
  const aisles = PLANT_AISLES;
  const bays = PLANT_BAYS;
  const levels = Number(env.LEVELS ?? 11);
  const front = buildPlantLayout();
  // Las mini-playas de 5 huecos junto a cada pilar (ver world.js) solo las usa este modo: se añaden aqui al
  // layout/playaById propios, sin tocar front.playas (que usan tambien demo/events).
  const allPlayas = [...front.playas, ...front.pillarSlots];
  const layout = { aisles, bays, levels, ...front, playas: allPlayas };
  // La cuadricula de navegacion tiene que conocer TAMBIEN las mini-playas (si no, nadie las bloquea: un NPC
  // que no vaya ahi las atraviesa en diagonal en vez de rodearlas, igual que si no estuvieran).
  const nav = createNav(layout, aisles, bays);

  const playaById = new Map(allPlayas.map((p) => [p.id, p]));
  const bufById = new Map(front.buffers.map((b) => [b.id, b]));
  const bufOf = (aisle, side) => bufById.get(`B${aisle + 1}${side === 'right' ? 'D' : 'I'}`);

  const config = {
    server: env.DB_SERVER,
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    options: { encrypt: env.DB_ENCRYPT === 'true', trustServerCertificate: env.DB_TRUST_CERT !== 'false' },
    pool: { max: 3 },
  };
  let pool;

  // Rejilla completa (libre + ocupado), igual que el resto de fuentes; se crea una vez y se muta en cada sondeo.
  const positions = [];
  const byId = new Map();
  for (let a = 0; a < aisles; a++) {
    for (let s = 0; s < 2; s++) {
      const block = BLOCKS[Math.floor(a / BLOCK_AISLES)];
      for (let b = 0; b < block.bays; b++) {
        if (isMissingBay(b + block.firstBay)) continue; // bahias 69-74: no existen, no se generan como huecos libres
        for (let l = 0; l < levels; l++) {
          if (isMissingLevel(l + 1)) continue; // niveles 2-3: no existen, no se generan como huecos libres
          const ubic = encodeUbicacion(a, s, b, l, aisles);
          const p = { id: ubic, ubic, zone: zoneFor(a, aisles), rack: rackNumber(a, s), aisle: a, side: s, bay: b, level: l };
          p.dist = distanceToDock(p, front.docks);
          Object.assign(p, { status: 'free', sku: null, desc: null, client: null, qty: 0, lot: null, rot: 0, abc: null });
          positions.push(p);
          byId.set(p.id, p);
        }
      }
    }
  }
  let occupiedIds = new Set();
  let entities = { workers: [], trucks: [], pallets: [] };
  let palletsFirma = null;

  // --- calor por referencia: HU de esa referencia BAJADOS de estanteria a cabecera en los ultimos ROTACION_DIAS ---
  // Las bajadas salen del log de LUX (ver bajadas.js): el historico se lee una vez (va por la red, cientos de MB) y se
  // guarda en BAJADAS_CACHE; luego solo se anaden las lineas nuevas y las bajadas en vivo que caza el watcher. La
  // referencia de cada bajada sale del stock (por el HU escaneado o por el hueco). Alimenta el mapa de calor, la
  // clase ABC y la propuesta de orden (ver optimizer.js).
  const ROTACION_DIAS = Number(env.ROTACION_DIAS ?? 30);
  const DIA_MS = 24 * 60 * 60_000;
  const BAJADAS_CACHE = fileURLToPath(new URL('../../../data/bajadas.json', import.meta.url));
  let bajadas = []; // [{ origen: '602...' | HU, ts }]
  let bajadasDirty = false;
  let lastRotationAt = 0;
  let huReferencia = new Map(); // hu -> referencia, del ultimo stock leido
  let rotByRef = new Map(); // referencia -> HU bajados en el periodo
  let abcByRef = new Map();
  const rotationChanged = new Set(); // posiciones cuya rotacion cambio sin cambiar el stock: van en el siguiente update
  const rotationOf = (ref) => ({ ref: ref ?? null, rot: (ref && rotByRef.get(ref)) || 0, abc: ref ? (abcByRef.get(ref) ?? 'C') : null });

  // HU/contenedor -> referencia de TODA la tabla de stock (no solo de las zonas del visor: un contenedor WH.../TAS... o
  // un HU bajado puede estar ahora en la 603, en expedicion...), acumulado y guardado: ninguna tabla del SGA recuerda
  // de que referencia era un HU cuando desaparece del stock, asi que lo recuerda el visor (ver loadHuReferencias).
  const huRefConocidas = new Map();

  // Foto de TODO el stock (no solo las zonas que dibuja el visor): donde esta cada HU y su albaran/pedido. Sirve para
  // saber de donde sale un movimiento aunque el palet este en una zona no dibujada (RECEPCION_BLOQUE_1, miniload...).
  const huUbicTodo = new Map();
  const huAlbaranTodo = new Map();
  const ubicacionDe = (hu) => huUbicacion.get(hu) ?? huUbicTodo.get(hu);
  async function loadHuReferencias() {
    const r = await pool.request().query(`SELECT hu, referencia, ubicacion, albaran FROM dbo.stockSGADet WHERE hu IS NOT NULL`);
    huUbicTodo.clear();
    huAlbaranTodo.clear();
    for (const row of r.recordset) {
      const hu = String(row.hu).trim();
      if (row.referencia != null) huRefConocidas.set(hu, String(row.referencia));
      if (row.ubicacion != null) huUbicTodo.set(hu, String(row.ubicacion).trim().toUpperCase());
      if (row.albaran != null && String(row.albaran).trim()) huAlbaranTodo.set(hu, String(row.albaran).trim());
    }
    return r.recordset.length;
  }

  /** Referencia de una bajada: por el HU o contenedor (con o sin el prefijo GS1 "00") o por lo que hay ahora en ese hueco. */
  function referenciaDe(origen) {
    if (/^60[23][A-Z]/.test(origen)) return byId.get(`${origen.slice(0, 9)}01`)?.desc ?? null;
    const sin00 = /^00\d{18}$/.test(origen) ? origen.slice(2) : null;
    return huReferencia.get(origen) ?? huRefConocidas.get(origen) ?? (sin00 && (huReferencia.get(sin00) ?? huRefConocidas.get(sin00))) ?? null;
  }

  function computeRotation() {
    const desde = Date.now() - ROTACION_DIAS * DIA_MS;
    bajadas = bajadas.filter((b) => b.ts >= desde);
    const counts = new Map();
    let sinReferencia = 0;
    for (const b of bajadas) {
      const ref = b.ref ?? referenciaDe(b.origen);
      if (ref) counts.set(ref, (counts.get(ref) ?? 0) + 1);
      else sinReferencia++;
    }
    rotByRef = counts;
    abcByRef = classifyAbc(rotByRef);
    for (const p of positions) {
      if (p.status === 'free') continue;
      const next = rotationOf(p.desc);
      if (p.rot === next.rot && p.abc === next.abc) continue;
      Object.assign(p, next);
      rotationChanged.add(p);
    }
    bajadasDirty = false;
    lastRotationAt = Date.now();
    return { referencias: counts.size, bajadas: bajadas.length, sinReferencia };
  }

  /** Carga el historico de bajadas (cache + lineas nuevas del log) y calcula el calor. No bloquea el arranque. */
  async function loadBajadasHistory(hasta) {
    let cache = { lastTs: 0, events: [] };
    try {
      cache = JSON.parse(await fsp.readFile(BAJADAS_CACHE, 'utf8'));
    } catch {
      // primera vez: se lee todo el periodo
    }
    for (const [hu, ref] of Object.entries(cache.huRef ?? {})) huRefConocidas.set(hu, ref);
    await loadHuReferencias();
    const desde = Math.max(cache.lastTs ?? 0, Date.now() - ROTACION_DIAS * DIA_MS);
    const t0 = Date.now();
    const nuevas = env.LUX_MOBILE_LOG_PATH ? await scanBajadas(env.LUX_MOBILE_LOG_PATH, String(env.LUX_WAREHOUSE ?? ''), desde, hasta) : [];
    bajadas = [...(cache.events ?? []), ...nuevas, ...bajadas.filter((b) => b.ts >= hasta)];
    const r = computeRotation();
    await fsp.mkdir(path.dirname(BAJADAS_CACHE), { recursive: true });
    await fsp.writeFile(BAJADAS_CACHE, JSON.stringify({ lastTs: hasta, events: bajadas.filter((b) => b.ts < hasta), huRef: Object.fromEntries(huRefConocidas) }));
    console.log(`[calor] ${r.bajadas} HU bajados en ${ROTACION_DIAS} dias (${nuevas.length} leidos ahora del log en ${Math.round((Date.now() - t0) / 1000)} s) -> ${r.referencias} referencias; ${r.sinReferencia} sin referencia en el stock`);
  }

  // En vivo el HU aun esta en el stock: su referencia se guarda YA en la bajada, porque cuando el palet se consuma o
  // se expida desaparecera de stockSGADet y ninguna tabla del SGA recuerda de que referencia era un HU.
  const bajadaDetector = createBajadaDetector((b) => {
    const evt = { ...b, ref: referenciaDe(b.origen) };
    bajadas.push(evt);
    bajadasDirty = true;
    // HU/contenedor que aun no conocemos (p.ej. creado hace menos de una hora): se pregunta al stock ahora, que
    // todavia existe; despues puede desaparecer y ya no habria forma de saberlo.
    if (!evt.ref && !/^60[23][A-Z]/.test(b.origen) && pool) {
      const hu = /^00\d{18}$/.test(b.origen) ? b.origen.slice(2) : b.origen;
      pool
        .request()
        .input('hu', hu)
        .query(`SELECT TOP 1 referencia FROM dbo.stockSGADet WHERE hu = @hu`)
        .then((r) => {
          const ref = r.recordset[0]?.referencia;
          if (!ref) return;
          evt.ref = String(ref);
          huRefConocidas.set(hu, evt.ref);
          bajadasDirty = true;
        })
        .catch(() => {});
    }
  });

  async function saveBajadas() {
    await fsp.mkdir(path.dirname(BAJADAS_CACHE), { recursive: true });
    await fsp.writeFile(BAJADAS_CACHE, JSON.stringify({ lastTs: Date.now(), events: bajadas, huRef: Object.fromEntries(huRefConocidas) }));
  }
  let ops = {};

  // Ultimas filas leidas de stockSGADet y su "huella" (ver STOCK_CHECKSUM): si la huella no cambia, no se vuelve
  // a descargar la tabla, pero se reprocesan estas filas (los NPC pueden haber cambiado que palets se ocultan).
  let stockRows = [];
  let stockChecksum = null;
  let lastFullRead = 0;
  // Donde esta cada HU segun el stock, y de donde vino si acaba de cambiar de sitio: el "Traer" del log de LUX
  // solo da el palet escaneado, no su ubicacion (ver handleTraedorMove).
  let huUbicacion = new Map();
  let huAlbaran = new Map(); // HU -> albaran real (el que ve el operario/SGA; LUX en el log solo da un id interno)
  const huMovedFrom = new Map(); // hu -> { from, at }
  // Ocupacion hueco a hueco de cada playa (por que lado se llena y se vacia: ver playaBoard), y palets que un NPC
  // ya ha sacado de una playa pero stockSGADet aun tiene ahi (el WMS confirma con retraso): no se vuelven a pintar.
  const playaBoard = createPlayaBoard((playaId) => slotCount(playaById.get(playaId)));
  const takenFromPlaya = new Map(); // hu -> cuando se lo llevo el NPC

  /** Lee stockSGADet (si ha cambiado) y actualiza la rejilla + playas/cabeceras. Devuelve las posiciones que cambiaron. */
  // --- UNA persona en el centro de las mesas de consolidacion: lleva a las playas de agencia lo que se termina en ellas ---
  const mesaQueue = [];
  const huMesa = new Map(); // HU/contenedor -> numero de la mesa MC donde se dejo
  const mesaDeUsuario = new Map(); // usuario -> ultima mesa a la que llevo algo
  const expedidos = new Set(); // HU ya llevados desde una mesa a su agencia: no se vuelven a animar

  /** Un bulto terminado en la mesa `mesa` pasa a la zona de expedicion `ubic`: lo lleva la persona de esa mesa. */
  function terminarExpedicion(mesa, hu, ubic, pedido) {
    const destino = classifyZona(ubic);
    if (destino?.type !== 'playa' || expedidos.has(hu)) return;
    expedidos.add(hu);
    huMesa.delete(hu);
    console.log(`[stock] expedicion terminada ${pedido} (${hu}): MC ${mesa} -> ${ubic}`);
    if (mesaQueue.length >= MAX_VIAJES_MESA) return;
    const to = endpointFor(destino, false, hu);
    liveHandledHu.add(hu);
    mesaQueue.push({ mesa, hu, to, label: `expedición ${pedido || hu} de MC ${mesa} a ${ubic}` });
  }

  /** Cambio de ubicacion visto en el stock (el log de LUX no registra el traslado a la zona de expedicion). */
  function detectarExpedicion(hu, before, ubic, albaran) {
    const origen = before ? classifyZona(before) : null;
    const mesa = origen?.type === 'mesa' ? origen.mesa : !before ? huMesa.get(hu) : undefined;
    if (mesa) terminarExpedicion(mesa, hu, ubic, String(albaran ?? '').trim());
  }

  /** Puesto DENTRO del cuadro junto a una mesa, y hacia donde se mira desde alli (a la mesa). */
  function puestoMesa(mesa) {
    const m = front.zones.find((z) => z.id === `MC${mesa}`);
    return { punto: m.dentro, mirando: Math.atan2(m.x + m.w / 2 - m.dentro.x, m.z + m.d / 2 - m.dentro.z) };
  }

  /** La persona de las mesas: espera en el centro, va a la mesa que ha terminado, lleva el bulto a su agencia y vuelve. */
  function mesaTask(w) {
    const centro = front.centroMesas;
    const job = mesaQueue.shift();
    if (!job) return Math.hypot(w.x - centro.x, w.z - centro.z) > 0.3 ? [{ label: 'Volviendo a las mesas', points: [{ nav: true, ...centro }] }] : null;
    const { punto, mirando } = puestoMesa(job.mesa);
    return [
      { label: `Recogiendo ${job.label}`, points: [{ nav: true, ...punto }], wait: 1.5, onArrive: () => { w.heading = mirando; }, onEnd: () => { w.carrying = true; } },
      {
        label: `Llevando ${job.label}`,
        points: [{ nav: true, ...job.to.point }],
        wait: 1,
        onEnd: () => {
          w.carrying = false;
          liveHandledHu.delete(job.hu);
          job.to.done?.();
        },
      },
    ];
  }

  // Resultado de procesar las filas del stock: solo se rehace cuando se vuelven a leer (son ~29.000 y se recorrian
  // enteras cada segundo aunque no hubiera cambiado nada).
  let leido = null; // { rows, cab, playa }

  async function refresh() {
    const ck = (await pool.request().query(STOCK_CHECKSUM)).recordset[0];
    const huella = `${ck?.n}:${ck?.h}`;
    // CHECKSUM_AGG puede, muy rara vez, dar la misma huella para dos estados distintos: se relee entera igualmente
    // cada FULL_READ_MS para no quedarse con un dato viejo indefinidamente.
    if (huella !== stockChecksum || Date.now() - lastFullRead > FULL_READ_MS) {
      stockRows = (await pool.request().query(SELECT_STOCK)).recordset;
      stockChecksum = huella;
      lastFullRead = Date.now();
    }
    const rows = stockRows;
    const nuevas = leido?.rows !== rows;
    const newOcc = new Map(); // id -> datos
    const cabAll = [];
    const playaAll = [];
    const newHuUbicacion = new Map();
    const newHuReferencia = new Map();
    const newHuAlbaran = new Map();

    for (const row of nuevas ? rows : []) {
      if (row.hu != null) {
        const hu = String(row.hu);
        const ubic = String(row.ubicacion ?? '').trim().toUpperCase();
        newHuUbicacion.set(hu, ubic);
        if (row.referencia != null) newHuReferencia.set(hu, String(row.referencia));
        if (row.albaran != null && String(row.albaran).trim()) newHuAlbaran.set(hu, String(row.albaran).trim());
        const before = huUbicacion.get(hu);
        if (before && before !== ubic) huMovedFrom.set(hu, { from: before, at: Date.now() });
        if (huUbicacion.size && before !== ubic) detectarExpedicion(hu, before, ubic, row.albaran);
      }
      const zona = classifyZona(row.ubicacion);
      const loc = parseUbicacion(row.ubicacion, aisles) ?? (zona?.type === 'playa' ? zona : null);
      if (!loc) continue;
      const data = {
        sku: row.hu != null ? String(row.hu) : null,
        desc: row.referencia != null ? String(row.referencia) : null,
        client: row.propietario != null ? String(row.propietario) : null,
        qty: Number(row.cantidad ?? 0),
        lot: row.lote ? String(row.lote) : null,
      };
      if (loc.type === 'rack') {
        if (loc.aisle < 0 || loc.aisle >= aisles || loc.bay < 0 || loc.bay >= bays || loc.level < 0 || loc.level >= levels) continue;
        newOcc.set(encodeUbicacion(loc.aisle, loc.side, loc.bay, loc.level, aisles), data);
      } else if (loc.type === 'cab') {
        cabAll.push({ ...loc, ...data });
      } else if (loc.type === 'playa') {
        playaAll.push({ ...loc, ...data });
      }
    }

    if (nuevas) {
      leido = { rows, cab: cabAll, playa: playaAll };
      huUbicacion = newHuUbicacion;
      huReferencia = newHuReferencia;
      huAlbaran = newHuAlbaran;
    }
    // Si un NPC real lo tiene ahora mismo entre manos, no se muestra quieto en su sitio (ver liveHandledHu).
    const libre = (p) => !(p.sku && liveHandledHu.has(p.sku));
    const cabRows = leido.cab.filter(libre);
    const playaRows = leido.playa.filter(libre);
    for (const [hu, m] of huMovedFrom) if (Date.now() - m.at > 5 * 60_000) huMovedFrom.delete(hu);

    // Posiciones a las que les cambio el calor/clase ABC (ver computeRotation) aunque el stock no.
    const changed = [...rotationChanged];
    rotationChanged.clear();
    for (const id of nuevas ? occupiedIds : []) {
      if (!newOcc.has(id)) {
        const p = byId.get(id);
        Object.assign(p, { status: 'free', sku: null, desc: null, client: null, qty: 0, lot: null, ref: null, rot: 0, abc: null });
        changed.push(p);
      }
    }
    for (const [id, data] of newOcc) {
      const p = byId.get(id);
      if (!p) continue;
      if (p.status === 'occupied' && p.sku === data.sku && p.desc === data.desc && p.qty === data.qty && p.lot === data.lot && p.client === data.client) continue;
      Object.assign(p, { status: 'occupied' }, data, rotationOf(data.desc));
      changed.push(p);
    }
    if (nuevas) occupiedIds = new Set(newOcc.keys());

    // Cabeceras y playas: no traen hueco propio, se reparten por orden estable (por `sku`, el hu del palet) dentro de cada zona.
    const pallets = [];
    const byHu = (a, b) => (a.sku ?? '').localeCompare(b.sku ?? '');

    const cabGroups = new Map();
    for (const c of cabRows) {
      const key = `${c.aisle}-${c.side}`;
      if (!cabGroups.has(key)) cabGroups.set(key, []);
      cabGroups.get(key).push(c);
    }
    for (const [key, group] of cabGroups) {
      const [aisle, side] = key.split('-');
      const buf = bufOf(Number(aisle), side);
      if (!buf) continue;
      group.sort(byHu);
      group.slice(0, buf.slots).forEach((c, slot) => {
        const { x, z } = bufferSlotXZ(buf, slot);
        pallets.push({ id: `cab-${buf.id}-${slot}`, kind: side === 'left' ? 'in' : 'out', where: buf.id, slot, x, z, label: c.desc ?? '', alta: true, sku: c.sku, desc: c.desc, client: c.client, qty: c.qty, lot: c.lot });
      });
    }

    // Playas: hueco a hueco (ver playaBoard). El stock dice QUE palets hay; el tablero recuerda en QUE hueco esta
    // cada uno (los que deja o coge un NPC, en el hueco donde lo hizo) y los nuevos se colocan por el lado que toca.
    const playaRowsById = new Map(); // playaId -> filas de stock
    for (const pl of playaRows) {
      if (!pl.sku || takenFromPlaya.has(pl.sku)) continue; // un NPC ya se lo llevo, el WMS aun no lo refleja
      if (!playaRowsById.has(pl.playa)) playaRowsById.set(pl.playa, []);
      playaRowsById.get(pl.playa).push(pl);
    }
    const now = Date.now();
    for (const playaId of new Set([...playaRowsById.keys(), ...playaBoard.playaIds()])) {
      const playa = playaById.get(playaId);
      if (!playa) continue;
      const items = playaRowsById.get(playaId) ?? [];
      playaBoard.sync(playaId, items.map((r) => ({ hu: r.sku, kind: r.kind })), now);
      const bySku = new Map(items.map((r) => [r.sku, r]));
      for (const { slot, token, kind, level = 0 } of [...playaBoard.view(playaId), ...playaBoard.stacked(playaId)]) {
        const pl = bySku.get(token);
        const { x, z } = slotXZ(playa, slot);
        pallets.push({
          id: level > 0 ? `pla-${playa.id}-${slot}-L${level}` : `pla-${playa.id}-${slot}`,
          kind,
          where: playa.id,
          slot,
          level,
          x,
          z,
          label: pl?.desc ?? '',
          alta: true,
          sku: pl?.sku ?? (playaBoard.isGhost(token) ? null : token),
          desc: pl?.desc ?? null,
          client: pl?.client ?? null,
          qty: pl?.qty ?? 0,
          lot: pl?.lot ?? null,
        });
      }
    }
    for (const [hu, at] of takenFromPlaya) if (!huUbicacion.has(hu) || now - at > 30 * 60_000) takenFromPlaya.delete(hu);

    const countBy = (kind) => pallets.filter((p) => p.kind === kind).length;
    // Si los palets son los mismos que en el sondeo anterior se reutiliza la MISMA lista: asi el stream sabe que no
    // tiene que volver a mandarlos (ver streamController) y el navegador no los redibuja.
    const firma = pallets.map((p) => `${p.id}:${p.sku}:${p.kind}`).join('|');
    entities = { workers: [], trucks: [], pallets: firma === palletsFirma ? entities.pallets : pallets };
    palletsFirma = firma;
    ops = {
      trucksDocked: 0,
      trucksWaiting: 0,
      palletsReception: countBy('rec'),
      palletsDispatch: countBy('des'),
      bufferIn: countBy('in'),
      bufferOut: countBy('out'),
    };

    return changed;
  }

  // --- movimientos reales en vivo (log de LUX mobile + p_visorMovimiento): ver watcher/movementWatcher.js ---
  const { stepWorker, forkOf, lateralOf } = createTaskEngine(nav);
  const MOUTH = front.rackZ0 - 0.75;
  // Una cola POR PASILLO: cada pasillo tiene su propia trilateral real y nunca sale de el (ver mas abajo), asi
  // que un movimiento de un pasillo nunca puede ir a la cola de otro ni hacer que una trilateral "viaje" entre
  // pasillos por culpa de dos operarios distintos trabajando a la vez en sitios distintos.
  const trilateralQueueByAisle = new Map(Array.from({ length: aisles }, (_, a) => [a, []]));
  // Pool de transpaletas reales: un usuario real nunca puede estar en dos sitios a la vez, asi que sus
  // movimientos van siempre al MISMO hueco del pool (sticky), nunca a dos a la vez por repartirse por turno
  // entre las dos que hubiera libres. El hueco se libera (para otro usuario) en cuanto se queda sin trabajo
  // pendiente -- ver transpaletaSlotFor/makeTranspaletaTask.
  // --- operarios: UN muñeco por usuario real (transpaleta o a pie), que se crea con su primer evento, enlaza cada
  // trabajo desde donde acabo el anterior y se va a casa tras IDLE_LEAVE_MS sin eventos. No hay un numero fijo.
  const transpaletaQueues = [];
  const slotOnFoot = [];
  const slotWorkers = []; // hueco -> NPC (ver crearOperario)
  const transpaletaSlotByUsuario = new Map(); // usuario -> hueco, hasta que se va a casa o se sube a una trilateral
  const puestoDeUsuario = new Map(); // usuario -> 'trilateral' | 'transpaleta': que esta usando segun su ultimo evento
  const ultimaPosicion = new Map(); // usuario -> donde se le vio por ultima vez, para seguir desde ahi
  const SIN_USUARIO = '?';

  function crearOperario() {
    const slot = transpaletaQueues.length;
    transpaletaQueues.push([]);
    slotOnFoot.push(false);
    const w = mkWorker(`LIVE-P${slot + 1}`, 'Transpaleta (movimiento real)', 'liveMove', front.salida.x, front.salida.z, 3.4, makeTranspaletaTask(slot));
    slotWorkers.push(w);
    liveWorkers.push(w);
    return slot;
  }

  /** Hueco del operario `usuario`; si no esta en pantalla, entra por la puerta de personal (salvo que venga de una trilateral). */
  function transpaletaSlotFor(usuario = SIN_USUARIO) {
    const key = usuario ?? SIN_USUARIO;
    puestoDeUsuario.set(key, 'transpaleta');
    bajarDeTrilateral(key);
    let slot = transpaletaSlotByUsuario.get(key);
    if (slot === undefined) {
      const libre = slotWorkers.findIndex((w, i) => !w.hasWorked && !w.leg && w.legs.length === 0 && transpaletaQueues[i].length === 0 && ![...transpaletaSlotByUsuario.values()].includes(i));
      slot = libre !== -1 ? libre : crearOperario();
      transpaletaSlotByUsuario.set(key, slot);
      const p = ultimaPosicion.get(key) ?? front.salida;
      Object.assign(slotWorkers[slot], { x: p.x, z: p.z, liveUser: usuario, carrying: false, idleAction: null });
    }
    const w = slotWorkers[slot];
    w.lastEventAt = Date.now();
    // Se estaba yendo a casa y vuelve a tener trabajo: se da la vuelta.
    if (w.leaving) {
      Object.assign(w, { legs: [], leg: null, path: [], arrived: false, wait: 0, leaving: false });
      if (w.onFoot) slotOnFoot[slot] = true;
    }
    return slot;
  }

  function enqueueTranspaleta(usuario, job) {
    const slot = transpaletaSlotFor(usuario);
    // Si esta (o va a quedar, por lo que ya tiene en cola) a pie, antes tiene que volver a por su transpaleta.
    if (slotOnFoot[slot]) {
      transpaletaQueues[slot].push({ remount: true, usuario });
      slotOnFoot[slot] = false;
    }
    transpaletaQueues[slot].push(job);
  }
  function enqueueRecepcion(usuario, recepcion) {
    const slot = transpaletaSlotFor(usuario);
    transpaletaQueues[slot].push({ recepcion, usuario });
    slotOnFoot[slot] = true;
  }

  /** El operario deja de verse (llego a casa, o se ha subido a una trilateral) y su muñeco queda libre. */
  function retirarOperario(slot) {
    const w = slotWorkers[slot];
    for (const [usuario, s] of transpaletaSlotByUsuario) {
      if (s !== slot) continue;
      transpaletaSlotByUsuario.delete(usuario);
      recepcionByUser.delete(usuario);
    }
    slotOnFoot[slot] = false;
    Object.assign(w, { hasWorked: false, leaving: false, liveUser: null, idleAction: null, carrying: false, legs: [], leg: null, path: [], arrived: false, wait: 0, parked: null, onFoot: false, role: 'liveMove', speed: 3.4 });
  }

  /** El conductor de una trilateral parada se baja y sale andando hacia casa. */
  function conductorACasa(usuario, aisle) {
    trilateralAisleByUser.delete(usuario);
    ultimaPosicion.set(usuario, { x: aisleX(aisle), z: CORRIDOR_Z });
    const slot = transpaletaSlotFor(usuario);
    Object.assign(slotWorkers[slot], { hasWorked: true, onFoot: true, role: 'receiver', speed: 1.4, lastEventAt: 0 });
  }

  /** El usuario ha dejado la trilateral (su evento es de transpaleta o a pie): la maquina se queda sin conductor. */
  function bajarDeTrilateral(usuario) {
    const aisle = trilateralAisleByUser.get(usuario);
    if (aisle === undefined) return;
    const t = liveWorkers.find((x) => x.id === `LIVE-T${aisle + 1}`);
    if (t?.liveUser !== usuario) return;
    ultimaPosicion.set(usuario, { x: aisleX(aisle), z: CORRIDOR_Z });
    t.liveUser = null;
    trilateralAisleByUser.delete(usuario);
  }
  // HU que un NPC real tiene entre manos (desde que se encola el movimiento hasta que lo deja en su destino):
  // mientras tanto no se muestra como palet estatico de cabecera/playa, para no verlo dos veces a la vez
  // (quieto en el sitio de origen Y en las horquillas del NPC).
  const liveHandledHu = new Set();

  const classifyLiveLoc = (code) => classifyLiveLocation(code, aisles) ?? classifyZona(code);

  // Solo lo usan movimientos de TRANSPALETA (puerta externa, o cualquier combinacion que no sea rack<->cab:
  // ver handleResolvedMove) -- nunca el de la trilateral, que calcula su propio punto dentro del pasillo. Una
  // transpaleta no puede entrar al pasillo (es zona exclusiva de la trilateral, bloqueada en la navegacion):
  // si la ubicacion real es un rack, el punto de verdad es la boca de ESE pasillo, no la bahia exacta (que
  // ademas suele quedar demasiado lejos para que la rejilla de navegacion encuentre una celda libre cerca, y
  // sin eso el NPC se iba en linea recta -atravesando estanterias- en vez de rodear por el pasillo central).
  function pointFor(loc, picking) {
    if (loc.type === 'rack') return { x: aisleX(loc.aisle), z: front.rackZ0 - 1.2 };
    if (loc.type === 'cab') {
      const buf = bufOf(loc.aisle, loc.side);
      if (!buf) return null;
      return bufferSlotXZ(buf, Math.max(0, Math.min(buf.slots - 1, loc.slot ?? 0)));
    }
    if (loc.type === 'mesa') {
      const m = front.zones.find((z) => z.id === `MC${loc.mesa}`);
      return m ? { ...m.fuera } : null;
    }
    if (loc.type === 'colmena') {
      const c = front.zones.find((z) => z.id === 'COLMENAS');
      return c ? { x: c.x + c.w + 0.8, z: c.z + c.d * loc.t } : null;
    }
    return null; // playa: ver playaEndpoint
  }

  /**
   * Hueco de una playa donde un NPC coge (`picking`) o deja un palet, reservado ya en el tablero (ver playaBoard):
   * entrada (E) por el lado de las estanterias y salida (S) por el del muelle. `done` se llama cuando el NPC lo coge
   * o lo deja de verdad (hasta entonces el palet sigue en su hueco, o aun no se ve en el de destino).
   */
  function playaEndpoint(playa, kind, picking, token) {
    const cap = slotCount(playa);
    const fallback = kind === 'rec' ? cap - 1 : 0;
    if (picking) {
      const r = playaBoard.reservePick(playa.id, kind, token);
      return {
        point: slotXZ(playa, r?.slot ?? fallback),
        done: () => {
          if (!r) return;
          playaBoard.picked(playa.id, r.slot);
          if (!playaBoard.isGhost(r.token)) takenFromPlaya.set(r.token, Date.now());
        },
      };
    }
    const t = token ?? playaBoard.newGhost();
    const slot = playaBoard.reserveDrop(playa.id, t, kind);
    return {
      point: slotXZ(playa, slot ?? fallback),
      done: () => {
        if (slot !== null) playaBoard.placed(playa.id, slot);
        takenFromPlaya.delete(t);
      },
    };
  }

  /** Punto (y aviso al terminar) de un extremo de un movimiento de transpaleta: rack/cabecera o hueco de playa. */
  function endpointFor(loc, picking, hu) {
    if (loc.type !== 'playa') return { point: pointFor(loc, picking), done: null };
    const playa = playaById.get(loc.playa);
    return playa ? playaEndpoint(playa, loc.kind, picking, hu ?? null) : { point: null, done: null };
  }

  /**
   * Un movimiento resuelto (ver movementWatcher) hace que un NPC real haga ese trayecto exacto:
   *  - cabecera <-> estanteria: trilateral.
   *  - cabecera <-> playa (entrada o salida), o cualquier combinacion con un extremo fuera de este almacen
   *    (ni 602, ni CAB2, ni E2xx/S2xx):
   *    transpaleta. El extremo "de fuera" se sustituye por una puerta externa: la del bloque 3 (front.externalDoor2)
   *    si la parte que si es de la nave esta en ese bloque, y la del bloque 1 (front.externalDoor) si no.
   *    El bulto aparece ahi si el origen es de fuera, o el operario lo lleva ahi y desaparece si el destino lo es.
   *  Movimientos con los dos extremos fuera de este almacen se ignoran (no hay nada que animar aqui).
   */
  function handleResolvedMove(mov) {
    const origLoc = classifyLiveLoc(mov.origen);
    const destLoc = classifyLiveLoc(mov.destino);
    if (!origLoc && !destLoc) {
      console.log(`[lux] movimiento ${mov.identificador} fuera de este almacen (${mov.origen} -> ${mov.destino}), se ignora`);
      return;
    }
    if (destLoc?.type === 'mesa' && mov.hu) huMesa.set(mov.hu, destLoc.mesa);
    if (destLoc?.type === 'mesa' && mov.usuario) mesaDeUsuario.set(mov.usuario, destLoc.mesa);
    // De una mesa a expedicion lo lleva la persona de la mesa, no una transpaleta.
    if (origLoc?.type === 'mesa' && classifyZona(mov.destino)?.type === 'playa' && mov.hu) {
      terminarExpedicion(origLoc.mesa, mov.hu, mov.destino, mov.referencia ?? '');
      return;
    }
    const label = mov.referencia || mov.hu || mov.identificador;
    const who = mov.usuario ? ` [${mov.usuario}]` : '';
    if (mov.hu) liveHandledHu.add(mov.hu);

    if (origLoc && destLoc) {
      const isRackCab = (origLoc.type === 'rack' && destLoc.type === 'cab') || (origLoc.type === 'cab' && destLoc.type === 'rack');
      console.log(`[lux] movimiento ${mov.identificador}${who} (${isRackCab ? 'trilateral' : 'transpaleta'}): ${mov.origen} -> ${mov.destino} (${label})`);
      if (isRackCab) {
        const rackLoc = origLoc.type === 'rack' ? origLoc : destLoc;
        claimTrilateralUser(mov.usuario, rackLoc.aisle);
        trilateralQueueByAisle.get(rackLoc.aisle)?.push({ from: origLoc, to: destLoc, label, usuario: mov.usuario, hu: mov.hu });
      } else {
        const from = endpointFor(origLoc, true, mov.hu);
        const to = endpointFor(destLoc, false, mov.hu);
        enqueueTranspaleta(mov.usuario, { fromPoint: from.point, toPoint: to.point, onPicked: from.done, onDropped: to.done, label, usuario: mov.usuario, hu: mov.hu });
      }
      return;
    }
    // La puerta externa a usar depende de la parte que SI es de la nave: si esta en el bloque 3 sale/entra por su lado.
    const inside = origLoc ?? destLoc;
    const inBlock3 = inside.type === 'playa' ? inside.playa.startsWith('3') : inside.aisle >= BLOCK_AISLES;
    const door = inBlock3 ? front.externalDoor2 : front.externalDoor;
    console.log(`[lux] movimiento ${mov.identificador}${who} (puerta externa${door === front.externalDoor2 ? ' bloque 3' : ''}): ${mov.origen} -> ${mov.destino} (${label})`);
    if (origLoc) {
      const from = endpointFor(origLoc, true, mov.hu);
      enqueueTranspaleta(mov.usuario, { fromPoint: from.point, toPoint: door, onPicked: from.done, label, usuario: mov.usuario, hu: mov.hu });
    } else {
      const to = endpointFor(destLoc, false, mov.hu);
      enqueueTranspaleta(mov.usuario, { fromPoint: door, toPoint: to.point, onDropped: to.done, label, usuario: mov.usuario, hu: mov.hu });
    }
  }

  /**
   * "Traer" reconstruido desde el log de LUX (ver createTraedorTracker): el log trae el palet escaneado y el
   * destino, y el origen sale del stock en memoria. Si el palet no esta en ninguna ubicacion de este visor, el
   * origen queda vacio y entra por la puerta externa, igual que cualquier movimiento desde fuera. Devuelve true
   * (el movimiento ya esta animado: no hace falta preguntar a p_visorMovimiento).
   */
  function handleTraedorMove(mov) {
    let hu = mov.hu;
    // Algunos lectores dan el SSCC con su prefijo GS1 "00" delante (20 digitos); en el stock va sin el.
    if (!ubicacionDe(hu) && /^00\d{18}$/.test(hu) && ubicacionDe(hu.slice(2))) hu = hu.slice(2);
    const destino = String(mov.destino).toUpperCase();
    let origen = ubicacionDe(hu) ?? '';
    // Si el stock ya refleja el movimiento (el palet ya figura en su destino), el origen es de donde venia.
    if (origen && origen === destino) origen = huMovedFrom.get(hu)?.from ?? '';
    // Una transpaleta no saca palets de la estanteria: si el stock aun lo tiene en un hueco de rack, es que la
    // trilateral acaba de bajarlo a la cabecera de salida de esa calle (segunda letra de la pareja de caras).
    if (/^60[23][A-Z]/.test(origen)) origen = exitCabeceraOf(origen);
    handleResolvedMove({ identificador: mov.identificador, usuario: mov.usuario, hu, origen, destino, qty: mov.qty, referencia: null, propietario: null, codigo: null });
    return true;
  }

  /** Transpaleta FIJA de un hueco del pool (ver transpaletaSlotFor): solo atiende los movimientos del usuario
   *  real que tiene asignado ahora mismo ese hueco. */
  function makeTranspaletaTask(slot) {
    return function transpaletaTask(w) {
      const queue = transpaletaQueues[slot];
      const job = queue.shift();
      if (!job) {
        if (w.liveUser) ultimaPosicion.set(w.liveUser, { x: w.x, z: w.z });
        // Ha pasado a una trilateral: ya no esta aqui.
        if (puestoDeUsuario.get(w.liveUser ?? SIN_USUARIO) === 'trilateral' || (!w.hasWorked && !w.leg)) {
          retirarOperario(slot);
          return null;
        }
        return leaveIfIdle(w, slot);
      }
      const legs = job.recepcion ? recepcionLegs(w, job, slot, queue) : job.remount ? remountLegs(w, job) : transpaletaLegsFor(w, job);
      if (legs) Object.assign(w, { hasWorked: true, idleSince: null });
      return legs;
    };
  }

  // Quien lleva IDLE_LEAVE_MS sin eventos se va a casa: aparca la transpaleta, sale andando por la entrada de
  // oficinas y deja de verse. La trilateral vuelve a su cabecera.
  const IDLE_LEAVE_MS = 5 * 60_000;
  function idleMs(w) {
    if (!w.idleSince) w.idleSince = Date.now();
    return Date.now() - w.idleSince;
  }
  function leaveIfIdle(w, slot = null) {
    const quieto = slot !== null ? Date.now() - (w.lastEventAt ?? 0) : idleMs(w);
    if (!w.hasWorked || w.leaving || quieto < IDLE_LEAVE_MS) return null;
    w.leaving = true;
    const who = w.liveUser ? ` [${w.liveUser}]` : '';
    const gone = () => {
      if (slot !== null) {
        ultimaPosicion.delete(w.liveUser);
        retirarOperario(slot);
      } else {
        Object.assign(w, { hasWorked: false, leaving: false, idleSince: null, idleAction: null, carrying: false });
      }
    };
    const aCasa = { label: `esperando tarea${who}`, points: [{ nav: true, ...front.salida }], onEnd: gone };
    if (slot === null || w.onFoot) return [aCasa];
    return [{ label: `Aparcando para irse a casa${who}`, points: [], onEnd: () => parkTranspaleta(w) }, aCasa];
  }

  // --- recepcion a pie: el operario aparca su transpaleta junto a la mini-playa 210B y va andando a la playa ---
  const recepcionByUser = new Map(); // usuario -> { albaran, playaId }
  const lastRecepcionHu = new Map(); // usuario -> ultimo HU escaneado en la recepcion (paso HU)
  const parkingRef = front.pillarSlots.find((p) => p.id === '210B');
  /** Plaza de aparcamiento de la transpaleta de un hueco del pool: en fila junto a la 210B, hacia el muelle. */
  function parkingSpot(slot) {
    const x = parkingRef ? parkingRef.x + parkingRef.w / 2 : front.externalDoor.x;
    const z0 = parkingRef ? parkingRef.z - 1.3 : front.externalDoor.z;
    return { x: x + Math.floor(slot / 3) * 0.95, z: z0 - (slot % 3) * 2.35 };
  }
  function parkTranspaleta(w) {
    Object.assign(w, { parked: { x: w.x, z: w.z, heading: w.heading }, onFoot: true, role: 'receiver', speed: 1.4, carrying: false });
  }
  function unparkTranspaleta(w) {
    const p = w.parked;
    Object.assign(w, { x: p.x, z: p.z, heading: p.heading, parked: null, onFoot: false, role: 'liveMove', speed: 3.4, idleAction: null });
  }

  /** Playa que se esta recepcionando: la del HU recien dado de alta, la ultima conocida, o la unica descarga atracada. */
  function recepcionPlaya(usuario, hu) {
    const st = recepcionByUser.get(usuario) ?? {};
    if (hu) {
      const where = playaBoard.locate(hu);
      if (where) {
        st.playaId = where.playaId;
        recepcionByUser.set(usuario, st);
        return { playa: playaById.get(where.playaId), slot: where.slot };
      }
      const pid = /^[SE]([123]\d\d[AB]?)/.exec(huUbicacion.get(hu) ?? '')?.[1];
      if (pid && playaById.has(pid)) {
        st.playaId = pid;
        recepcionByUser.set(usuario, st);
        return { playa: playaById.get(pid), slot: null };
      }
    }
    if (st.playaId) return { playa: playaById.get(st.playaId), slot: null };
    const docked = [...realTrucks.values()].filter((t) => t.state === 'docked' && t.kind === 'descarga');
    const playa = docked.length === 1 ? front.playas.find((p) => p.dock === docked[0].dock) : null;
    return { playa: playa ?? null, slot: null };
  }

  function recepcionLegs(w, job, slot, queue) {
    const { albaran, hu, notBefore, tipo, mesa } = job.recepcion;
    const who = job.usuario ? ` [${job.usuario}]` : '';
    if (tipo === 'consolidacion') {
      const label = `Consolidando en MC ${mesa}${who}`;
      w.liveUser = job.usuario ?? null;
      w.idleAction = label;
      const legs = w.onFoot ? [] : [{ label: `Aparcando para consolidar${who}`, points: [], onEnd: () => parkTranspaleta(w) }];
      const { punto, mirando } = puestoMesa(mesa);
      legs.push({ label, points: [{ nav: true, ...punto }], onArrive: () => { w.heading = mirando; } });
      return legs;
    }
    // LUX solo da un id interno de la recepcion (p.ej. 19423): el albaran real es el del stock del HU recien dado de alta.
    const stRec = recepcionByUser.get(job.usuario);
    const real = (hu && huAlbaran.get(hu)) || stRec?.albaranReal || null;
    if (real && stRec && stRec.albaranReal !== real) stRec.albaranReal = real;
    const preparacion = job.recepcion.tipo === 'preparacion';
    const label = preparacion ? `Preparando pedido ${real ?? albaran}${who}` : `Recepcionando albarán ${real ?? albaran}${who}`;
    w.liveUser = job.usuario ?? null;
    w.idleAction = label;
    // Un palet recien dado de alta tarda un momento en aparecer en su playa en el stock: se espera a verlo ahi.
    if (hu && Date.now() < notBefore) {
      queue.unshift(job);
      return [{ label, points: [], wait: 0.5 }];
    }
    const { playa, slot: palletSlot } = recepcionPlaya(job.usuario, hu);
    let target = null;
    if (playa && palletSlot !== null) target = { x: playa.x + playa.w + 0.7, z: slotXZ(playa, palletSlot).z }; // junto a ese palet
    else if (playa) target = { x: playa.x + playa.w / 2, z: playa.z + playa.d + 1.2 }; // delante de la playa
    const legs = [];
    if (!w.onFoot) legs.push({ label: `Aparcando la transpaleta para ${preparacion ? 'preparar el pedido' : 'recepcionar'}${who}`, points: [{ nav: true, ...parkingSpot(slot) }], onEnd: () => parkTranspaleta(w) });
    legs.push({ label, points: target ? [{ nav: true, ...target }] : [], wait: hu ? 1.2 : 0 });
    return legs;
  }

  function remountLegs(w, job) {
    if (!w.onFoot || !w.parked) {
      // A pie sin transpaleta aparcada (era conductor de trilateral): coge una donde esta.
      if (w.onFoot) Object.assign(w, { onFoot: false, role: 'liveMove', speed: 3.4, idleAction: null });
      return null;
    }
    const who = job.usuario ? ` [${job.usuario}]` : '';
    w.idleAction = null;
    return [{ label: `Volviendo a la transpaleta${who}`, points: [{ nav: true, x: w.parked.x, z: w.parked.z }], onEnd: () => unparkTranspaleta(w) }];
  }

  /**
   * Albaran real de un HU que acaba de recibirse: stockSGADet lo tiene pero `huAlbaran` solo carga las zonas de la
   * nave (602/CAB2/S2/E2), asi que un HU aun en RECEPCION_BLOQUE_* (p.ej. WH0125841) no esta ahi: se pregunta directo.
   */
  function lookupAlbaranReal(usuario, hu) {
    if (!pool || !hu || huAlbaran.has(hu)) return;
    pool
      .request()
      .input('hu', hu)
      .query(`SELECT TOP 1 albaran FROM dbo.stockSGADet WHERE hu = @hu AND albaran IS NOT NULL AND albaran <> ''`)
      .then((r) => {
        const real = String(r.recordset[0]?.albaran ?? '').trim();
        const st = recepcionByUser.get(usuario);
        if (real && st) st.albaranReal = real;
      })
      .catch(() => {});
  }

  /**
   * Consolidando en una mesa (ver parseConsolidacionStep): el log no dice cual, es la del contenedor que se mira o la
   * ultima a la que ese usuario llevo algo. El operario aparca donde esta y va a pie a la mesa.
   */
  function handleConsolidacion({ usuario, contenedor }) {
    const enStock = classifyZona(stockUbicacionOf(contenedor).ubic);
    const mesa = (enStock?.type === 'mesa' ? enStock.mesa : undefined) ?? huMesa.get(contenedor) ?? mesaDeUsuario.get(usuario);
    if (!mesa) return;
    const slot = transpaletaSlotFor(usuario); // cuenta como evento: no se va a casa mientras consolida
    const w = slotWorkers[slot];
    if (w.consolidando === mesa && slotOnFoot[slot]) return; // ya esta (o va) alli
    w.consolidando = mesa;
    console.log(`[lux] ${usuario} consolida en la mesa MC ${mesa}`);
    enqueueRecepcion(usuario, { tipo: 'consolidacion', mesa });
  }

  /** Pedido que se prepara en su playa (ver parsePreparacionStep): el operario va a pie junto al contenedor. */
  const preparando = new Map(); // usuario -> playa donde ya esta preparando
  function handlePreparacion({ usuario, estado, hu: code }) {
    const { hu, ubic } = stockUbicacionOf(code);
    // Cierre de un pedido de una mesa MC. Si el stock ya lo tiene en su agencia, la persona de la mesa lo lleva ya; si
    // sigue en la mesa, aun no se sabe a que agencia va: sale cuando el stock lo mueva (ver detectarExpedicion).
    const origen = classifyZona(ubic);
    const mesa = origen?.type === 'mesa' ? origen.mesa : huMesa.get(hu ?? code);
    if (estado === 'CERRAR' && mesa) {
      if (origen?.type === 'playa' && EXPEDICIONES.includes(origen.playa)) terminarExpedicion(mesa, hu, ubic, huAlbaran.get(hu) ?? '');
      else huMesa.set(hu ?? code, mesa);
      return;
    }
    const playaId = /^[SE](\d{3}[AB]?)/.exec(ubic)?.[1];
    if (!hu || !playaById.has(playaId)) return; // contenedor que no esta en una playa dibujada
    const slot = transpaletaSlotByUsuario.get(usuario);
    if (preparando.get(usuario) === playaId && slot !== undefined && slotOnFoot[slot]) return; // ya esta ahi
    preparando.set(usuario, playaId);
    console.log(`[lux] ${usuario} prepara pedido en la playa ${playaId} (${hu})`);
    enqueueRecepcion(usuario, { tipo: 'preparacion', albaran: huAlbaran.get(hu) ?? '', hu, notBefore: 0 });
  }

  /** Paso de recepcion del log de LUX (ver parseRecepcionStep). */
  function handleRecepcion(s) {
    if (!s.usuario) return;
    if (s.kind === 'preparacion') {
      handlePreparacion(s);
      return;
    }
    if (s.kind === 'consolidacion') {
      handleConsolidacion(s);
      return;
    }
    if (s.hu && s.kind !== 'inicio') lookupAlbaranReal(s.usuario, s.hu);
    const st = recepcionByUser.get(s.usuario);
    const slot = transpaletaSlotByUsuario.get(s.usuario);
    if (s.kind === 'inicio') {
      // El operario entra muchas veces al mismo albaran desde el listado: solo cuenta si cambia o si no estaba ya a pie.
      if (st?.albaran === s.albaran && slot !== undefined && slotOnFoot[slot]) return;
      recepcionByUser.set(s.usuario, { albaran: s.albaran, playaId: st?.albaran === s.albaran ? st.playaId : null, albaranReal: st?.albaran === s.albaran ? st.albaranReal : null });
      console.log(`[lux] ${s.usuario} empieza a recepcionar el albaran ${s.albaran}`);
      enqueueRecepcion(s.usuario, { albaran: s.albaran, hu: null });
      return;
    }
    if (s.kind === 'hu') {
      // Escaneo del palet: se recuerda para el MOVIMIENTO (en un HU nuevo este trae la cantidad, no el HU).
      if (s.hu) lastRecepcionHu.set(s.usuario, s.hu);
      return;
    }
    if (st?.albaran !== s.albaran) recepcionByUser.set(s.usuario, { albaran: s.albaran, playaId: null });
    // En el MOVIMIENTO @valor es el HU, o la cantidad si el HU era nuevo: entonces vale el ultimo HU escaneado.
    const huLike = (v) => /^(00)?\d{15,18}$/.test(v ?? '');
    const raw = huLike(s.hu) ? s.hu : (lastRecepcionHu.get(s.usuario) ?? s.hu);
    lastRecepcionHu.delete(s.usuario);
    // Algunos lectores dan el HU con el prefijo GS1 "00" (20 digitos); en el stock va sin el.
    const hu = raw && /^00\d{18}$/.test(raw) ? raw.slice(2) : raw;
    lookupAlbaranReal(s.usuario, hu);
    enqueueRecepcion(s.usuario, { albaran: s.albaran, hu, notBefore: Date.now() + 2500 });
  }

  function transpaletaLegsFor(w, job) {
    if (!job.fromPoint || !job.toPoint) {
      if (job.hu) liveHandledHu.delete(job.hu); // destino/origen sin resolver: no se va a animar, no se deja marcado para siempre
      return null;
    }
    const { fromPoint, toPoint, label, usuario, hu, onPicked, onDropped } = job;
    const who = usuario ? ` [${usuario}]` : '';
    return [
      { label: `Recogiendo ${label}${who}`, kind: 'pick', standoff: 1.45, backoff: 2.4, points: [{ nav: true, ...fromPoint }], wait: WORK, onEnd: () => { w.carrying = true; onPicked?.(); } },
      { label: `Llevando ${label}${who}`, kind: 'drop', standoff: 1.45, backoff: 2.4, points: [{ nav: true, ...toPoint }], wait: WORK, onEnd: () => { w.carrying = false; if (hu) liveHandledHu.delete(hu); onDropped?.(); } },
    ];
  }

  /**
   * Trilateral FIJA de un pasillo (ver trilateralQueueByAisle): nunca sale de el, igual que la maquina real.
   * Entra en su propio pasillo (fuera del nav, igual que el resto de fuentes) a buscar/guardar en la cabecera.
   */
  function makeTrilateralTask(aisleIdx) {
    return function trilateralTask(w) {
      const legs = trilateralJobLegs(aisleIdx, w);
      if (legs) w.idleSince = null;
      else if (idleMs(w) >= IDLE_LEAVE_MS) {
        if (Math.abs(w.z - MOUTH) > 0.5) {
          return [{ label: 'Volviendo a la cabecera', fork: 0.35, points: [{ x: aisleX(aisleIdx), z: MOUTH, rev: MOUTH < w.z }], onEnd: () => { w.carrying = false; } }];
        }
        if (w.liveUser) conductorACasa(w.liveUser, aisleIdx);
        w.liveUser = null;
        w.idleSince = null;
      }
      return legs;
    };
  }

  function trilateralJobLegs(aisleIdx, w) {
      const queue = trilateralQueueByAisle.get(aisleIdx);
      const job = queue?.shift();
      if (!job) return null;
      if (job.action) {
        w.liveUser = job.action.usuario ?? null;
        return trilateralActionLegs(job.action, w); // paso a paso, en vivo (ver trilateralDriver)
      }
      const { from, to, label, usuario, hu } = job;
      w.liveUser = usuario ?? null;
      const who = usuario ? ` [${usuario}]` : '';
      const rackLoc = from.type === 'rack' ? from : to;
      const cabLoc = from.type === 'rack' ? to : from;
      const x = aisleX(rackLoc.aisle);
      const fy = rackLoc.level * LEVEL_H + 0.07;
      const bz = bayZ(rackLoc.bay);
      const rackLateral = rackLoc.side === 0 ? -1 : 1;
      const cabLateral = cabLoc.side === 'left' ? 1 : -1;
      if (from.type === 'rack') {
        return [
          { label: `Hacia ${label}${who}`, fork: fy, points: [{ x, z: bz, rev: bz < w.z }] },
          { label: `Sacando ${label}${who}`, kind: 'pick', fork: fy, lateral: rackLateral, points: [], wait: WORK, onEnd: () => { w.carrying = true; } },
          { label: 'Hacia la entrada del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: true }] },
          { label: `Dejando ${label}${who} en cabecera`, kind: 'drop', fork: 0.35, lateral: cabLateral, points: [], wait: WORK, onEnd: () => { w.carrying = false; if (hu) liveHandledHu.delete(hu); } },
        ];
      }
      return [
        { label: 'Hacia la entrada del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: MOUTH < w.z }] },
        { label: `Tomando ${label}${who} de cabecera`, kind: 'pick', fork: 0.35, lateral: cabLateral, points: [], wait: WORK, onEnd: () => { w.carrying = true; } },
        { label: `Subiendo a ${label}${who}`, fork: fy, points: [{ x, z: bz }] },
        { label: `Guardando ${label}${who}`, kind: 'drop', fork: fy, lateral: rackLateral, points: [], wait: WORK, onEnd: () => { w.carrying = false; if (hu) liveHandledHu.delete(hu); } },
        // Vuelve a la entrada del pasillo en vacio: sin esto se quedaba parada junto al hueco si no le llegaba otro trabajo.
        { label: 'Volviendo a la entrada del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: MOUTH < bz }] },
      ];
  }

  /** Tramos de animacion de una accion de la trilateral generada paso a paso desde el log (trilateralDriver). */
  function trilateralActionLegs(a, w) {
    const who = a.usuario ? ` [${a.usuario}]` : '';
    const x = aisleX(a.aisle);
    const fy = (a.level ?? 0) * LEVEL_H + 0.07;
    const rackLateral = a.side === 0 ? -1 : 1;
    const cabLateral = a.side === 'left' ? 1 : -1;
    const toMouth = (label, onEnd) => ({ label, fork: 0.35, points: [{ x, z: MOUTH, rev: MOUTH < w.z }], onEnd });
    switch (a.type) {
      case 'goBay': {
        const bz = bayZ(a.bay);
        return [{ label: `${a.label}${who}`, fork: fy, points: [{ x, z: bz, rev: bz < w.z }] }];
      }
      case 'pickRack':
        return [{ label: `Cogiendo${a.qty ? ` ${a.qty} uds` : ''} de ${a.ubic}${who}`, kind: 'pick', fork: fy, lateral: rackLateral, points: [], wait: WORK, onEnd: () => { w.carrying = true; } }];
      case 'goMouth':
        return [toMouth(`${a.label}${who}`)];
      case 'dropCab':
        return [{ label: `Dejando en ${a.cab}${who}`, kind: 'drop', fork: 0.35, lateral: cabLateral, points: [], wait: WORK, onEnd: () => { w.carrying = false; } }];
      case 'pickCab':
        // Mientras la trilateral lo lleva, el palet no se ve tambien quieto en la cabecera (ver liveHandledHu).
        if (a.hu) liveHandledHu.add(a.hu);
        w.liveHu = a.hu ?? null;
        return [
          toMouth(`Hacia la cabecera${who}`),
          { label: `Cogiendo ${a.hu ?? 'palet'} de cabecera${who}`, kind: 'pick', fork: 0.35, lateral: cabLateral, points: [], wait: WORK, onEnd: () => { w.carrying = true; } },
        ];
      case 'dropRack':
        return [{ label: `Ubicando en ${a.ubic}${who}`, kind: 'drop', fork: fy, lateral: rackLateral, points: [], wait: WORK, onEnd: () => { w.carrying = false; w.liveHu = null; if (a.hu) liveHandledHu.delete(a.hu); } }];
      case 'abort':
        return [toMouth(`${a.label ?? 'Tarea cancelada, volviendo a la entrada'}${who}`, () => { w.carrying = false; w.liveHu = null; if (a.hu) liveHandledHu.delete(a.hu); })];
      default:
        return null;
    }
  }

  /** Ubicacion de rack de un codigo 602... o de un HU que este ahora en estanteria (el operario de picking suele escanear el HU). */
  function resolveRackLoc(valor) {
    if (/^\d{15}$/.test(valor)) {
      const p = positions.find((x) => x.sku === valor);
      return p ? { aisle: p.aisle, side: p.side, bay: p.bay, level: p.level, ubic: p.ubic } : null;
    }
    // El operario puede escanear el HU del palet en vez de la ubicacion (a veces con el prefijo GS1 "00"): se busca donde esta en el stock.
    if (/^(00)?\d{18}$/.test(valor)) {
      const hu = valor.length === 20 ? valor.slice(2) : valor;
      const ubic = huUbicacion.get(hu);
      if (!ubic) return null;
      valor = ubic;
    }
    const loc = classifyLiveLoc(valor);
    if (loc?.type !== 'rack' || loc.bay < 0 || loc.bay >= bays || loc.level < 0 || loc.level >= levels) return null;
    return { aisle: loc.aisle, side: loc.side, bay: loc.bay, level: loc.level, ubic: valor };
  }

  const trilateralDriver = createTrilateralDriver({
    resolveRack: resolveRackLoc,
    resolveCab: (valor) => {
      const loc = classifyLiveLoc(valor);
      return loc?.type === 'cab' ? { aisle: loc.aisle, side: loc.side } : null;
    },
    act: (action) => pushTrilateralAction(action),
  });

  /** Encola una accion en la trilateral de su calle. `claim` = el operario pasa a estar en esa calle (ver claimTrilateralUser). */
  function pushTrilateralAction(action, claim = true) {
    if (action.type !== 'goMouth') {
      const what = action.ubic ?? action.cab ?? action.hu ?? '';
      console.log(`[lux] trilateral pasillo ${action.aisle + 1}${action.usuario ? ` [${action.usuario}]` : ''}: ${action.type} ${what}`.trimEnd());
    }
    if (claim) claimTrilateralUser(action.usuario, action.aisle);
    trilateralQueueByAisle.get(action.aisle)?.push({ action });
  }

  /**
   * Reubicacion de un palet entre dos huecos de estanteria (p_wm_reubicacion). En la misma calle lo hace su
   * trilateral de un tiron; entre calles distintas (cada trilateral es fija de su calle), la de origen lo baja a su
   * cabecera de salida y la de destino lo sube desde su cabecera de entrada.
   */
  function reubicarEnRack(usuario, o, d, hu) {
    const base = { usuario, hu };
    const go = (loc, label) => ({ type: 'goBay', aisle: loc.aisle, bay: loc.bay, level: loc.level, ubic: loc.ubic, label, ...base });
    const pick = (loc) => ({ type: 'pickRack', aisle: loc.aisle, side: loc.side, bay: loc.bay, level: loc.level, ubic: loc.ubic, qty: 0, ...base });
    const drop = (loc) => ({ type: 'dropRack', aisle: loc.aisle, side: loc.side, bay: loc.bay, level: loc.level, ubic: loc.ubic, ...base });
    if (o.aisle === d.aisle) {
      for (const a of [go(o, `Reubicando: a por ${o.ubic}`), pick(o), go(d, `Reubicando a ${d.ubic}`), drop(d)]) pushTrilateralAction(a);
      pushTrilateralAction({ type: 'goMouth', aisle: d.aisle, label: 'Volviendo a la entrada del pasillo', ...base });
      return;
    }
    for (const a of [go(o, `Reubicando: a por ${o.ubic}`), pick(o), { type: 'goMouth', aisle: o.aisle, label: 'Bajando a cabecera', ...base }, { type: 'dropCab', aisle: o.aisle, side: 'right', cab: 'cabecera', ...base }]) pushTrilateralAction(a);
    for (const a of [{ type: 'pickCab', aisle: d.aisle, side: 'left', ...base }, go(d, `Reubicando a ${d.ubic}`), drop(d), { type: 'goMouth', aisle: d.aisle, label: 'Volviendo a la entrada del pasillo', ...base }]) pushTrilateralAction(a, false);
  }

  /** La trilateral coge el palet en la cabecera de entrada de su calle y lo sube al hueco `dl`. */
  function subirDesdeCabecera(usuario, dl, hu, claim = true) {
    const base = { usuario, hu };
    pushTrilateralAction({ type: 'pickCab', aisle: dl.aisle, side: 'left', ...base }, claim);
    pushTrilateralAction({ type: 'goBay', aisle: dl.aisle, bay: dl.bay, level: dl.level, ubic: dl.ubic, label: `Reubicando a ${dl.ubic}`, ...base }, claim);
    pushTrilateralAction({ type: 'dropRack', aisle: dl.aisle, side: dl.side, bay: dl.bay, level: dl.level, ubic: dl.ubic, ...base }, claim);
    pushTrilateralAction({ type: 'goMouth', aisle: dl.aisle, label: 'Volviendo a la entrada del pasillo', ...base }, claim);
  }

  /**
   * Abastecer desde una playa: el operario lleva el palet en transpaleta hasta la cabecera de entrada de la calle de
   * destino y, cuando lo deja, la trilateral lo sube al hueco (una transpaleta no llega a la estanteria).
   */
  function abastecerDesdePlaya(usuario, o, dl, hu, ruta) {
    console.log(`[lux] abastecer [${usuario}] (transpaleta + trilateral): ${ruta} (${hu})`);
    liveHandledHu.add(hu);
    const from = endpointFor(o, true, hu);
    const to = endpointFor({ type: 'cab', aisle: dl.aisle, side: 'left', slot: 0 }, false, hu);
    const onDropped = () => {
      to.done?.();
      subirDesdeCabecera(usuario, dl, hu, false);
    };
    enqueueTranspaleta(usuario, { fromPoint: from.point, toPoint: to.point, onPicked: from.done, onDropped, label: dl.ubic, usuario, hu });
  }

  /** Cabecera de SALIDA (segunda letra de la pareja de caras) de la calle de una ubicacion de rack "602X..." o "603X...". */
  function exitCabeceraOf(rackCode) {
    const idx = rackCode.charCodeAt(3) - 65;
    return `CAB${rackCode[2]}${String.fromCharCode(65 + idx - (idx % 2) + 1)}1`; // 602 -> CAB2, 603 -> CAB3
  }

  /** Ubicacion actual en el stock de un HU/contenedor escaneado (con o sin el prefijo GS1 "00" del SSCC). */
  function stockUbicacionOf(code) {
    let hu = String(code ?? '').trim();
    if (!ubicacionDe(hu) && /^00\d{18}$/.test(hu) && ubicacionDe(hu.slice(2))) hu = hu.slice(2);
    return { hu: ubicacionDe(hu) ? hu : null, ubic: ubicacionDe(hu) ?? '' };
  }

  /**
   * Preparar pedido (consolidar) o reubicacion, reconstruidos del log (ver createOtroTracker). El origen sale del
   * stock en memoria; si el stock ya lo refleja en su destino, se usa de donde venia.
   */
  function handleOtroMove(mov) {
    const destino = String(mov.destino).toUpperCase();
    const code = mov.tipo === 'consolidar' ? mov.contenedor : mov.hu;
    const { hu, ubic } = stockUbicacionOf(code);
    let origen = ubic;
    if (origen && origen === destino) origen = (hu && huMovedFrom.get(hu)?.from) ?? '';
    if (mov.origen) origen = mov.origen; // segundo traslado del mismo contenedor: se sabe donde se habia dejado
    const mesaDestino = classifyZona(destino);
    if (mesaDestino?.type === 'mesa' && mov.nuevo) huMesa.set(mov.nuevo, mesaDestino.mesa); // el contenedor consolidado queda en esa mesa
    const id = mov.identificador ?? `${mov.tipo}-${code}`;

    if (mov.tipo === 'consolidar') {
      // Una transpaleta no saca de la estanteria: si sigue en un hueco de rack, la trilateral lo acaba de bajar.
      if (/^60[23][A-Z]/.test(origen)) origen = exitCabeceraOf(origen);
      const pedido = `pedido ${mov.pedido ?? ''}${mov.propietario ? ` (${mov.propietario})` : ''}`.replace(/\s+/g, ' ').trim();
      handleResolvedMove({ identificador: id, usuario: mov.usuario, hu, origen, destino, qty: 0, referencia: pedido, propietario: mov.propietario, codigo: null });
      return;
    }

    // reubicacion y abastecer: la animacion depende de donde a donde va
    const o = classifyLiveLoc(origen);
    const d = classifyLiveLoc(destino);
    const rackLoc = (loc, code2) => (loc?.type === 'rack' ? { ...loc, ubic: code2 } : null);
    if (o?.type === 'rack' && d?.type === 'rack') {
      console.log(`[lux] reubicacion [${mov.usuario}]: ${origen} -> ${destino} (${hu ?? code})`);
      reubicarEnRack(mov.usuario, rackLoc(o, origen), rackLoc(d, destino), hu);
      return;
    }
    if (mov.tipo === 'abastecer' && o?.type === 'playa' && d?.type === 'rack') {
      abastecerDesdePlaya(mov.usuario, o, rackLoc(d, destino), hu, `${origen} -> ${destino}`);
      return;
    }
    if (d?.type === 'rack' && o?.type !== 'cab') {
      // Viene de fuera de la estanteria (o no se sabe de donde): la trilateral lo sube desde su cabecera de entrada.
      console.log(`[lux] reubicacion [${mov.usuario}]: ${origen || '?'} -> ${destino} (${hu ?? code})`);
      subirDesdeCabecera(mov.usuario, rackLoc(d, destino), hu);
      return;
    }
    handleResolvedMove({ identificador: id, usuario: mov.usuario, hu, origen, destino, qty: 0, referencia: hu ?? code, propietario: null, codigo: null });
  }

  /**
   * Un operario solo puede estar en una trilateral a la vez. Si empieza algo en otra calle mientras la de la
   * calle anterior aun anima trabajo suyo (la animacion puede ir algo mas lenta que el operario real), lo que
   * le quedara alli se cancela y esa trilateral vuelve a la boca de su pasillo sin carga.
   */
  const trilateralAisleByUser = new Map();
  function claimTrilateralUser(usuario, aisle) {
    if (!usuario) return;
    // Sube a la trilateral: su muñeco de transpaleta o a pie, si no tiene nada pendiente, desaparece ya.
    puestoDeUsuario.set(usuario, 'trilateral');
    const propio = transpaletaSlotByUsuario.get(usuario);
    if (propio !== undefined && transpaletaQueues[propio].length === 0 && !slotWorkers[propio].leg && slotWorkers[propio].legs.length === 0) retirarOperario(propio);
    const prev = trilateralAisleByUser.get(usuario);
    trilateralAisleByUser.set(usuario, aisle);
    if (prev === undefined || prev === aisle) return;
    const queue = trilateralQueueByAisle.get(prev);
    if (!queue) return;
    for (let i = queue.length - 1; i >= 0; i--) if ((queue[i].action?.usuario ?? queue[i].usuario) === usuario) queue.splice(i, 1);
    const w = liveWorkers.find((x) => x.role === 'trilateral' && x.id === `LIVE-T${prev + 1}`);
    if (!w || w.liveUser !== usuario || (!w.leg && w.legs.length === 0)) return;
    if (w.liveHu) liveHandledHu.delete(w.liveHu);
    Object.assign(w, { legs: [], leg: null, path: [], arrived: false, wait: 0, carrying: false, liveHu: null, liveUser: null });
    queue.unshift({ action: { type: 'abort', aisle: prev, label: 'Volviendo a la entrada del pasillo' } });
  }

  // --- camiones reales (Planificador: llegada/salida de muelle y carga/descarga de bultos) ---
  // Muelles M4-M22 (ver plantLayout.js).
  const dockByMuelle = new Map(front.docks.map((d) => [d.num, d]));
  const realTrucks = new Map(); // idplanigrid -> camion (puede no tener muelle todavia: esta en el patio)
  const truckStalls = front.stalls.map((s) => ({ ...s, truck: null }));
  const loaderQueueByMuelle = new Map(front.docks.map((d) => [d.num, []]));
  const playaFromCode = (code) => playaById.get(String(code ?? '').replace(/^[SE]/i, '').split('.')[0]);
  const TRUCK_CAPACITY = 33; // remolque lleno: 11 filas x 3 (igual que el resto de fuentes)

  const truckZ = (dock) => TRUCK_Z + dock.z - DOCK_WALL_Z;

  function approachPathReal(x0, z0, dock) {
    const dir = dock.x >= front.roads.entryX ? 1 : -1;
    const forward = chamfer(
      [{ x: x0, z: z0 }, { x: front.roads.entryX, z: LANE_Z }, { x: dock.x + dir * 6, z: LANE_Z }, { x: dock.x + dir * 3.6, z: -44 }, { x: dock.x, z: TURN_Z }],
      3.5,
    ).slice(1);
    return [...forward, { x: dock.x, z: truckZ(dock), rev: true }];
  }
  const leavePathReal = (t) => chamfer([{ x: t.x, z: t.z }, { x: t.x, z: LANE_Z }, { x: front.roads.exitX, z: LANE_Z }, { x: front.roads.exitX, z: SPAWN_Z }], 4).slice(1);
  const toStallPath = (t, stall) => chamfer([{ x: t.x, z: t.z }, { x: front.roads.entryX, z: YARD_Z }, { x: stall.x, z: YARD_Z }, { x: stall.x, z: STALL_Z }], 3.5).slice(1);

  /**
   * Eventos de llegada/salida y de bultos del Planificador (ver watcher/planificadorWatcher.js). El ciclo real:
   * llegada -> aparca en una plaza del patio (puede no tener muelle todavia) -> cuando llega el evento de
   * asignacion de muelle ("muelle") sale de la plaza y va a su muelle -> salida.
   */
  /**
   * Camion colocado DIRECTAMENTE en su muelle (ya atracado, sin animar la llegada). null si el muelle no es valido.
   * `bultosYa` son los bultos que el log ya tenia procesados ANTES de arrancar (ver fetchArrivedNow): sin esto,
   * un camion que lleva horas descargando aparece de golpe "lleno"/"vacio" otra vez al reiniciar el visor.
   */
  function makeDockedTruck(idplanigrid, muelle, inOut, bultosYa = 0) {
    const dock = dockByMuelle.get(muelle);
    if (!dock) return null;
    const kind = inOut === 'OUT' ? 'carga' : 'descarga';
    const done = Math.max(0, Math.min(TRUCK_CAPACITY, bultosYa));
    const nextIdx = kind === 'descarga' ? TRUCK_CAPACITY - 1 - done : done;
    const insideCount = kind === 'descarga' ? TRUCK_CAPACITY - done : done;
    return {
      id: `REAL-${idplanigrid}`,
      plate: `PED-${idplanigrid}`,
      kind,
      dock: dock.id,
      stall: null,
      x: dock.x,
      z: truckZ(dock),
      heading: Math.PI,
      state: 'docked',
      capacity: TRUCK_CAPACITY,
      inside: new Set(Array.from({ length: insideCount }, (_, i) => i)),
      nextIdx,
      time: 0,
      path: [],
    };
  }

  /** Camion de base (sin muelle), para colocarlo en una plaza del patio -- comun a "llegada" en vivo y a la foto inicial. */
  function makeQueuedTruck(idplanigrid, inOut) {
    const kind = inOut === 'OUT' ? 'carga' : 'descarga';
    return {
      id: `REAL-${idplanigrid}`,
      plate: `PED-${idplanigrid}`,
      kind,
      dock: null,
      stall: null,
      x: front.roads.entryX,
      z: SPAWN_Z,
      heading: 0,
      state: 'queue',
      capacity: TRUCK_CAPACITY,
      inside: new Set(kind === 'descarga' ? Array.from({ length: TRUCK_CAPACITY }, (_, i) => i) : []),
      nextIdx: kind === 'descarga' ? TRUCK_CAPACITY - 1 : 0,
      time: 0,
      path: [],
    };
  }

  function handlePlanEvent(evt) {
    if (evt.kind === 'yaLlegado') {
      // Foto inicial al arrancar: este camion ya habia llegado antes de que empezaramos a mirar.
      if (realTrucks.has(evt.idplanigrid)) return;
      if (evt.muelle !== null) {
        const t = makeDockedTruck(evt.idplanigrid, evt.muelle, evt.inOut, evt.bultos ?? 0);
        if (!t) return;
        realTrucks.set(evt.idplanigrid, t);
        const playa = playaFromCode(evt.playa);
        // Descarga ya empezada: esos bultos estan en la playa aunque el stock aun no los refleje (los reales ocupan
        // luego su hueco, ver playaBoard.sync). En una carga ya salieron de la playa: no hay nada que poner.
        if (playa && t.kind === 'descarga') {
          for (let k = 0; k < (evt.bultos ?? 0); k++) {
            const slot = playaBoard.reserveDrop(playa.id, playaBoard.newGhost(), 'rec');
            if (slot === null) break;
            playaBoard.placed(playa.id, slot);
          }
        }
        console.log(`[plan] camion ${t.id} (${t.kind}) ya estaba en el muelle ${t.dock} al arrancar, con ${evt.bultos ?? 0} bulto(s) ya procesado(s)${playa ? ` (playa ${playa.id})` : ''}`);
        return;
      }
      // Sin muelle (o fuera de M5-M14): aparcado en el patio desde antes de arrancar, directamente en su plaza.
      const t = makeQueuedTruck(evt.idplanigrid, evt.inOut);
      const stall = truckStalls.find((s) => !s.truck);
      if (stall) {
        stall.truck = t;
        t.stall = stall.id;
        t.x = stall.x;
        t.z = STALL_Z;
      }
      realTrucks.set(evt.idplanigrid, t);
      console.log(`[plan] camion ${t.id} (${t.kind}) ya estaba en el patio${stall ? ` (plaza ${stall.id})` : ''} al arrancar, sin muelle`);
      return;
    }
    if (evt.kind === 'llegadaCancelada') {
      // Una llegada insertada por error y anulada despues: si la habiamos creado, se quita sin mas.
      const t = realTrucks.get(evt.idplanigrid);
      if (!t) return;
      if (t.stall) {
        const s = truckStalls.find((x) => x.id === t.stall);
        if (s) s.truck = null;
      }
      realTrucks.delete(evt.idplanigrid);
      console.log(`[plan] camion ${t.id}: llegada anulada, se quita del patio`);
      return;
    }
    if (evt.kind === 'salidaCancelada') {
      // Confirmado en produccion (idplanigrid 199131): una salida insertada se puede anular despues -- el
      // camion nunca llego a irse de verdad. Si aun lo teniamos "saliendo", se queda donde estaba; si ya lo
      // habiamos quitado del todo, se re-crea directamente en su muelle (si lo conocemos y esta en rango).
      const t = realTrucks.get(evt.idplanigrid);
      if (t) {
        if (t.state === 'leaving') {
          t.state = 'docked';
          t.path = [];
          if (t.dock) {
            const dock = front.docks.find((d) => d.id === t.dock);
            if (dock) {
              t.x = dock.x;
              t.z = truckZ(dock);
              t.heading = Math.PI;
            }
          }
          console.log(`[plan] camion ${t.id}: salida anulada, se queda en ${t.dock}`);
        }
        return;
      }
      const recreated = makeDockedTruck(evt.idplanigrid, evt.muelle, evt.inOut);
      if (!recreated) return;
      realTrucks.set(evt.idplanigrid, recreated);
      console.log(`[plan] camion ${recreated.id}: salida anulada, se recupera en el muelle ${recreated.dock}`);
      return;
    }
    if (evt.kind === 'llegada') {
      if (realTrucks.has(evt.idplanigrid)) return; // ya tenemos este camion
      const kind = evt.inOut === 'OUT' ? 'carga' : 'descarga';
      const t = {
        id: `REAL-${evt.idplanigrid}`,
        plate: `PED-${evt.idplanigrid}`,
        kind,
        dock: null,
        stall: null,
        x: front.roads.entryX,
        z: SPAWN_Z,
        heading: 0,
        state: 'queue',
        capacity: TRUCK_CAPACITY,
        inside: new Set(kind === 'descarga' ? Array.from({ length: TRUCK_CAPACITY }, (_, i) => i) : []),
        nextIdx: kind === 'descarga' ? TRUCK_CAPACITY - 1 : 0,
        time: 0,
        path: [],
      };
      const stall = truckStalls.find((s) => !s.truck);
      if (stall) {
        stall.truck = t;
        t.stall = stall.id;
        t.path = toStallPath(t, stall);
      }
      realTrucks.set(evt.idplanigrid, t);
      console.log(`[plan] camion ${t.id} (${kind}) llega al patio${stall ? ` (plaza ${stall.id})` : ' (sin plaza libre)'}`);
      return;
    }
    if (evt.kind === 'muelle') {
      const t = realTrucks.get(evt.idplanigrid);
      const dock = dockByMuelle.get(evt.muelle);
      if (!t || !dock || t.state === 'leaving') return;
      if (t.stall) {
        const s = truckStalls.find((x) => x.id === t.stall);
        if (s) s.truck = null;
        t.stall = null;
      }
      t.dock = dock.id;
      t.state = 'arriving';
      t.path = approachPathReal(t.x, t.z, dock);
      console.log(`[plan] camion ${t.id} va al muelle ${dock.id}`);
      return;
    }
    if (evt.kind === 'salida') {
      const t = realTrucks.get(evt.idplanigrid);
      if (!t || t.state === 'leaving') return;
      t.state = 'leaving';
      t.path = leavePathReal(t);
      console.log(`[plan] camion ${t.id} sale del muelle ${t.dock ?? '?'}`);
      return;
    }
    // add / remove bulto: se encola para el operario del muelle donde este ese camion AHORA.
    if (!realTrucks.has(evt.idplanigrid)) {
      console.log(`[plan] bulto ${evt.kind} de REAL-${evt.idplanigrid} ignorado: no tenemos ese camion`);
      return;
    }
    const playa = playaFromCode(evt.playa);
    if (!playa) {
      console.log(`[plan] bulto ${evt.kind} de REAL-${evt.idplanigrid} ignorado: playa "${evt.playa}" no resuelve a ninguna playa del visor`);
      return;
    }
    const queue = loaderQueueByMuelle.get(evt.muelle);
    if (!queue) {
      console.log(`[plan] bulto ${evt.kind} de REAL-${evt.idplanigrid} ignorado: muelle ${evt.muelle} sin cola de operario`);
      return;
    }
    queue.push({ kind: evt.kind, playa, idplanigrid: evt.idplanigrid });
    console.log(`[plan] bulto ${evt.kind} de REAL-${evt.idplanigrid} en cola del muelle M${evt.muelle} (playa ${playa.id}), ${queue.length} pendiente(s)`);
  }

  /** Calcula el hueco del remolque que toca y si el palet acaba dentro o fuera; null si no hay nada coherente que hacer. */
  function applyTruckSlot(truck, job) {
    let slot;
    if (job.kind === 'add') {
      slot = truck.nextIdx;
      truck.nextIdx += truck.kind === 'carga' ? 1 : -1;
    } else {
      truck.nextIdx += truck.kind === 'carga' ? -1 : 1;
      slot = truck.nextIdx;
    }
    if (slot < 0 || slot >= TRUCK_CAPACITY) return null; // evento de mas (dato inconsistente): no se anima
    const toTruck = (job.kind === 'add') === (truck.kind === 'carga');
    if (toTruck) truck.inside.add(slot);
    else truck.inside.delete(slot);
    return { slot, toTruck };
  }

  /** Operario FIJO de un muelle: carga/descarga entre la playa de ese muelle y el camion que tenga atracado. */
  function makeLoaderTask(muelle) {
    return function loaderTask(w) {
      const queue = loaderQueueByMuelle.get(muelle);
      const job = queue?.shift();
      if (!job) return leaveIfIdle(w);
      w.idleSince = null;
      const truck = realTrucks.get(job.idplanigrid);
      const dock = dockByMuelle.get(muelle);
      if (!truck || truck.state !== 'docked') {
        console.log(`[plan] operario M${muelle}: descarta bulto ${job.kind} de REAL-${job.idplanigrid} (camion ${truck ? `en estado "${truck.state}"` : 'ya no existe'})`);
        return null;
      }
      const applied = applyTruckSlot(truck, job);
      if (!applied) {
        console.log(`[plan] operario M${muelle}: bulto ${job.kind} de REAL-${job.idplanigrid} fuera de rango (nextIdx=${truck.nextIdx}), se descarta`);
        return null;
      }
      console.log(`[plan] operario M${muelle}: ${applied.toTruck ? 'carga' : 'descarga'} bulto de REAL-${job.idplanigrid}, hueco ${applied.slot} (playa ${job.playa.id})`);
      // Playa de entrada (camion de descarga) por el lado de las estanterias; de salida (carga) por el del muelle.
      const playaEnd = playaEndpoint(job.playa, truck.kind === 'descarga' ? 'rec' : 'des', applied.toTruck, null);
      const slotPt = truckSlotXZ(dock.x, applied.slot);
      const truckPt = { x: slotPt.x, z: slotPt.z + dock.z - DOCK_WALL_Z };
      const [fromPt, toPt] = applied.toTruck ? [playaEnd.point, truckPt] : [truckPt, playaEnd.point];
      // Carga lateral (M3): al camion se entra por su costado, desde dentro de la nave, no por la puerta trasera.
      const route = (pt) => (dock.lateral && pt === truckPt ? [{ nav: true, x: dock.x - 3.5, z: pt.z }, pt] : [{ nav: true, ...pt }]);
      w.hasWorked = true;
      return [
        {
          label: 'Recogiendo',
          kind: 'pick',
          standoff: 1.45,
          backoff: 2.4,
          points: route(fromPt),
          wait: WORK,
          onEnd: () => {
            w.carrying = true;
            if (applied.toTruck) playaEnd.done(); // sale de la playa hacia el camion
          },
        },
        {
          label: applied.toTruck ? `Cargando camion (${dock.id})` : `Descargando a playa`,
          kind: 'drop',
          standoff: 1.45,
          backoff: 2.4,
          points: route(toPt),
          wait: WORK,
          onEnd: () => {
            w.carrying = false;
            if (!applied.toTruck) playaEnd.done(); // llega a la playa desde el camion
          },
        },
      ];
    };
  }

  function stepRealTrucks(dt) {
    const v = 5 * dt;
    for (const [idplanigrid, t] of realTrucks) {
      if (t.state === 'queue') {
        advance(t, v); // va a su plaza del patio y se queda ahi (sin plaza libre, se queda donde esta)
      } else if (t.state === 'arriving') {
        if (advance(t, v)) {
          t.state = 'docked';
          t.heading = Math.PI;
          t.time = 0;
        }
      } else if (t.state === 'docked') {
        t.time += dt;
      } else if (t.state === 'leaving' && advance(t, v)) {
        realTrucks.delete(idplanigrid);
      }
    }
  }

  const liveWorkers = [
    ...Array.from({ length: aisles }, (_, a) => mkWorker(`LIVE-T${a + 1}`, `Trilateral pasillo ${a + 1}`, 'trilateral', aisleX(a), MOUTH, 4, makeTrilateralTask(a))),
    ...front.docks.map((d) => mkWorker(`LOADER-${d.id}`, `Carga/descarga ${d.id}`, 'liveMove', d.lateral ? d.x - 3.5 : d.x, d.lateral ? d.z - 7 : d.z, 3.4, makeLoaderTask(d.num))),
    mkWorker('MESA-1', 'Expediciones MC', 'packer', front.centroMesas.x, front.centroMesas.z, 1.6, mesaTask),
  ];

  const hasLuxConfig = env.LUX_BASE_URL && env.LUX_USERNAME && env.LUX_PASSWORD && env.LUX_MOBILE_LOG_PATH && env.LUX_WAREHOUSE;
  const movementWatcher = hasLuxConfig
    ? createMovementWatcher(env, {
        onResolved: handleResolvedMove,
        // Cada paso de trilateral anima su NPC (driver) y, si acaba en una bajada a cabecera, suma calor a su referencia.
        onTrilateralStep: (s) => {
          bajadaDetector(s, Date.now());
          return trilateralDriver(s);
        },
        onTraedorMove: handleTraedorMove,
        onRecepcion: handleRecepcion,
        onOtroMove: handleOtroMove,
        onLog: (msg) => console.warn(`[lux] ${msg}`),
      })
    : null;

  const hasPlanConfig = env.DB_SERVER_PLANIFICADOR && env.DB_NAME_PLANIFICADOR && env.DB_USER_PLANIFICADOR && env.DB_PASSWORD_PLANIFICADOR;
  const planificadorWatcher = hasPlanConfig
    ? createPlanificadorWatcher(env, {
        onEvent: handlePlanEvent,
        onLog: (msg) => console.warn(`[plan] ${msg}`),
      })
    : null;

  // Los NPCs avanzan en su propio intervalo corto, independiente del sondeo a SQL Server (que no puede ir
  // mas rapido de 1 vez por segundo): si no, cada "fotograma" que ve el navegador cubriria un segundo entero
  // de golpe (recoger, esperar, retroceder y el siguiente tramo todo en un salto) y se veria a trompicones.
  const ANIM_STEP_S = 0.25;
  let animTimer = null;

  /**
   * Cuanto se acelera un NPC (x1 a x3) segun el trabajo que tiene en cola: el operario real no espera a que acabe su
   * animacion, y a velocidad normal el retraso se iba acumulando.
   */
  function ritmo(w) {
    const [, tipo, resto] = /^(LIVE-T|LIVE-P|LOADER-M|MESA-)(\d+)$/.exec(w.id) ?? [];
    const n = Number(resto);
    const pendientes =
      tipo === 'LIVE-T' ? (trilateralQueueByAisle.get(n - 1)?.length ?? 0) / 3 // cada movimiento son varias acciones
      : tipo === 'LIVE-P' ? transpaletaQueues[n - 1].length
      : tipo === 'LOADER-M' ? (loaderQueueByMuelle.get(n)?.length ?? 0)
      : tipo === 'MESA-' ? mesaQueue.length
      : 0;
    return Math.min(3, 1 + pendientes * 0.6);
  }

  const isVisibleWorker = (w) => w.role !== 'liveMove' || w.action !== 'Esperando' || idleButVisible(w);

  function idleButVisible(w) {
    if (!w.hasWorked) return false;
    if (!w.id.startsWith('LOADER-')) return true;
    const dockId = w.id.slice('LOADER-'.length);
    for (const t of realTrucks.values()) if (t.dock === dockId && t.state === 'docked') return true;
    return false;
  }

  return {
    mode: 'sql',
    layout,
    nav,
    async init() {
      const mssql = (await import('mssql')).default;
      // Si falla al conectar o en la primera lectura, se cierra la conexion global para que el arranque se pueda
      // reintentar (ver server.js) sin 'Global connection already exists'.
      try {
        pool = await mssql.connect(config);
        // Arranque en orden: 1) se marca hasta donde llega el log ahora; 2) barrida de TODO el stock del almacen; 3) se
        // pinta el estado; 4) solo entonces empiezan los eventos (mas abajo), asi ninguno se interpreta con un stock viejo.
        await movementWatcher?.prime().catch((err) => console.warn(`[arranque] no se pudo marcar el log de LUX: ${err.message}`));
        const t0 = Date.now();
        const n = await loadHuReferencias();
        console.log(`[arranque] barrida de stock: ${n} HU de todo el almacen leidos en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        await refresh();
        console.log(`[arranque] estado pintado: ${occupiedIds.size} huecos de estanteria ocupados; se escuchan los eventos`);
      } catch (err) {
        pool = undefined;
        await mssql.close().catch(() => {});
        throw err;
      }
      // Calor (HU bajados por referencia): el historico del log hasta ahora, en segundo plano (puede tardar si es la
      // primera vez: lee el mes entero por la red); desde ahora, las bajadas las va dando el watcher en vivo.
      const desdeAhora = Date.now();
      loadBajadasHistory(desdeAhora).catch((err) => console.warn(`[calor] no se pudo leer el historico: ${err.message}`));
      setInterval(async () => {
        const hourly = Date.now() - lastRotationAt >= 60 * 60_000;
        if (!bajadasDirty && !hourly) return;
        // Cada hora se amplia el diccionario HU/contenedor -> referencia con el stock actual (antes de que se consuman).
        if (hourly) await loadHuReferencias().catch((err) => console.warn(`[calor] no se pudo leer el stock: ${err.message}`));
        computeRotation();
        saveBajadas().catch((err) => console.warn(`[calor] no se pudo guardar: ${err.message}`));
      }, 60_000);
      movementWatcher?.start();
      // El Planificador no es imprescindible para ver el stock: si falla, el resto sigue y se avisa.
      await planificadorWatcher?.start().catch((err) => console.warn(`[plan] no se pudo conectar con el Planificador: ${err.message}`));
      animTimer = setInterval(() => {
        // Para no atravesarse solo cuentan los NPC que se ven (los ocultos siguen en su sitio, pero no "estan").
        const visible = liveWorkers.filter(isVisibleWorker);
        // Las personas de las mesas no ceden el paso ni lo cierran: quietas en su puesto, a menos de 1,3 m del recorrido
        // de la vecina, la dejaban parada para siempre (ver blockedByOther en taskEngine).
        const estorban = visible.filter((w) => w.role !== 'packer');
        liveWorkers.forEach((w) => stepWorker(w, ANIM_STEP_S * ritmo(w), w.role === 'packer' ? [] : estorban));
        stepRealTrucks(ANIM_STEP_S);
      }, ANIM_STEP_S * 1000);
    },
    getPositions: () => positions,
    getEntities: () => ({
      // Transpaletas y operarios de muelle (role 'liveMove'): uno que aun no ha trabajado no se ve (no hay operarios
      // plantados en cada muelle); uno que termina una tarea se queda donde acabo hasta la siguiente, en vez de
      // desaparecer. El de muelle, solo mientras su muelle tenga un camion atracado.
      workers: liveWorkers
        .filter(isVisibleWorker)
        .map((w) => ({
          id: w.id,
          name: w.onFoot ? (w.idleAction?.startsWith('Preparando') ? 'Preparación (a pie)' : w.idleAction?.startsWith('Consolidando') ? 'Consolidación (a pie)' : w.idleAction ? 'Recepción (a pie)' : w.liveUser ?? 'A pie') : w.id.startsWith('LIVE-P') && w.liveUser ? w.liveUser : w.name,
          role: w.role,
          x: Math.round(w.x * 100) / 100,
          z: Math.round(w.z * 100) / 100,
          heading: Math.round(w.heading * 100) / 100,
          // Parado pero aun en su tarea (recepcionando): se sigue viendo lo que esta haciendo, no "Esperando".
          action: w.action === 'Esperando' && w.idleAction ? w.idleAction : w.action,
          carrying: w.carrying,
          fork: Math.round(forkOf(w) * 100) / 100,
          lateral: lateralOf(w),
        }))
        // La transpaleta que ha dejado aparcada un operario que esta recepcionando a pie.
        .concat(
          liveWorkers
            .filter((w) => w.parked)
            .map((w) => ({
              id: `${w.id}-aparcada`,
              name: 'Transpaleta aparcada',
              role: 'liveMove',
              x: Math.round(w.parked.x * 100) / 100,
              z: Math.round(w.parked.z * 100) / 100,
              heading: Math.round(w.parked.heading * 100) / 100,
              action: `Aparcada${w.liveUser ? ` (${w.liveUser} a pie)` : ''}`,
              carrying: false,
              fork: 0.02,
              lateral: 0,
              parked: true,
            })),
        ),
      trucks: [...realTrucks.values()].map((t) => ({
        id: t.id,
        plate: t.plate,
        kind: t.kind,
        dock: t.dock,
        stall: t.stall,
        x: Math.round(t.x * 100) / 100,
        z: Math.round(t.z * 100) / 100,
        rot: Math.round((t.heading + Math.PI) * 100) / 100,
        state: t.state,
        capacity: t.capacity,
        loaded: t.kind === 'carga' ? t.inside.size : t.capacity - t.inside.size,
        remaining: t.kind === 'descarga' ? t.inside.size : t.capacity - t.inside.size,
        inside: [...t.inside],
        time: Math.round(t.time * 100) / 100,
      })),
      pallets: entities.pallets,
    }),
    getOps: () => ({
      ...ops,
      trucksDocked: [...realTrucks.values()].filter((t) => t.state === 'docked').length,
      trucksWaiting: [...realTrucks.values()].filter((t) => t.state === 'queue' || t.state === 'arriving').length,
    }),
    async poll() {
      return refresh();
    },
  };
}
