/**
 * Distribucion REAL de la nave de Sagunto, medida sobre "plano/PLANO GENERAL SAGUNTO v1.9 v3.dxf". Solo la usa el
 * modo sql (demo/events siguen con la distribucion generica de world.js).
 *
 * Paso de coordenadas del plano (metros; X al este, Y al norte) a las del visor:
 *   x = 140,25 - Y          (0 = eje del pasillo 2S/2T; crece hacia el sur: bloque 1 < 0 <= bloque 2 < bloque 3)
 *   z = -13,5 + (294,9 - X) (-13,5 = pared de muelles del bloque 2; crece hacia el fondo de las estanterias)
 */
import { DOCK_WALL_Z, RACK_Z0, BAY_W, CORRIDOR_Z, STALL_Z, STALL_ANGLE, LANE_Z, PLAYA_PX, PLAYA_Z0, PILLAR_SLOT_COUNT, PILLAR_SLOT_PITCH, SIDE_OFF, BUF_SLOTS, aisleX } from './world.js';

const px = (Y) => Math.round((140.25 - Y) * 100) / 100;
const pz = (X) => Math.round((DOCK_WALL_Z + (294.9 - X)) * 100) / 100;

export const BLOCK_AISLES = 10;
export const PLANT_AISLES = 2 * BLOCK_AISLES; // 0-9: bloque 2 (602/CAB2) · 10-19: bloque 3 (603/CAB3)
export const PLANT_BAYS = 123; // el bloque 3 numera de la bahia 9 a la 131; el 2, de la 12 a la 131
export const PLANT_FIRST_DOCK = 3;
export const PLANT_LAST_DOCK = 22;
const CAB3_SLOTS = 3;
/** Agencias a cuya playa se llevan las expediciones terminadas en las mesas MC (el id es la ubicacion del stock). */
export const EXPEDICIONES = ['MRW', 'LOGISTA', 'NACEX', 'FEDEX', 'PALIBEX', 'SUSMEDIOS', 'EXPEDICION', 'VIOKOX'];

// Muros interiores (plano) entre bloques, con su puerta de 4 m; nadie los atraviesa (ver createNav).
const WALL_B1_B2 = -2.7;
const WALL_B2_B3 = 43;
const DOOR_B1_B2 = { z0: pz(277.8), z1: pz(273.3) }; // hueco junto a la zona de muelles
const DOOR_B2_B3 = { x0: px(95.6), x1: px(91.4) }; // en la fachada del bloque 3, desde la zona de las playas 201/202

const B1_DOCK_Z = pz(300.3); // los muelles del bloque 1 sobresalen 5,4 m respecto a los del bloque 2
// M3 = carga LATERAL: carril exterior pegado al costado sur del bloque 2; el camion aparca paralelo a la pared y se
// carga por el costado. `z` coloca el remolque (centro en z = -8) como TRUCK_Z + z - DOCK_WALL_Z.
const LATERAL_DOCK = { id: 'M3', num: 3, kind: 'carga', x: px(88), z: -0.6, lateral: true };

/** Muelle -> Y del plano. M4..M14 (bloque 2) y M15..M22 (bloque 1), una puerta cada 4,1 m. */
const DOCK_Y = {
  4: 93.0, 5: 100.1, 6: 104.2, 7: 108.3, 8: 112.4, 9: 116.5, 10: 120.8, 11: 124.9, 12: 129.0, 13: 133.1, 14: 137.2,
  15: 144.2, 16: 148.3, 17: 152.4, 18: 156.5, 19: 160.6, 20: 164.7, 21: 168.8, 22: 172.9,
};

/** [id, Y centro, X desde, X hasta, ancho en Y, columnas, filas] */
const PLAYAS = [
  // bloque 2: 3 x 11 palets (201 es corta), cada una frente a un muelle M4..M13
  ['201', 94.65, 283.08, 289.48, 2.4, 3, 5, 'M4'],
  ...[100.17, 103.97, 108.37, 112.17, 116.57, 120.37, 124.77, 128.57, 132.97].map((Y, i) => [String(202 + i), Y, 275.88, 289.48, 2.4, 3, 11, `M${5 + i}`]),
  // bloque 1, zona de carga/descarga: filas sueltas de 33 huecos
  ['101', 148.2, 284.0, 294.0, 1.2, 1, 12],
  ...[151.33, 152.63, 155.63, 156.93, 159.53, 160.83, 163.83, 165.13, 167.73, 169.03, 171.0].map((Y, i) => [String(102 + i), Y, 268.42, 294.82, 1.2, 1, 33]),
  // bloque 1, interior
    ...[158.3, 160.1, 161.4, 164.7, 166.8, 168.2, 170.2, 171.7, 173.7, 175.2].map((Y, i) => [String(113 + i), Y, 235.9, 262.4, 1.2, 1, 33]),
];

export function buildPlantLayout() {
  const docks = [LATERAL_DOCK, ...Object.entries(DOCK_Y).map(([n, Y]) => {
    const num = Number(n);
    return { id: `M${num}`, num, kind: num <= 9 ? 'descarga' : 'carga', x: px(Y), z: num >= 15 ? B1_DOCK_Z : DOCK_WALL_Z };
  })];

  const playas = PLAYAS.map(([id, Y, X0, X1, w, cols, rows, dock = null]) => {
    const z = pz(X1);
    return {
      id,
      dock,
      kind: dock && Number(dock.slice(1)) <= 9 ? 'recepcion' : 'despacho',
      name: `Playa ${id}`,
      x: px(Y) - w / 2,
      z: id >= '202' && id <= '210' ? PLAYA_Z0 : z,
      w,
      d: Math.round((X1 - X0) * 100) / 100,
      cols,
      rows,
    };
  });

  // Playas FICTICIAS de expediciones terminadas, en el bloque 1 pegadas al muro del bloque 2 (pasada su puerta). El
  // id es la ubicacion real del stock donde quedan los bultos ya terminados.
  EXPEDICIONES.forEach((id, i) => {
    playas.push({ id, dock: null, kind: 'despacho', name: id === 'SUSMEDIOS' ? 'SUS MEDIOS' : id, x: WALL_B1_B2 - 0.7 - 3.2, z: 11 + i * 14.5, w: 3.2, d: 12.5, cols: 4, rows: 10 });
  });

  // Pilares entre playas del bloque 2, con sus dos mini-playas de 5 huecos (202A/202B ... 210A/210B).
  const pillars = [];
  const pillarSlots = [];
  const PILLAR_Z = pz(282.5);
  const rowsD = PILLAR_SLOT_COUNT * PILLAR_SLOT_PITCH;
  [102.1, 110.3, 118.5, 126.7, 134.9].forEach((Y, i) => {
    const x = px(Y);
    const num = 202 + i * 2;
    pillars.push({ id: `PIL-${num}`, x, z: PILLAR_Z });
    const base = { dock: null, x: x - PLAYA_PX / 2, w: PLAYA_PX, d: rowsD, cols: 1, rows: PILLAR_SLOT_COUNT };
    pillarSlots.push({ ...base, id: `${num}B`, kind: 'despacho', name: `Pilar ${num}B`, z: PILLAR_Z - rowsD });
    pillarSlots.push({ ...base, id: `${num}A`, kind: 'recepcion', name: `Pilar ${num}A`, z: PILLAR_Z });
  });

  const buffers = [];
  for (let a = 0; a < PLANT_AISLES; a++) {
    const slots = a >= BLOCK_AISLES ? CAB3_SLOTS : BUF_SLOTS; // las cabeceras del bloque 3 son de 3 huecos
    buffers.push({ id: `B${a + 1}D`, aisle: a, side: 'right', x: aisleX(a) - SIDE_OFF, slots });
    buffers.push({ id: `B${a + 1}I`, aisle: a, side: 'left', x: aisleX(a) + SIDE_OFF, slots });
  }

  const zEnd = pz(145.5) + 0.5; // pared del fondo (oeste en el plano)
  const x0 = px(186);
  const x1 = px(51.4);
  // Superficie de la nave: bloque 1, bloque 2 (con su zona de muelles) y bloque 3 (cuya fachada queda retranqueada).
  const floors = [
    { x0, x1: -2.7, z0: B1_DOCK_Z, z1: zEnd },
    { x0: -2.7, x1: 50, z0: DOCK_WALL_Z, z1: zEnd },
    { x0: 50, x1, z0: pz(270.75), z1: zEnd },
  ];
  const fachadaB3 = pz(270.75);
  const wall = (x0w, z0, x1w, z1) => ({ x0: x0w, z0, x1: x1w, z1 });
  const partitions = [
    wall(WALL_B1_B2 - 0.15, DOCK_WALL_Z, WALL_B1_B2 + 0.15, DOOR_B1_B2.z0),
    wall(WALL_B1_B2 - 0.15, DOOR_B1_B2.z1, WALL_B1_B2 + 0.15, zEnd),
    wall(WALL_B2_B3 - 0.15, fachadaB3, WALL_B2_B3 + 0.15, zEnd),
    wall(WALL_B2_B3, fachadaB3 - 0.15, DOOR_B2_B3.x0, fachadaB3 + 0.15),
    wall(DOOR_B2_B3.x1, fachadaB3 - 0.15, 50, fachadaB3 + 0.15),
  ];
  const walls = [
    { x0, z0: B1_DOCK_Z, x1: x0, z1: zEnd },
    { x0, z0: zEnd, x1, z1: zEnd },
    { x0: x1, z0: pz(270.75), x1, z1: zEnd },
    { x0: 50, z0: pz(270.75), x1, z1: pz(270.75) },
    { x0: 50, z0: LATERAL_DOCK.z, x1: 50, z1: pz(270.75) }, // abierto junto al carril de M3
    { x0: -2.7, z0: B1_DOCK_Z, x1: -2.7, z1: DOCK_WALL_Z },
  ];

  // Preparacion de pedidos (bloque 1): 8 mesas de consolidacion en cuadro (3 x 3 sin la del centro, numeradas en
  // sentido horario) y la hilera de colmenas junto a la playa 113. Van al fondo de las playas 113-122.
  // Cada persona trabaja DENTRO del cuadro, en el lado ancho de su mesa; `fuera` es donde dejan o cogen los demas.
  // Hueco entre mesas suficiente para entrar y salir del cuadro (las mesas son obstaculo, ver createNav).
  const MESA = { ancho: 1.6, fondo: 1.0, paso: 3.5, separacion: 0.8 };
  const CUADRO = { x: px(160), z: 52 };
  const zones = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([i, j], n) => {
    const lateral = j === 0; // las dos de los costados van giradas: su lado ancho mira al centro
    const w = lateral ? MESA.fondo : MESA.ancho;
    const d = lateral ? MESA.ancho : MESA.fondo;
    const cx = CUADRO.x + i * MESA.paso;
    const cz = CUADRO.z + j * MESA.paso;
    const lado = (s) => (lateral ? { x: cx + s * i * (w / 2 + MESA.separacion), z: cz } : { x: cx, z: cz + s * j * (d / 2 + MESA.separacion) });
    return { id: `MC${n + 1}`, kind: 'mesa', name: `MC ${n + 1}`, x: cx - w / 2, z: cz - d / 2, w, d, dentro: lado(-1), fuera: lado(1) };
  });
  zones.push({ id: 'COLMENAS', kind: 'colmena', name: 'Colmenas', x: px(156.3) - 0.5, z: pz(262.4), w: 1, d: 26.4 });

  const stalls = [];
  for (let x = x0 + 3; x < x1 - 2; x += 6) stalls.push({ id: `E${stalls.length + 1}`, x, z: STALL_Z, angle: STALL_ANGLE });

  return {
    docks,
    playas,
    pillars,
    pillarSlots,
    buffers,
    stalls,
    floors,
    walls,
    partitions,
    zones,
    centroMesas: { ...CUADRO }, // donde espera la persona que lleva las expediciones
    // Salida hacia lo que no se dibuja (miniload, consolidacion...): interior del bloque 1.
    externalDoor: { x: -12, z: CORRIDOR_Z + 18 },
    // Puerta de personal entre los muelles M14 y M15: por ahi se van a casa y por ahi vuelven a entrar.
    salida: { x: -0.8, z: -12 },
    externalDoor2: { x: 66, z: pz(270.75) + 1.5 },
    building: { x0, x1, z0: DOCK_WALL_Z, z1: zEnd },
    compound: { x0: x0 - 9, x1: x1 + 9, z0: -84, z1: zEnd + 4 },
    bulk: null,
    roads: { entryX: x0 - 5, exitX: x1 + 5, laneZ: LANE_Z },
    rackZ0: RACK_Z0,
    rackEnd: RACK_Z0 + (PLANT_BAYS - 0.5) * BAY_W,
  };
}
