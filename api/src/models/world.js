/**
 * Geometria del mundo 3D (compartida con web/src/models/geometry.ts).
 *
 * Disposicion de sur a norte (eje z):
 *   patio y carreteras  ->  muelles (pared en DOCK_WALL_Z)  ->  playas  ->  calle frontal
 *   ->  entradas de pasillo (zonas de 6 palets)  ->  bloque de racks  ->  zona de bultos.
 * Los pasillos de estanteria corren a lo largo de +z y solo los recorren las trilaterales.
 * Cada pasillo tiene un rack a cada lado; los racks de pasillos contiguos van espalda con espalda.
 */
export const AISLE_GAP = 4.45;
export const BLOCK_GAP = 1.1; // hueco de mas entre el bloque 2 (pasillos 0-9) y el bloque 3 (10-19)
export const BAY_W = 0.938; // paso entre palets de punta segun el plano (3 por modulo de 2,8 m)
export const LEVEL_H = 1.15;
export const SIDE_OFF = 1.6; // eje del pasillo -> centro del palet
export const RACK_HALF = 0.6; // media profundidad del rack (palet de 1,2 m)
export const MODULE = 3; // palets por modulo (entre dos montantes)
export const RACK_Z0 = 20;

export const DOCK_WALL_Z = -13.5;
export const TRUCK_LEN = 13.6; // semirremolque estandar: 33 palets europeos (11 filas x 3)
export const TRUCK_Z = -14.1 - TRUCK_LEN / 2; // centro del remolque con el culo contra el muelle
export const MOUTH_Z = -12.4; // boca del muelle, por dentro de la nave
export const DEEP_Z = TRUCK_Z - TRUCK_LEN / 2 + 1; // fondo del remolque
export const CORRIDOR_Z = 9.5; // calle entre las playas y las entradas de pasillo
export const LANE_Z = -38; // calle este-oeste del patio
export const TURN_Z = -50; // fin de la maniobra: camion mirando al sur, listo para retroceder
export const STALL_Z = -64;
export const YARD_Z = -74;
export const SPAWN_Z = -100;
export const CELL = 0.8;
export const STALL_ANGLE = 0.55;

// Playa de muelle: la capacidad de un remolque, 33 palets europeos = 11 filas x 3 de ancho, con el lado largo (1,2 m)
// en la direccion del camion. Va en vertical, alineada con el remolque y delante de su muelle.
export const PLAYA_COLS = 3;
export const PLAYA_ROWS = 11;
export const PLAYA_PX = 0.8; // paso en x: 0,8 m del palet + holgura
export const PLAYA_PZ = 1.25; // paso en z: 1,2 m del palet + holgura
export const PLAYA_W = PLAYA_COLS * PLAYA_PX; // 2,7 m
export const PLAYA_D = PLAYA_ROWS * PLAYA_PZ; // 14,3 m
export const PLAYA_Z0 = -8.2; // 4,6 m de apron desde el culo del camion (ver DOCK_WALL_Z)
export const BUF_SLOTS = 6;
export const BUF_PITCH = 0.85; // 6 huecos en 5,1 m (plano): palet con su lado corto (0,8 m) a lo largo de la cabecera

// Junto a cada pilar de la marquesina, en el hueco entre el pilar y la playa, hay dos filas de 5 huecos en
// linea (en profundidad): una hacia los camiones y otra hacia el interior. Van con la playa PAR del pilar
// (p.ej. junto al pilar 208-209 son "208A"/"208B"), paso mas ajustado que el de la playa para que quepan 5.
export const PILLAR_SLOT_COUNT = 5;
export const PILLAR_SLOT_PITCH = 0.9;

// Muelles y playas reales: 10 puertas fijas, numeradas M5..M14 y playas 201..210 (una por muelle).
// El pasillo "A" (ver domain.js: aisleLetter) esta en el extremo de mayor x; por eso el muelle/playa de ESE extremo
// recibe el numero mas bajo (M5 / 201) y el del extremo opuesto el mas alto (M14 / 210): al reves que el indice fisico,
// que crece de x bajo a x alto. Hay un pilar de la marquesina cada 2 puertas: entre 202-203, 204-205, 206-207, 208-209.
export const DOCK_COUNT = 10;
export const DOCK_FIRST_NUM = 5;
export const PLAYA_FIRST_NUM = 201;

export const aisleX = (aisle) => aisle * AISLE_GAP + (aisle >= 10 ? BLOCK_GAP : 0);
export const bayZ = (bay) => RACK_Z0 + bay * BAY_W;

export function buildFrontLayout(aisles, bays, { pillarsAtPlayaMid = false } = {}) {
  // Con pillarsAtPlayaMid el pilar de la playa 210 (sin pareja al otro lado, ver PIL-210 mas abajo) lleva sus
  // dos mini-playas colgando hacia la pared de la nave: se ensancha un poco ese lado para que les quede sitio.
  const x0 = pillarsAtPlayaMid ? -5 : -4;
  const x1 = (aisles - 1) * AISLE_GAP + SIDE_OFF + RACK_HALF + 3.5;
  const width = x1 - x0;
  const rackEnd = bayZ(bays - 1) + BAY_W / 2;

  const n = DOCK_COUNT;
  const firstDispatch = Math.ceil(n / 2);
  const docks = Array.from({ length: n }, (_, i) => {
    // i asciende de x bajo a x alto (como los pasillos); el numero de muelle desciende en el mismo sentido.
    const num = DOCK_FIRST_NUM + (n - 1 - i);
    return {
      id: `M${num}`,
      num,
      kind: i >= n - firstDispatch ? 'descarga' : 'carga',
      x: x0 + ((i + 0.5) * width) / n,
      z: DOCK_WALL_Z,
    };
  });

  // Una playa por muelle, alineada con su camion. Entre el culo del camion y la playa queda un apron de maniobra, y entre
  // el final de la playa y las zonas de entrada/salida de los pasillos queda la calle frontal.
  const playas = docks.map((d) => ({
    id: String(PLAYA_FIRST_NUM + (d.num - DOCK_FIRST_NUM)),
    dock: d.id,
    kind: d.kind === 'descarga' ? 'recepcion' : 'despacho',
    name: `Playa ${PLAYA_FIRST_NUM + (d.num - DOCK_FIRST_NUM)}`,
    x: d.x - PLAYA_W / 2,
    z: PLAYA_Z0,
    w: PLAYA_W,
    d: PLAYA_D,
    cols: PLAYA_COLS,
    rows: PLAYA_ROWS,
  }));

  // Pilares de la marquesina: uno cada 2 muelles (nunca en la propia puerta, para no estorbar la maniobra del
  // camion), mas uno junto al extremo de la playa 210 (no tiene pareja). Con `pillarsAtPlayaMid` (solo el
  // modo sql, que es el unico que conoce las mini-playas de 5 huecos que llevan) van en la MITAD de la
  // profundidad real de la playa en vez de junto a la pared del muelle: la simulacion generica (demo/events)
  // no sabe evitarlos ahi (sus operarios cruzan la playa en linea recta) y chocarian.
  const pillars = [];
  const pillarSlots = [];
  const PILLAR_Z = pillarsAtPlayaMid ? PLAYA_Z0 + PLAYA_D / 2 : DOCK_WALL_Z + 1.4;
  function addPillar(id, x, evenPlayaNum) {
    pillars.push({ id, x, z: PILLAR_Z });
    const colW = PLAYA_PX;
    const rowsD = PILLAR_SLOT_COUNT * PILLAR_SLOT_PITCH;
    pillarSlots.push({ id: `${evenPlayaNum}B`, dock: null, kind: 'despacho', name: `Pilar ${evenPlayaNum}B`, x: x - colW / 2, z: PILLAR_Z - rowsD, w: colW, d: rowsD, cols: 1, rows: PILLAR_SLOT_COUNT });
    pillarSlots.push({ id: `${evenPlayaNum}A`, dock: null, kind: 'recepcion', name: `Pilar ${evenPlayaNum}A`, x: x - colW / 2, z: PILLAR_Z, w: colW, d: rowsD, cols: 1, rows: PILLAR_SLOT_COUNT });
  }
  for (let i = 1; i < n - 1; i += 2) addPillar(`PIL-${i}`, (docks[i].x + docks[i + 1].x) / 2, PLAYA_FIRST_NUM + (docks[i + 1].num - DOCK_FIRST_NUM));
  // playa 210 (docks[0]) no tiene pareja al otro lado: su pilar va centrado en el hueco entre la pared de la
  // nave (x0) y el borde de la playa 210 (playas[0].x, que ya es ese borde -- ver como se calcula arriba),
  // igual que los demas pilares quedan centrados entre los bordes de sus dos playas vecinas.
  addPillar('PIL-210', (x0 + playas[0].x) / 2, PLAYA_FIRST_NUM + (docks[0].num - DOCK_FIRST_NUM));

  // Zonas de 6 palets a la entrada de cada pasillo: derecha = entrada de mercancia, izquierda = salida de pedidos.
  const buffers = [];
  for (let a = 0; a < aisles; a++) {
    buffers.push({ id: `B${a + 1}D`, aisle: a, side: 'right', x: aisleX(a) - SIDE_OFF });
    buffers.push({ id: `B${a + 1}I`, aisle: a, side: 'left', x: aisleX(a) + SIDE_OFF });
  }

  const stalls = [];
  for (let x = x0 + 3; x < x1 - 2; x += 6) stalls.push({ id: `E${stalls.length + 1}`, x, z: STALL_Z, angle: STALL_ANGLE });

  // Puerta externa junto a la playa 210 (el extremo de menor x): por donde entran/salen los bultos cuyo otro
  // extremo (origen o destino) no es una ubicacion propia de este visor (miniload, consolidacion, otra zona...).
  const externalDoor = { x: playas[0].x - 3, z: CORRIDOR_Z };
  // Puerta externa opuesta, junto a la playa 201 (el extremo de mayor x): para CAB3/603, que es otra zona de
  // cabeceras/estanteria distinta (otra trilateral, "TRILATERALB3") y esta al otro lado del almacen.
  const externalDoor2 = { x: playas[playas.length - 1].x + PLAYA_W + 3, z: CORRIDOR_Z };

  return {
    docks,
    playas,
    pillars,
    // Las mini-playas de 5 huecos junto a cada pilar: aparte de `playas` (no las usan demo/events, solo el
    // modo sql las añade a su propio layout -- ver sqlSource.js) para no afectar la navegacion/simulacion
    // generica del resto de fuentes.
    pillarSlots,
    buffers,
    stalls,
    externalDoor,
    externalDoor2,
    building: { x0, x1, z0: DOCK_WALL_Z, z1: rackEnd + 14 },
    compound: { x0: x0 - 9, x1: x1 + 9, z0: -84, z1: rackEnd + 18 },
    bulk: { x0: x0 + 3, x1: x0 + 3 + Math.min(30, width * 0.35), z0: rackEnd + 3, z1: rackEnd + 13 },
    roads: { entryX: x0 - 5, exitX: x1 + 5, laneZ: LANE_Z },
    rackZ0: RACK_Z0,
  };
}

export const slotCount = (playa) => playa.cols * playa.rows;

/** Hueco i del interior del remolque: 3 de ancho; la fila 0 es la del fondo (cabina) y se llena primero. */
export function truckSlotXZ(dockX, i) {
  const c = i % 3;
  const r = Math.floor(i / 3);
  return { x: dockX + (c - 1) * 0.82, z: TRUCK_Z - TRUCK_LEN / 2 + 0.75 + r * 1.2 };
}

/** Hueco i de una playa: columna c = i % 3, fila r = i / 3 (la fila 0 es la mas cercana al muelle). */
export function slotXZ(playa, i) {
  const c = i % playa.cols;
  const r = Math.floor(i / playa.cols);
  return { x: playa.x + ((c + 0.5) * playa.w) / playa.cols, z: playa.z + ((r + 0.5) * playa.d) / playa.rows };
}

/** Hueco i (0 = el mas cercano a la boca del pasillo) de una zona de 6 palets. */
export function bufferSlotXZ(buf, i) {
  return { x: buf.x, z: RACK_Z0 - 1.6 - i * BUF_PITCH };
}

/**
 * Punto de espera junto a la boca de un muelle, para un evento que referencia un codigo de muelle (p. ej. "M7")
 * sin que haya un camion simulado alli. Varios palets seguidos se reparten en una fila corta hacia el patio.
 */
export function dockApronSlotXZ(dock, i) {
  return { x: dock.x + ((i % 3) - 1) * 0.95, z: MOUTH_Z - 1.6 - Math.floor(i / 3) * 1.3 };
}

/**
 * Avanza `speed` unidades por la ruta. Cada punto puede llevar `rev: true` (marcha atras: el vehiculo
 * se mueve hacia el punto pero mira en sentido contrario). `heading` es hacia donde MIRA el vehiculo.
 * Devuelve true al llegar al final.
 */
export function advance(e, speed) {
  let left = speed;
  while (left > 0 && e.path.length) {
    const t = e.path[0];
    const dx = t.x - e.x;
    const dz = t.z - e.z;
    const d = Math.hypot(dx, dz);
    if (d < 1e-6) {
      e.path.shift();
      continue;
    }
    const move = Math.atan2(dx, dz);
    e.heading = t.rev ? move + Math.PI : move;
    if (d <= left) {
      e.x = t.x;
      e.z = t.z;
      left -= d;
      e.path.shift();
    } else {
      e.x += (dx / d) * left;
      e.z += (dz / d) * left;
      left = 0;
    }
  }
  return e.path.length === 0;
}

/** Redondea las esquinas de una ruta (chaflan) para que los giros no sean en angulo recto. */
export function chamfer(pts, r = 3.5) {
  if (pts.length < 3) return pts.slice();
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const d1 = Math.hypot(b.x - a.x, b.z - a.z);
    const d2 = Math.hypot(c.x - b.x, c.z - b.z);
    const k1 = Math.min(r, d1 / 2);
    const k2 = Math.min(r, d2 / 2);
    out.push({ x: b.x - ((b.x - a.x) / d1) * k1, z: b.z - ((b.z - a.z) / d1) * k1 });
    out.push({ x: b.x + ((c.x - b.x) / d2) * k2, z: b.z + ((c.z - b.z) / d2) * k2 });
  }
  out.push(pts[pts.length - 1]);
  return out;
}

class MinHeap {
  constructor() {
    this.a = [];
  }
  get size() {
    return this.a.length;
  }
  push(item) {
    const a = this.a;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Cuadricula de navegacion de personas y transpaletas dentro de la nave.
 * El bloque de racks (con sus pasillos, solo para trilaterales), la zona de bultos y las paredes son
 * obstaculos solidos; los muelles solo se cruzan por sus puertas.
 */
export function createNav(front, aisles, bays) {
  const b = front.building;
  const gx0 = b.x0 - 1.6;
  const gz0 = -25;
  const nx = Math.ceil((b.x1 + 1.6 - gx0) / CELL);
  const nz = Math.ceil((b.z1 + 1.6 - gz0) / CELL);
  const PAD = 0.3;
  // "Duros": nadie (salvo la trilateral dentro de su propio pasillo) puede estar aqui jamas.
  const hardRects = [[aisleX(0) - SIDE_OFF - RACK_HALF - PAD, aisleX(aisles - 1) + SIDE_OFF + RACK_HALF + PAD, RACK_Z0 - BAY_W / 2 - PAD, bayZ(bays - 1) + BAY_W / 2 + PAD]];
  if (front.bulk) hardRects.push([front.bulk.x0 - PAD, front.bulk.x1 + PAD, front.bulk.z0 - PAD, front.bulk.z1 + PAD]);
  const PILLAR_R = 0.4;
  for (const p of front.pillars ?? []) hardRects.push([p.x - PILLAR_R - PAD, p.x + PILLAR_R + PAD, p.z - PILLAR_R - PAD, p.z + PILLAR_R + PAD]);

  // Mesas de consolidacion y colmenas: nadie las atraviesa.
  for (const q of front.zones ?? []) hardRects.push([q.x - PAD, q.x + q.w + PAD, q.z - PAD, q.z + q.d + PAD]);
  for (const w of front.partitions ?? []) hardRects.push([w.x0 - PAD, w.x1 + PAD, w.z0 - PAD, w.z1 + PAD]);

  // "Blandos" (mercancia): playas y zonas de entrada/salida de pasillo. Un NPC que no vaya A ESA zona no la
  // cruza por encima de los palets (se evita al enrutar), pero el que SI trabaja ahi entra en linea recta por
  // su propia columna (tramo final sin "nav"), sin pasar por este chequeo. Solo se evita si queda hueco real
  // para rodearla; en una nave muy estrecha (de prueba) donde las playas casi se tocan, se deja sin bloquear
  // para no dejar el almacen intransitable.
  const softRects = [];
  const minGap = front.docks.length > 1 ? Math.abs(front.docks[1].x - front.docks[0].x) : Infinity;
  if (front.playas && minGap > (front.playas[0]?.w ?? 0) + 1.2) {
    for (const p of front.playas) softRects.push([p.x - PAD, p.x + p.w + PAD, p.z - PAD, p.z + p.d + PAD]);
  }
  const bufHalfW = 0.6;
  for (const buf of front.buffers ?? []) {
    const z1 = RACK_Z0 - 1.2;
    softRects.push([buf.x - bufHalfW - PAD, buf.x + bufHalfW + PAD, z1 - (buf.slots ?? BUF_SLOTS) * BUF_PITCH - 0.1 - PAD, z1 + PAD]);
  }

  const rects = [...hardRects, ...softRects];

  /** Colision fisica solida: dentro del bloque de racks, la zona de bultos o un pilar, ampliado por `pad` (radio
   * del trabajador). NO incluye playas ni zonas de pasillo (esas se pueden pisar al trabajar ahi). */
  const inObstacle = (x, z, pad = 0) =>
    hardRects.some((r) => x >= r[0] + PAD - pad && x <= r[1] - PAD + pad && z >= r[2] + PAD - pad && z <= r[3] - PAD + pad);
  const inRect = (x, z) => rects.some((r) => x >= r[0] && x <= r[1] && z >= r[2] && z <= r[3]);
  const doorAt = (x, z) => front.docks.some((d) => Math.abs(x - d.x) < 1.3 && z < (d.z ?? DOCK_WALL_Z) + 0.5 && z > DEEP_Z - 8);
  // La nave no tiene por que ser un rectangulo: con `floors` se camina por cualquiera de sus tramos.
  const floors = front.floors ?? [{ ...b, z0: DOCK_WALL_Z }];
  const insideBuilding = (x, z) => x >= b.x0 + 0.3 && x <= b.x1 - 0.3 && floors.some((f) => x >= f.x0 && x <= f.x1 && z >= f.z0 + 0.5 && z <= f.z1 - 0.3);

  const walk = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = gx0 + (i + 0.5) * CELL;
      const z = gz0 + (j + 0.5) * CELL;
      walk[j * nx + i] = insideBuilding(x, z) ? (inRect(x, z) ? 0 : 1) : doorAt(x, z) ? 1 : 0;
    }
  }

  const cellOf = (x, z) => [Math.floor((x - gx0) / CELL), Math.floor((z - gz0) / CELL)];
  const ok = (i, j) => i >= 0 && j >= 0 && i < nx && j < nz && walk[j * nx + i] === 1;
  const isWalkable = (x, z) => {
    const [i, j] = cellOf(x, z);
    return ok(i, j);
  };

  function snap(x, z) {
    const [i0, j0] = cellOf(x, z);
    if (ok(i0, j0)) return [i0, j0];
    for (let r = 1; r <= 10; r++) {
      let best = null;
      let bd = Infinity;
      for (let j = j0 - r; j <= j0 + r; j++) {
        for (let i = i0 - r; i <= i0 + r; i++) {
          if (Math.max(Math.abs(i - i0), Math.abs(j - j0)) !== r || !ok(i, j)) continue;
          const d = (i - i0) ** 2 + (j - j0) ** 2;
          if (d < bd) {
            bd = d;
            best = [i, j];
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  function lineClear(p, q) {
    const steps = Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / 0.3);
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if (!isWalkable(p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t)) return false;
    }
    return true;
  }

  const SQ2 = Math.SQRT2;
  const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, SQ2], [1, -1, SQ2], [-1, 1, SQ2], [-1, -1, SQ2]];

  function astar(s, t) {
    const goal = t[1] * nx + t[0];
    const g = new Float32Array(nx * nz).fill(Infinity);
    const from = new Int32Array(nx * nz).fill(-1);
    const done = new Uint8Array(nx * nz);
    const heap = new MinHeap();
    const start = s[1] * nx + s[0];
    g[start] = 0;
    heap.push([0, start]);
    const h = (i, j) => {
      const dx = Math.abs(i - t[0]);
      const dz = Math.abs(j - t[1]);
      // Estimacion un 15 % optimista de mas: explora bastantes menos celdas y la ruta apenas se alarga.
      return (dx + dz + (SQ2 - 2) * Math.min(dx, dz)) * 1.15;
    };
    while (heap.size) {
      const [, cur] = heap.pop();
      if (cur === goal) break;
      if (done[cur]) continue; // entrada antigua del monton: esa celda ya se expandio
      done[cur] = 1;
      const ci = cur % nx;
      const cj = (cur - ci) / nx;
      for (const [di, dj, cost] of DIRS) {
        const ni = ci + di;
        const nj = cj + dj;
        if (!ok(ni, nj)) continue;
        if (di !== 0 && dj !== 0 && (!ok(ci + di, cj) || !ok(ci, cj + dj))) continue;
        const idx = nj * nx + ni;
        const ng = g[cur] + cost;
        if (ng < g[idx]) {
          g[idx] = ng;
          from[idx] = cur;
          heap.push([ng + h(ni, nj), idx]);
        }
      }
    }
    if (from[goal] === -1 && goal !== start) return null;
    const cells = [];
    for (let c = goal; c !== -1; c = from[c]) cells.push(c);
    return cells.reverse().map((c) => {
      const i = c % nx;
      const j = (c - i) / nx;
      return { x: gx0 + (i + 0.5) * CELL, z: gz0 + (j + 0.5) * CELL };
    });
  }

  return {
    isWalkable,
    inObstacle,
    /** Ruta sin atravesar obstaculos: A* + suavizado por linea de vista. */
    path(a, b2) {
      const s = snap(a.x, a.z);
      const t = snap(b2.x, b2.z);
      const cells = s && t ? astar(s, t) : null;
      if (!cells) return [{ x: a.x, z: a.z }, { x: b2.x, z: b2.z }];
      // Si el punto exacto cae en una celda ocupada, se usa el centro de la celda libre mas cercana.
      const center = (c) => ({ x: gx0 + (c[0] + 0.5) * CELL, z: gz0 + (c[1] + 0.5) * CELL });
      const from = isWalkable(a.x, a.z) ? { x: a.x, z: a.z } : center(s);
      const to = isWalkable(b2.x, b2.z) ? { x: b2.x, z: b2.z } : center(t);
      const pts = [from, ...cells, to];
      const out = [pts[0]];
      let anchor = 0;
      while (anchor < pts.length - 1) {
        // Punto mas lejano visible a saltos que doblan y luego se parten: probar desde el final uno a uno costaba
        // 200 ms en las rutas largas, y mientras tanto no avanzaba ninguna animacion.
        let j = anchor + 1;
        let salto = 1;
        const ve = (k) => k < pts.length && lineClear(pts[anchor], pts[k]);
        while (ve(j + salto)) {
          j += salto;
          salto *= 2;
        }
        while (salto > 1) {
          salto >>= 1;
          if (ve(j + salto)) j += salto;
        }
        out.push(pts[j]);
        anchor = j;
      }
      return out;
    },
  };
}
