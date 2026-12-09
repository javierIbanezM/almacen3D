/**
 * Convierte los pasos de una tarea de trilateral del log de LUX (ver parseTrilateralStep en
 * watcher/movementWatcher.js) en acciones de la trilateral de ese pasillo, en el momento en que el operario
 * hace cada cosa, en vez de animar el movimiento completo solo al final. Secuencias reales (produccion,
 * 30-nov-2026):
 *
 *  - Picking / Reponer (rack -> cabecera): UBICACION_ORIGEN (ubicacion 602... o, 2 de cada 3 veces, el HU del
 *    palet) -> CANTIDAD -> MOVIMIENTO -> CABECERA (unos segundos despues del MOVIMIENTO).
 *      UBICACION_ORIGEN -> va al hueco · CANTIDAD -> coge · MOVIMIENTO -> baja a la boca · CABECERA -> deja.
 *  - Ubicar (cabecera -> rack): HU (puede escanear varios; vale el ultimo) -> UBICACION 602... -> MOVIMIENTO.
 *      UBICACION -> coge el palet en la cabecera de entrada y sube al hueco · MOVIMIENTO -> lo deja y vuelve.
 *  - Menu (p_wm_trilateral) INICIAR_TAREA: empieza otra tarea en ese terminal; si la anterior quedo a medias
 *    (el operario volvio atras), la trilateral vuelve a la boca del pasillo sin carga.
 *
 * Los pasos se agrupan por TERMINAL, no por @identificador: el paso HU lleva un identificador distinto al de
 * UBICACION/MOVIMIENTO de la misma tarea (confirmado en produccion).
 *
 * `step(s)` devuelve true cuando el paso es el MOVIMIENTO de una tarea que este driver ya esta animando: quien
 * llama no debe resolver ese movimiento por otra via (p_visorMovimiento), o se animaria dos veces. Si el
 * driver no puede seguir la tarea (p.ej. el origen es una etiqueta WH.../TAS... que no esta en el stock),
 * devuelve false y el movimiento sigue su camino de siempre.
 *
 * @param {object} deps
 * @param {(valor: string) => {aisle:number, side:number, bay:number, level:number, ubic:string} | null} deps.resolveRack
 *   ubicacion de rack de una ubicacion 602... o de un HU que este ahora mismo en estanteria; null si no.
 * @param {(valor: string) => {aisle:number, side:'left'|'right'} | null} deps.resolveCab  cabecera "CAB2R1" o null.
 * @param {(action: object) => void} deps.act  ejecuta una accion sobre la trilateral de `action.aisle`.
 */
export function createTrilateralDriver({ resolveRack, resolveCab, act, staleMs = 15 * 60_000 }) {
  const byTerminal = new Map();

  /** La tarea de ese terminal queda a medias: la trilateral vuelve a la boca y suelta lo que llevara. */
  function abandon(key) {
    const c = byTerminal.get(key);
    byTerminal.delete(key);
    if (c && c.aisle !== null && c.phase !== 'idle') act({ type: 'abort', aisle: c.aisle, hu: c.carriedHu, usuario: c.usuario });
  }

  return function step(s, now = Date.now()) {
    for (const [k, c] of byTerminal) if (now - c.at > staleMs) abandon(k);
    const key = s.terminal ?? s.usuario ?? '?';

    if (s.proc === 'menu') {
      if (s.estado === 'INICIAR_TAREA') abandon(key);
      return false;
    }

    let c = byTerminal.get(key);
    if (c && c.proc !== s.proc) {
      abandon(key);
      c = undefined;
    }
    if (!c) {
      c = { proc: s.proc, usuario: s.usuario, aisle: null, rack: null, hu: null, carriedHu: null, qty: 0, phase: 'idle', at: now };
      byTerminal.set(key, c);
    }
    c.at = now;
    c.usuario = s.usuario ?? c.usuario;
    const base = { usuario: c.usuario };

    if (s.proc === 'ubicar') {
      if (s.estado === 'HU' && s.valor) {
        c.hu = s.valor;
        return false;
      }
      if (s.estado === 'UBICACION' && s.valor) {
        const loc = resolveRack(s.valor);
        if (!loc || (c.phase !== 'idle' && loc.aisle !== c.aisle)) return false; // 603... u otra calle a medias
        if (c.phase === 'idle') {
          c.aisle = loc.aisle;
          c.carriedHu = c.hu;
          act({ type: 'pickCab', aisle: loc.aisle, side: 'left', hu: c.hu, ...base });
        }
        c.rack = loc;
        c.phase = 'toRack';
        act({ type: 'goBay', aisle: loc.aisle, bay: loc.bay, level: loc.level, ubic: loc.ubic, label: `Subiendo a ${loc.ubic}`, ...base });
        return false;
      }
      if (s.estado === 'MOVIMIENTO') {
        if (c.phase !== 'toRack') return false;
        act({ type: 'dropRack', aisle: c.aisle, side: c.rack.side, bay: c.rack.bay, level: c.rack.level, ubic: c.rack.ubic, hu: c.carriedHu, ...base });
        act({ type: 'goMouth', aisle: c.aisle, label: 'Volviendo a la entrada del pasillo', ...base });
        byTerminal.delete(key);
        return true;
      }
      return false;
    }

    // picking / reponer: rack -> cabecera
    // Picking de parte de un palet: el origen llega como BAUL (el contenedor/HU del palet; el baul nuevo "EXP..." y las
    // etiquetas largas no resuelven a ningun hueco de estanteria y se ignoran).
    if ((s.estado === 'UBICACION_ORIGEN' || s.estado === 'BAUL') && s.valor) {
      if (c.phase === 'carrying' || c.phase === 'toCab') return false; // ya cogio: un escaneo de mas no cambia nada
      const loc = resolveRack(s.valor);
      if (!loc) return false;
      if (c.aisle !== null && loc.aisle !== c.aisle) act({ type: 'abort', aisle: c.aisle, hu: null, ...base });
      c.aisle = loc.aisle;
      c.rack = loc;
      c.phase = 'atRack';
      act({ type: 'goBay', aisle: loc.aisle, bay: loc.bay, level: loc.level, ubic: loc.ubic, label: `Yendo a ${loc.ubic}`, ...base });
      return false;
    }
    if (s.estado === 'CANTIDAD') {
      if (c.phase !== 'atRack') return false;
      c.qty = Number(s.valor) || 0;
      c.phase = 'carrying';
      act({ type: 'pickRack', aisle: c.aisle, side: c.rack.side, bay: c.rack.bay, level: c.rack.level, ubic: c.rack.ubic, qty: c.qty, ...base });
      return false;
    }
    if (s.estado === 'MOVIMIENTO') {
      if (c.phase !== 'atRack' && c.phase !== 'carrying') return false;
      if (c.phase === 'atRack') act({ type: 'pickRack', aisle: c.aisle, side: c.rack.side, bay: c.rack.bay, level: c.rack.level, ubic: c.rack.ubic, qty: 0, ...base });
      c.phase = 'toCab';
      act({ type: 'goMouth', aisle: c.aisle, label: 'Llevando a cabecera', ...base });
      return true;
    }
    if (s.estado === 'CABECERA') {
      if (c.phase !== 'toCab') return false;
      const cab = resolveCab(s.valor);
      // Cabecera de otra calle, de otra zona (CAB3) o mal tecleada ("CSB21"): se deja igual en la boca de la
      // propia calle, que es donde esta la trilateral (nunca sale de su pasillo).
      const side = cab && cab.aisle === c.aisle ? cab.side : 'right';
      act({ type: 'dropCab', aisle: c.aisle, side, cab: s.valor, ...base });
      byTerminal.delete(key);
      return false;
    }
    return false;
  };
}
