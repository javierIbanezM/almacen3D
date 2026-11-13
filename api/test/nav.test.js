import test from 'node:test';
import assert from 'node:assert/strict';
import { createNav, buildFrontLayout, aisleX, bayZ, MOUTH_Z, TRUCK_Z, TRUCK_LEN, truckSlotXZ, DOCK_WALL_Z, RACK_Z0, SIDE_OFF, BUF_PITCH } from '../src/models/world.js';
import { createDemoSource } from '../src/models/sources/demoSource.js';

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
  assert.equal(front.playas.length, front.docks.length);
  for (const p of front.playas) {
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
  const split = Math.ceil(front.docks.length / 2);
  assert.ok(front.docks.slice(0, split).every((d) => d.kind === 'descarga'));
  assert.ok(front.docks.slice(split).every((d) => d.kind === 'carga'));
  assert.equal(TRUCK_LEN, 13.6);
  assert.equal(truckSlotXZ(0, 32).z > truckSlotXZ(0, 0).z, true, 'la fila 0 es la del fondo');
});

test('escala completa (34 racks x 66 bahias): rutas validas y zona de bultos solida', () => {
  const f = buildFrontLayout(17, 66);
  const n = createNav(f, 17, 66);
  const path = n.path({ x: aisleX(1), z: 8 }, { x: aisleX(15), z: 8 });
  assertClear(path, n);
  assert.equal(n.isWalkable((f.bulk.x0 + f.bulk.x1) / 2, (f.bulk.z0 + f.bulk.z1) / 2), false);
  assert.ok(f.docks.length >= 12);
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
        const aisle = Number(w.id.split('-')[1]) - 1;
        assert.ok(Math.abs(w.x - aisleX(aisle)) < 0.01, `${w.name} salio de su pasillo (x=${w.x})`);
        assert.ok(w.z >= RACK_Z0 - 0.8, `${w.name} salio por la entrada del pasillo (z=${w.z})`);
        assert.ok(Math.abs(Math.sin(w.heading)) < 0.01 && Math.cos(w.heading) > 0.99, `${w.name} no mira hacia el fondo (heading=${w.heading})`);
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

test('simulacion: capacidades (33 por playa, 6 por zona) y palets visibles dentro del camion', async () => {
  const src = createDemoSource({ aisles: 4, bays: 12, levels: 4 });
  let sawInside = 0;
  let sawComplete = false;
  const sizes = new Set();
  for (let i = 0; i < 600; i++) {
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
        assert.equal(t.inside.length, t.capacity, 'un camion de carga solo se va con su pedido completo');
        sawComplete = true;
      }
      if (t.kind === 'descarga' && t.state === 'leaving') assert.equal(t.inside.length, 0, 'un camion de descarga se va vacio');
    }
  }
  assert.ok(sawInside > 0, 'se ven palets dentro del camion');
  assert.ok(sizes.size > 1, 'los pedidos tienen tamanos distintos');
  assert.ok(sawComplete, 'algun camion cargo su pedido completo y se fue');
});
