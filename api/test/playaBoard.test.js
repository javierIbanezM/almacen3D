import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayaBoard } from '../src/models/playaBoard.js';

const CAP = 6; // hueco 0 = el del muelle; hueco 5 = el de las estanterias
const fresh = () => createPlayaBoard(() => CAP);
const slots = (b, id = 'P') => b.view(id).map((v) => v.slot).sort((x, y) => x - y);

test('playa de ENTRADA: la descarga deja empezando por las estanterias', () => {
  const b = fresh();
  for (const t of ['a', 'b', 'c']) {
    const i = b.reserveDrop('P', t, 'rec');
    b.placed('P', i);
  }
  assert.deepEqual(slots(b), [3, 4, 5]);
});

test('playa de ENTRADA: la transpaleta que lleva a cabecera coge primero el de las estanterias', () => {
  const b = fresh();
  for (const t of ['a', 'b', 'c']) b.placed('P', b.reserveDrop('P', t, 'rec'));
  const p = b.reservePick('P', 'rec');
  assert.deepEqual(p, { slot: 5, token: 'a' });
  assert.deepEqual(slots(b), [3, 4, 5]); // sigue viendose hasta que la coge
  b.picked('P', p.slot);
  assert.deepEqual(slots(b), [3, 4]);
});

test('playa de SALIDA: la expedicion deja empezando por el muelle y la carga coge primero el del muelle', () => {
  const b = fresh();
  for (const t of ['a', 'b', 'c']) b.placed('P', b.reserveDrop('P', t, 'des'));
  assert.deepEqual(slots(b), [0, 1, 2]);
  const p = b.reservePick('P', 'des');
  assert.deepEqual(p, { slot: 0, token: 'a' });
});

test('si el operario coge un HU concreto, se coge ese aunque no sea el primero del lado', () => {
  const b = fresh();
  for (const t of ['a', 'b', 'c']) b.placed('P', b.reserveDrop('P', t, 'des'));
  assert.deepEqual(b.reservePick('P', 'des', 'c'), { slot: 2, token: 'c' });
});

test('un palet que va de camino no se ve hasta que el NPC lo deja', () => {
  const b = fresh();
  const i = b.reserveDrop('P', 'a', 'rec');
  assert.deepEqual(b.view('P'), []);
  b.placed('P', i);
  assert.deepEqual(b.view('P'), [{ slot: 5, token: 'a', kind: 'rec' }]);
});

test('sync: un palet nuevo del stock ocupa el hueco del fantasma de la descarga (era el mismo palet)', () => {
  const b = fresh();
  const g1 = b.newGhost();
  const g2 = b.newGhost();
  b.placed('P', b.reserveDrop('P', g1, 'rec', 1), 1);
  b.placed('P', b.reserveDrop('P', g2, 'rec', 2), 2);
  b.sync('P', [{ hu: 'HU1', kind: 'rec' }], 3);
  const v = b.view('P').sort((x, y) => y.slot - x.slot);
  assert.deepEqual(v.map((x) => [x.slot, x.token]), [[5, 'HU1'], [4, g2]]); // sustituye al fantasma mas antiguo
});

test('sync: los palets del stock se colocan por su lado y los que desaparecen del stock se quitan', () => {
  const b = fresh();
  b.sync('P', [{ hu: 'x', kind: 'des' }, { hu: 'y', kind: 'des' }]);
  assert.deepEqual(slots(b), [0, 1]);
  b.sync('P', [{ hu: 'y', kind: 'des' }]);
  assert.deepEqual(b.view('P').map((v) => [v.slot, v.token]), [[1, 'y']]); // 'y' no se mueve de su hueco
});

test('sync no quita un palet que un NPC va a coger aunque ya no este en el stock (lo tiene entre manos)', () => {
  const b = fresh();
  b.sync('P', [{ hu: 'x', kind: 'rec' }], 0);
  b.reservePick('P', 'rec', 'x');
  b.sync('P', [], 1000);
  assert.deepEqual(slots(b), [5]);
  b.sync('P', [], 10 * 60_000); // pero si el NPC nunca termina, se acaba liberando
  assert.deepEqual(slots(b), []);
});

test('playa llena: no hay hueco donde dejar', () => {
  const b = fresh();
  for (let i = 0; i < CAP; i++) b.reserveDrop('P', `t${i}`, 'rec');
  assert.equal(b.reserveDrop('P', 'extra', 'rec'), null);
});

test('un palet que deja un NPC no parpadea mientras el stock aun no lo refleja; si nunca llega, se quita tras el margen', () => {
  const b = fresh();
  const i = b.reserveDrop('P', 'HU9', 'des', 0);
  b.placed('P', i, 0);
  b.sync('P', [], 30_000); // el WMS aun no lo ha confirmado
  assert.deepEqual(slots(b), [0]);
  b.sync('P', [], 3 * 60_000); // pasado el margen sin aparecer en el stock: se quita
  assert.deepEqual(slots(b), []);
});

const all = (b) => [...b.view('P').map((v) => ({ ...v, level: 0 })), ...b.stacked('P')];

test('playa LLENA de palets de entrada: los que sobran se apilan encima y el de salida se ve sin desplazar a nadie', () => {
  const b = fresh();
  const rec = Array.from({ length: 8 }, (_, i) => ({ hu: `e${i}`, kind: 'rec' }));
  b.sync('P', rec);
  const floor = all(b).filter((v) => v.level === 0);
  assert.equal(floor.length, CAP);
  assert.equal(all(b).length, 8); // 6 en el suelo + 2 encima
  assert.deepEqual(all(b).filter((v) => v.level === 1).map((v) => v.slot).sort(), [4, 5]); // encima, por el lado de las estanterias
  b.sync('P', [...rec, { hu: 'EXP1', kind: 'des' }]);
  assert.deepEqual(all(b).find((v) => v.token === 'EXP1'), { slot: 0, token: 'EXP1', kind: 'des', level: 1 });
  assert.equal(all(b).filter((v) => v.level === 0).length, CAP); // ninguno del suelo desplazado
  // estable y, si se va uno del suelo, el de encima baja
  b.sync('P', [...rec, { hu: 'EXP1', kind: 'des' }]);
  assert.equal(all(b).length, 9);
  b.sync('P', [...rec.filter((r) => r.hu !== 'e0'), { hu: 'EXP1', kind: 'des' }]);
  assert.equal(all(b).filter((v) => v.level === 0).length, CAP);
});
