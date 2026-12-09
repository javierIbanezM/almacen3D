const ELEV_PENALTY = 2;

/** Coste de recorrido equivalente de una ubicacion: distancia al anden + penalizacion por altura. */
export const travelCost = (p) => p.dist + ELEV_PENALTY * p.level;

const OCCUPIED = new Set(['occupied', 'reserved', 'alert']);

/**
 * Propuesta de reorganizacion: los pallets de mayor rotacion van a las ubicaciones de menor recorrido
 * (cerca del anden y a baja altura) y los de menor rotacion al fondo y arriba.
 * Asignar mayor frecuencia -> menor coste es optimo para este modelo de coste (desigualdad de reordenamiento).
 */
export function buildProposal(positions) {
  const pallets = positions.filter((p) => OCCUPIED.has(p.status) && p.sku);
  // La rotacion es de la REFERENCIA: se reparte entre sus palets (con 10 palets, a cada uno se va 1/10 de las veces).
  // En datos reales `sku` es el HU de cada palet y la referencia va en `ref`; en la simulacion, `sku` ya es el producto.
  const refOf = (p) => p.ref ?? p.sku;
  const perRef = new Map();
  for (const p of pallets) perRef.set(refOf(p), (perRef.get(refOf(p)) ?? 0) + 1);

  const items = pallets
    .map((p) => ({ pos: p, freq: p.rot / perRef.get(refOf(p)) }))
    .sort((a, b) => b.freq - a.freq || a.pos.id.localeCompare(b.pos.id));
  const targets = positions.filter((p) => p.status !== 'blocked').sort((a, b) => travelCost(a) - travelCost(b) || a.id.localeCompare(b.id));

  const km = (freq, cost) => (freq * 2 * cost) / 1000;
  const stageStats = { A: { moves: 0, saved: 0, gold: 0 }, B: { moves: 0, saved: 0, gold: 0 }, C: { moves: 0, saved: 0, gold: 0 } };
  const goldCut = targets.length ? travelCost(targets[Math.floor(targets.length * 0.2)]) : 0;
  const proposed = {};
  const moves = [];
  let kmCurrent = 0;
  let kmProposed = 0;

  items.forEach((it, i) => {
    const from = it.pos;
    const to = targets[i];
    const cur = travelCost(from);
    const next = travelCost(to);
    kmCurrent += km(it.freq, cur);
    kmProposed += km(it.freq, next);
    proposed[to.id] = { sku: from.sku, desc: from.desc, client: from.client, rot: from.rot, abc: from.abc, from: from.id };
    if (to.id === from.id) return;
    const saved = km(it.freq, cur - next);
    const st = stageStats[from.abc] ?? stageStats.C;
    st.moves += 1;
    st.saved += saved;
    if (from.abc === 'C' && cur <= goldCut) st.gold += 1;
    moves.push({ sku: from.sku, desc: from.desc, from: from.id, to: to.id, kmSaved: Math.round(saved * 10) / 10 });
  });

  const totalSaved = kmCurrent - kmProposed;
  const share = (s) => (totalSaved > 0 ? Math.round((s / totalSaved) * 1000) / 10 : 0);
  moves.sort((a, b) => b.kmSaved - a.kmSaved);

  return {
    summary: {
      kmCurrent: Math.round(kmCurrent),
      kmProposed: Math.round(kmProposed),
      savingPct: kmCurrent > 0 ? Math.round((totalSaved / kmCurrent) * 1000) / 10 : 0,
      moves: moves.length,
      pallets: items.length,
    },
    stages: [
      { key: 'A', title: 'Clase A al frente y abajo', moves: stageStats.A.moves, sharePct: share(stageStats.A.saved), note: null },
      { key: 'B', title: 'Clase B al centro', moves: stageStats.B.moves, sharePct: share(stageStats.B.saved), note: null },
      {
        key: 'C',
        title: 'Clase C al fondo y arriba',
        moves: stageStats.C.moves,
        sharePct: share(stageStats.C.saved),
        note: `libera ${stageStats.C.gold} posiciones de oro`,
      },
    ],
    topMoves: moves.slice(0, 50),
    proposed,
  };
}
