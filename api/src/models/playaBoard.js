/**
 * Ocupacion HUECO A HUECO de las playas: que palet hay en cada hueco, para que se llenen y se vacien por el lado
 * real de cada tipo de playa (el hueco 0 es el mas cercano al muelle; el ultimo, el mas cercano a las estanterias):
 *
 *  - Entrada (E2xx, kind 'rec'): la descarga del camion deja empezando por las ESTANTERIAS, y las transpaletas que
 *    la llevan a cabecera cogen primero tambien por las estanterias.
 *  - Salida (S2xx, kind 'des'): la preparacion de la expedicion deja empezando por el MUELLE, y la carga del camion
 *    coge primero tambien por el muelle.
 *
 * Cada hueco ocupado guarda un `token`: el HU del palet, o un palet "fantasma" ('~1', '~2'...) que un operario de
 * carga/descarga ha dejado pero stockSGADet aun no refleja. Estados: 'incoming' (reservado: el NPC va de camino y
 * aun no se ve), 'placed' (se ve) y 'outgoing' (un NPC va a por el: se sigue viendo hasta que lo coge).
 */
/** Alturas maximas en que se apilan los palets que no caben en el suelo de una playa (solo se dibujan; ningun NPC los toca). */
export const MAX_PLAYA_LEVELS = 8;

export function createPlayaBoard(capOf, maxLevels = MAX_PLAYA_LEVELS) {
  const boards = new Map(); // playaId -> Array<{token, kind, state, at} | null>
  // Pisos 2..maxLevels de cada playa: uppers.get(id)[l-1][slot] = {token, kind} encima del palet del piso l (los del suelo estan en `boards`).
  const uppers = new Map();
  function upper(playaId, cap) {
    let u = uppers.get(playaId);
    if (!u) {
      u = Array.from({ length: Math.max(0, maxLevels - 1) }, () => new Array(cap).fill(null));
      uppers.set(playaId, u);
    }
    return u;
  }
  let ghostSeq = 0;

  function board(playaId) {
    let b = boards.get(playaId);
    if (!b) {
      b = new Array(capOf(playaId)).fill(null);
      boards.set(playaId, b);
    }
    return b;
  }

  /** Orden en que se usan los huecos: entrada desde las estanterias, salida desde el muelle. */
  function order(cap, kind) {
    const idx = Array.from({ length: cap }, (_, i) => i);
    return kind === 'rec' ? idx.reverse() : idx;
  }

  const isGhost = (token) => typeof token === 'string' && token.startsWith('~');

  return {
    newGhost: () => `~${++ghostSeq}`,

    /** Reserva el siguiente hueco libre donde se va a dejar un palet; null si la playa esta llena. */
    reserveDrop(playaId, token, kind, now = Date.now()) {
      const b = board(playaId);
      for (const i of order(b.length, kind)) {
        if (!b[i]) {
          b[i] = { token, kind, state: 'incoming', at: now };
          return i;
        }
      }
      return null;
    },

    /**
     * El NPC ya ha dejado el palet: a partir de ahora se ve. Durante un margen (`npcGraceMs` en sync) se mantiene
     * aunque stockSGADet aun no lo tenga ahi: el WMS confirma el movimiento con algo de retraso.
     */
    placed(playaId, slot, now = Date.now()) {
      const s = board(playaId)[slot];
      if (s && s.state === 'incoming') Object.assign(s, { state: 'placed', at: now, npc: true });
    },

    /**
     * Elige el palet que se va a coger: el del HU indicado si esta en la playa (el operario sabe cual coge) o, si no,
     * el primero por el lado que toca. Queda 'outgoing' (se sigue viendo) hasta `picked`. null si no hay ninguno.
     */
    reservePick(playaId, kind, hu = null) {
      const b = board(playaId);
      let i = hu ? b.findIndex((s) => s && s.token === hu && s.state === 'placed') : -1;
      if (i < 0) i = order(b.length, kind).find((j) => b[j]?.state === 'placed' && b[j].kind === kind) ?? -1;
      if (i < 0) i = order(b.length, kind).find((j) => b[j]?.state === 'placed') ?? -1;
      if (i < 0) return null;
      b[i].state = 'outgoing';
      return { slot: i, token: b[i].token };
    },

    /** El NPC ya lo ha cogido: el hueco queda libre. */
    picked(playaId, slot) {
      const b = board(playaId);
      if (b[slot]?.state === 'outgoing') b[slot] = null;
    },

    /**
     * Ajusta la playa al stock real (`rows`: [{hu, kind}] que stockSGADet tiene ahora en ella, sin los que un NPC
     * tiene entre manos). Un palet visible que ya no esta en el stock se quita; uno nuevo del stock ocupa el hueco
     * de un fantasma de su mismo tipo (era el mismo palet, que el stock aun no reflejaba) o, si no hay, el siguiente
     * hueco libre por su lado. Los reservados ('incoming'/'outgoing') no se tocan: un NPC esta trabajando con ellos,
     * salvo si llevan mas de `staleMs` sin completarse (el NPC no llego a terminar).
     */
    sync(playaId, rows, now = Date.now(), staleMs = 5 * 60_000, npcGraceMs = 2 * 60_000) {
      const b = board(playaId);
      const up = upper(playaId, b.length);
      const real = new Map(rows.map((r) => [r.hu, r.kind]));
      // Pisos de arriba: se quitan los que ya no estan en el stock y los que se quedaron sin palet debajo bajan.
      for (const layer of up) for (let i = 0; i < layer.length; i++) if (layer[i] && !real.has(layer[i].token)) layer[i] = null;
      for (let i = 0; i < b.length; i++) {
        const s = b[i];
        if (!s) continue;
        if (s.state !== 'placed') {
          if (now - s.at > staleMs) b[i] = null;
          continue;
        }
        if (isGhost(s.token)) continue;
        if (real.has(s.token)) s.npc = false; // el stock ya lo confirma
        else if (!s.npc || now - s.at > npcGraceMs) b[i] = null;
      }
      // Los que se quedaron sin palet debajo (se fue del suelo) bajan.
      for (let i = 0; i < b.length; i++) {
        if (!b[i] && up[0]?.[i]) {
          const t = up[0][i];
          b[i] = { token: t.token, kind: t.kind, state: 'placed', at: now };
          up[0][i] = null;
        }
        for (let l = 0; l < up.length - 1; l++) if (!up[l][i] && up[l + 1][i]) [up[l][i], up[l + 1][i]] = [up[l + 1][i], null];
      }
      const onBoard = new Set(b.filter(Boolean).map((s) => s.token));
      for (const layer of up) for (const c of layer) if (c) onBoard.add(c.token);
      // Los de salida van los ultimos: asi, al apilar, quedan encima y no enterrados bajo los de entrada.
      for (const [hu, kind] of [...real].sort((x, y) => (x[1] === 'des') - (y[1] === 'des'))) {
        if (onBoard.has(hu)) continue;
        const ghosts = b
          .map((s, i) => ({ s, i }))
          .filter(({ s }) => s && s.state === 'placed' && isGhost(s.token) && s.kind === kind)
          .sort((x, y) => x.s.at - y.s.at);
        if (ghosts.length) {
          b[ghosts[0].i] = { token: hu, kind, state: 'placed', at: now };
          continue;
        }
        const free = order(b.length, kind).find((j) => !b[j]);
        if (free !== undefined) {
          b[free] = { token: hu, kind, state: 'placed', at: now };
          continue;
        }
        // Suelo lleno (la playa de entrada suele tener muchos mas palets en stock que huecos): se apila encima, piso a piso,
        // por el mismo lado que toca a su tipo.
        stack: for (let l = 0; l < up.length; l++) {
          for (const j of order(b.length, kind)) {
            const below = l === 0 ? (b[j]?.state !== 'incoming' ? b[j] : null) : up[l - 1][j];
            // Encima de un palet de salida no se apila nada de entrada: tiene que verse.
            if (below && !up[l][j] && !(kind === 'rec' && below.kind === 'des')) {
              up[l][j] = { token: hu, kind };
              break stack;
            }
          }
        }
      }
    },

    /** Palets que se ven ahora en la playa: [{slot, token, kind}] (los que un NPC va a coger tambien se ven). */
    view(playaId) {
      return board(playaId)
        .map((s, slot) => (s && s.state !== 'incoming' ? { slot, token: s.token, kind: s.kind } : null))
        .filter(Boolean);
    },

    /** Palets apilados encima de los del suelo (solo visual): [{slot, token, kind, level}], level 1 = el primer piso de arriba. */
    stacked(playaId) {
      const out = [];
      (uppers.get(playaId) ?? []).forEach((layer, l) => layer.forEach((c, slot) => c && out.push({ slot, token: c.token, kind: c.kind, level: l + 1 })));
      return out;
    },

    /** Hueco donde esta ahora un palet (por su HU) en cualquier playa, o null. */
    locate(token) {
      for (const [playaId, b] of boards) {
        const slot = b.findIndex((s) => s && s.token === token);
        if (slot >= 0) return { playaId, slot };
      }
      return null;
    },

    playaIds: () => [...boards.keys()],
    isGhost,
  };
}
