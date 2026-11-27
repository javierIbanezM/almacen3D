import test from 'node:test';
import assert from 'node:assert/strict';
import { createNav, buildFrontLayout, aisleX, bayZ, MOUTH_Z, TRUCK_Z, TRUCK_LEN, truckSlotXZ, DOCK_WALL_Z, RACK_Z0, SIDE_OFF, BUF_PITCH, AISLE_GAP, PLAYA_Z0, PLAYA_D } from '../src/models/world.js';
import { TRUCK_TIMEOUT, createDemoSource } from '../src/models/sources/demoSource.js';

const aisles = 8;
const bays = 24;
const front = buildFrontLayout(aisles, bays);
const nav = createNav(front, aisles, bays);

function assertClear(path, n = nav) {
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.2);
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      assert.ok(n.isWalkable(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t), `cruza un obstaculo cerca de (${a.x.toFixed(1)}, ${a.z.toFixed(1)})`);
    }
  }
}

test('el bloque de racks y sus pasillos son zona prohibida para personas y transpaletas', () => {
  assert.equal(nav.isWalkable(aisleX(3), bayZ(10)), false, 'un pasillo de estanteria no es transitable');
  assert.equal(nav.isWalkable(aisleX(3) + SIDE(), bayZ(10)), false, 'un rack no es transitable');
  assert.equal(nav.isWalkable(aisleX(3), RACK_Z0 - 11), true, 'la calle frontal si');
});
const SIDE = () => SIDE_OFF;

test('ruta entre zonas de entrada de dos pasillos rodea el bloque, no lo atraviesa', () => {
  const path = nav.path({ x: aisleX(1), z: 8 }, { x: aisleX(6), z: 8 });
  assertClear(path);
});

test('ruta de playa a camion en muelle pasa por la puerta', () => {
  const dock = front.docks[3];
  const path = nav.path({ x: front.playas[0].x + 3, z: 2 }, { x: dock.x, z: MOUTH_Z });
  assertClear(path);
});

test('la pared de muelles no se puede cruzar fuera de las puertas', () => {
  const between = (front.docks[0].x + front.docks[1].x) / 2;
  assert.equal(nav.isWalkable(between, DOCK_WALL_Z), false);
  assert.equal(nav.isWalkable(front.docks[0].x, DOCK_WALL_Z), true);
});

test('cada muelle tiene su playa de 33 palets en vertical, alineada con el camion, con huecos de maniobra', () => {
  const dockPlayas = front.playas.filter((p) => p.dock);
  assert.equal(dockPlayas.length, front.docks.length);
  for (const p of dockPlayas) {
    const dock = front.docks.find((d) => d.id === p.dock);
    assert.equal(p.cols * p.rows, 33, 'caben 33 palets europeos');
    assert.equal(p.cols, 3);
    assert.equal(p.rows, 11);
    assert.ok(p.d > p.w * 3, 'la playa va en vertical: su eje largo es el del camion (z)');
    assert.ok(Math.abs(p.x + p.w / 2 - dock.x) < 0.01, 'alineada con el camion de su muelle');
    assert.ok(p.z - (DOCK_WALL_Z + 0.2) >= 3.5, 'hueco libre entre el culo del camion y la playa');
    assert.ok(RACK_Z0 - 1.2 - 5 * BUF_PITCH - 0.65 - (p.z + p.d) >= 4.5, 'hueco libre entre la playa y las zonas de entrada de pasillo');
    assert.equal(p.kind, dock.kind === 'descarga' ? 'recepcion' : 'despacho');
  }
  assert.equal(front.buffers.length, aisles * 2);
  assert.ok(front.docks.filter((d) => d.kind === 'descarga').every((d) => d.num <= 9));
  assert.ok(front.docks.filter((d) => d.kind === 'carga').every((d) => d.num >= 10));
  assert.equal(front.docks.filter((d) => d.kind === 'descarga').length, 5);
  assert.equal(TRUCK_LEN, 13.6);
  assert.equal(truckSlotXZ(0, 32).z > truckSlotXZ(0, 0).z, true, 'la fila 0 es la del fondo');
});

test('10 muelles reales M5..M14 y playas 201..210, con el numero mas bajo en el extremo del pasillo A', () => {
  assert.equal(front.docks.length, 10, 'solo 10 puertas de muelle');
  const nums = front.docks.map((d) => d.num).sort((a, b) => a - b);
  assert.deepEqual(nums, Array.from({ length: 10 }, (_, i) => i + 5));
  const dockPlayas = front.playas.filter((p) => p.dock);
  const playaIds = dockPlayas.map((p) => Number(p.id)).sort((a, b) => a - b);
  assert.deepEqual(playaIds, Array.from({ length: 10 }, (_, i) => 201 + i));
  // M5/201 esta en el extremo de mayor x (el mismo extremo que el pasillo A, ver aisleLetter en domain.js).
  const byNum = new Map(front.docks.map((d) => [d.num, d]));
  const maxX = Math.max(...front.docks.map((d) => d.x));
  const minX = Math.min(...front.docks.map((d) => d.x));
  assert.ok(Math.abs(byNum.get(5).x - maxX) < 0.01, 'M5 esta en el extremo de mayor x');
  assert.ok(Math.abs(byNum.get(14).x - minX) < 0.01, 'M14 esta en el extremo de mayor x opuesto');
  const playaByNum = new Map(dockPlayas.map((p) => [Number(p.id), front.docks.find((d) => d.id === p.dock)]));
  assert.equal(playaByNum.get(201), byNum.get(5), 'la playa 201 es la del muelle M5');
  assert.equal(playaByNum.get(210), byNum.get(14), 'la playa 210 es la del muelle M14');
});

test('las playas y las zonas de entrada/salida de pasillo son mercancia: una ruta que no va ahi las rodea', () => {
  // Con 20 pasillos hay hueco real entre muelles (ver minGap en createNav), asi que aqui si se bloquean.
  const f = buildFrontLayout(20, 24);
  const n = createNav(f, 20, 24);
  const playa = f.playas[4];
  // Cruza de un lado a otro de esa playa sin ser su origen ni su destino: debe rodearla, no atravesarla.
  const path = n.path({ x: playa.x - 3, z: playa.z + playa.d / 2 }, { x: playa.x + playa.w + 3, z: playa.z + playa.d / 2 });
  assertClear(path, n);
  const insidePlaya = (x, z) => x > playa.x && x < playa.x + playa.w && z > playa.z && z < playa.z + playa.d;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.2);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      assert.ok(!insidePlaya(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t), 'la ruta atraviesa la playa en vez de rodearla');
    }
  }
});

test('hay un pilar cada 2 muelles, exactamente entre 202-203, 204-205, 206-207 y 208-209, mas uno junto a la playa 210 (sin pareja)', () => {
  assert.equal(front.pillars.length, 5);
  const xOfPlaya = new Map(front.playas.filter((p) => p.dock).map((p) => [Number(p.id), front.docks.find((d) => d.id === p.dock).x]));
  const expectedPairs = [[202, 203], [204, 205], [206, 207], [208, 209]];
  const paired = front.pillars.filter((p) => p.id !== 'PIL-210');
  assert.equal(paired.length, 4);
  const pillarXs = paired.map((p) => p.x).sort((a, b) => a - b);
  const expectedXs = expectedPairs.map(([a, b]) => (xOfPlaya.get(a) + xOfPlaya.get(b)) / 2).sort((a, b) => a - b);
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(pillarXs[i] - expectedXs[i]) < 0.01, `pilar ${i} no coincide (${pillarXs[i]} vs ${expectedXs[i]})`);
  // Los pilares son obstaculos solidos: nadie puede cruzarlos caminando.
  for (const p of front.pillars) assert.equal(nav.isWalkable(p.x, p.z), false, `el pilar en x=${p.x} deberia bloquear el paso`);
  // Cada pilar lleva dos mini-playas de 5 huecos (hacia los camiones "B" y hacia el interior "A").
  assert.equal(front.pillarSlots.length, 10);
  for (const s of front.pillarSlots) assert.equal(s.cols * s.rows, 5);
  // Por defecto (demo/events) el pilar va junto a la pared del muelle, fuera de la playa: su simulacion
  // generica no sabe rodearlo si esta dentro, y sus operarios chocarian con el.
  for (const p of front.pillars) assert.ok(p.z < PLAYA_Z0, 'el pilar por defecto debe quedar antes de la playa, no dentro');
});

test('con pillarsAtPlayaMid (solo lo pide el modo sql) el pilar va en el centro de la playa, no junto al muelle', () => {
  const f = buildFrontLayout(aisles, bays, { pillarsAtPlayaMid: true });
  const midZ = PLAYA_Z0 + PLAYA_D / 2;
  for (const p of f.pillars) assert.ok(Math.abs(p.z - midZ) < 0.01, `pilar en z=${p.z}, esperado ${midZ}`);
  // Las dos mini-playas de cada pilar quedan dentro del rango de profundidad de la playa (no se salen).
  for (const s of f.pillarSlots) {
    assert.ok(s.z >= PLAYA_Z0 - 0.01 && s.z + s.d <= PLAYA_Z0 + PLAYA_D + 0.01, `mini-playa ${s.id} se sale del rango de la playa`);
  }
});

test('escala completa (34 racks x 66 bahias): rutas validas y zona de bultos solida', () => {
  const f = buildFrontLayout(17, 66);
  const n = createNav(f, 17, 66);
  const path = n.path({ x: aisleX(1), z: 8 }, { x: aisleX(15), z: 8 });
  assertClear(path, n);
  assert.equal(n.isWalkable((f.bulk.x0 + f.bulk.x1) / 2, (f.bulk.z0 + f.bulk.z1) / 2), false);
  assert.equal(f.docks.length, 10, 'los 10 muelles son fijos, independientes del numero de pasillos');
});

test('simulacion: reglas de movimiento reales', async () => {
  const src = createDemoSource({ aisles, bays, levels: 5 });
  const docked = new Set();
  let carried = 0;
  let reversedOut = 0;
  const lastZ = new Map();

  for (let i = 0; i < 400; i++) {
    await src.poll();
    const e = src.getEntities();

    for (const w of e.workers) {
      if (w.role === 'trilateral') {
        if (w.z >= RACK_Z0 - 1) {
          // Trabajando dentro de un pasillo: su x cae justo en el eje de ALGUN pasillo y mira hacia el fondo.
          const aisle = Math.round(w.x / AISLE_GAP);
          assert.ok(Math.abs(w.x - aisleX(aisle)) < 0.01, `${w.name} no esta en el eje de un pasillo (x=${w.x})`);
          assert.ok(Math.abs(Math.sin(w.heading)) < 0.01 && Math.cos(w.heading) > 0.99, `${w.name} no mira hacia el fondo (heading=${w.heading})`);
        } else {
          // En transito entre pasillos (pool compartido, ver TRILATERAL_COUNT): va por la calle segura, como
          // cualquier otro operario, y tampoco puede chocar con un rack ni con la pila de bultos.
          assert.ok(!src.nav.inObstacle(w.x, w.z, 0.2), `${w.name} (en transito entre pasillos) choca con un obstaculo (${w.x}, ${w.z}) tick ${i}`);
        }
      } else if (w.z > -13) {
        assert.ok(!src.nav.inObstacle(w.x, w.z, 0.2), `${w.name} choca con un rack o con un pasillo (${w.x}, ${w.z}) tick ${i}`);
      }
      if (w.carrying) carried++;
      // Saliendo de un camion: se mueve hacia +z (la boca) pero mira hacia -z (el interior).
      const prev = lastZ.get(w.id);
      if (prev !== undefined && w.z > prev + 0.3 && w.z < MOUTH_Z + 0.5 && w.z > TRUCK_Z && Math.cos(w.heading) < -0.9) reversedOut++;
      lastZ.set(w.id, w.z);
    }

    for (const t of e.trucks) {
      assert.ok(t.z <= TRUCK_Z + 0.01, `un camion cruzo los muelles (z=${t.z})`);
      if (t.state === 'docked') {
        docked.add(t.id);
        // de culo: morro hacia el sur (-z)
        assert.ok(Math.abs(Math.sin(t.rot)) < 0.02 && Math.cos(t.rot) > 0.99, `camion en muelle mal orientado (rot=${t.rot})`);
      }
    }
  }
  assert.ok(docked.size > 0, 'algun camion llego a muelle');
  assert.ok(carried > 0, 'algun palet fue transportado');
  assert.ok(reversedOut > 0, 'alguna maquina salio de un camion marcha atras mirando al interior');
});

test('solo hay 9 trilaterales para 20 pasillos; se reparten entre los pasillos con trabajo y ninguna se duplica', async () => {
  const src = createDemoSource({ aisles: 20, bays: 24, levels: 5 });
  const trilaterals = () => src.getEntities().workers.filter((w) => w.role === 'trilateral');
  assert.equal(trilaterals().length, 9, 'solo debe haber 9 maquinas trilaterales');

  const seenAisles = new Set();
  for (let i = 0; i < 400; i++) {
    await src.poll();
    const ws = trilaterals().filter((w) => w.z >= RACK_Z0 - 1);
    const aisleOf = new Map();
    for (const w of ws) {
      const a = Math.round(w.x / AISLE_GAP);
      seenAisles.add(a);
      assert.ok(!aisleOf.has(a), `dos trilaterales a la vez en el pasillo ${a}`);
      aisleOf.set(a, w.id);
    }
  }
  assert.ok(seenAisles.size > 9, 'con el tiempo las trilaterales deben visitar mas pasillos de los que hay maquinas');
});

test('simulacion: capacidades (33 por playa, 6 por zona) y palets visibles dentro del camion', async () => {
  const src = createDemoSource({ aisles: 4, bays: 12, levels: 4 });
  let sawInside = 0;
  let sawComplete = false;
  const sizes = new Set();
  // Con solo 5 operarios compartidos (en vez de uno dedicado por tarea) un camion tarda mas en completarse;
  // se le da tiempo de sobra (1800 s simulados) para no depender de la suerte en el reparto de tareas.
  for (let i = 0; i < 1800; i++) {
    await src.poll();
    const e = src.getEntities();
    const perPlaya = new Map();
    for (const p of e.pallets.filter((q) => q.kind === 'rec' || q.kind === 'des')) perPlaya.set(p.where, (perPlaya.get(p.where) ?? 0) + 1);
    for (const [id, n] of perPlaya) assert.ok(n <= 33, `la playa ${id} supero los 33 palets`);
    for (const aisle of [0, 1, 2, 3]) {
      for (const kind of ['in', 'out']) {
        const n = e.pallets.filter((p) => p.kind === kind && Math.abs(p.x - (aisle * 4.5 + (kind === 'in' ? -SIDE_OFF : SIDE_OFF))) < 0.01).length;
        assert.ok(n <= 6, `zona ${kind} del pasillo ${aisle + 1} con ${n} palets`);
      }
    }
    for (const t of e.trucks) {
      assert.ok(t.capacity >= 8 && t.capacity <= 33, 'pedido de 8 a 33 palets');
      sizes.add(t.capacity);
      assert.ok(t.inside.every((s) => s >= 0 && s < t.capacity));
      if (t.state === 'docked' && t.inside.length > 0) sawInside++;
      if (t.kind === 'carga' && t.state === 'leaving') {
        const full = t.inside.length === t.capacity;
        assert.ok(full || t.time >= TRUCK_TIMEOUT, 'un camion de carga solo se va antes de completar su pedido si agoto su plazo de espera');
        if (full) sawComplete = true;
      }
      if (t.kind === 'descarga' && t.state === 'leaving') assert.equal(t.inside.length, 0, 'un camion de descarga se va vacio');
    }
  }
  assert.ok(sawInside > 0, 'se ven palets dentro del camion');
  assert.ok(sizes.size > 1, 'los pedidos tienen tamanos distintos');
  assert.ok(sawComplete, 'algun camion cargo su pedido completo y se fue');
});
