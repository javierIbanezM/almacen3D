/**
 * Motor de tareas por tramos, compartido por la simulacion (demoSource.js) y por la fuente dirigida
 * por eventos reales (eventSource.js). Un trabajador (worker) ejecuta una lista de "tramos" (legs):
 *
 *   { label, points:[{x,z,rev?,nav?}], kind?:'pick'|'drop', wait?(s), standoff?, backoff?, fork?, lateral?, onArrive?, onEnd? }
 *
 *  - `nav:true` calcula la ruta A* (sin atravesar racks, paredes ni vallado) desde donde este el trabajador.
 *  - `standoff`: el trabajador se detiene esa distancia antes del punto, para que el palet que lleva en las
 *    horquillas quede justo sobre el objetivo (en vez de superponerse).
 *  - `backoff`: al terminar el tramo, el trabajador retrocede esa distancia (suelta o coge el palet y se aparta).
 *  - `onArrive` se dispara al LLEGAR (antes de la espera); `onEnd` al TERMINAR la espera (coger o dejar el palet
 *    lleva tiempo, con las horquillas en movimiento).
 *
 * `worker.assign(worker)` se llama cuando el trabajador esta libre (sin tramos pendientes) y debe devolver una
 * lista nueva de tramos, o `null` si no hay nada que hacer todavia.
 */
import { advance } from './world.js';

/** Crea el motor ligado a una cuadricula de navegacion concreta (una por almacen). */
export function createTaskEngine(nav) {
  function expand(w, leg) {
    const out = [];
    let cur = { x: w.x, z: w.z };
    for (const p of leg.points) {
      if (p.nav) out.push(...nav.path(cur, p).slice(1));
      else out.push({ x: p.x, z: p.z, rev: p.rev });
      cur = p;
    }
    if (leg.standoff && out.length) {
      const last = out[out.length - 1];
      const prev = out.length > 1 ? out[out.length - 2] : { x: w.x, z: w.z };
      const d = Math.hypot(last.x - prev.x, last.z - prev.z);
      if (d > leg.standoff + 0.2) {
        out[out.length - 1] = { x: last.x - ((last.x - prev.x) / d) * leg.standoff, z: last.z - ((last.z - prev.z) / d) * leg.standoff, rev: last.rev };
      } else if (d > 0.05) {
        out.pop();
        if (!out.length) out.push({ x: prev.x, z: prev.z });
      }
    }
    return out;
  }

  function finishLeg(w) {
    const leg = w.leg;
    leg.onEnd?.();
    w.leg = null;
    w.arrived = false;
    if (leg.backoff) {
      const h = w.heading;
      w.legs.unshift({ label: 'Retrocediendo', points: [{ x: w.x - Math.sin(h) * leg.backoff, z: w.z - Math.cos(h) * leg.backoff, rev: true }] });
    }
  }

  // Separacion minima entre dos NPCs para que no se superpongan visualmente al cruzarse. Orden total y
  // estable por `id` (en vez de por quien "llego primero" o por distancia al objetivo, que puede empatar o
  // cambiar de un tick a otro): evita que se bloqueen el uno al otro para siempre (un ciclo A espera a B
  // espera a A), a costa de que el de id "mayor" sea siempre el que ceda el paso si los dos coinciden ahi.
  // Solo se espera si el siguiente paso va HACIA el otro: alejarse o apartarse siempre se puede (si no, uno parado
  // junto a la boca de un pasillo dejaba a la trilateral clavada sin poder ni salir en direccion contraria).
  const MIN_WORKER_GAP = 1.3;
  function blockedByOther(w, others) {
    const next = w.path[0];
    if (!next) return false;
    const dx = next.x - w.x;
    const dz = next.z - w.z;
    for (const o of others) {
      if (o === w || o.x == null || String(o.id) >= String(w.id)) continue;
      // A uno que esta quieto (esperando trabajo, a pie en su tarea) no se le cede el paso: no se va a apartar y
      // dejaba parado al que venia hasta que se fuera a casa.
      if (o.path && o.path.length === 0) continue;
      const ox = o.x - w.x;
      const oz = o.z - w.z;
      if (Math.hypot(ox, oz) < MIN_WORKER_GAP && ox * dx + oz * dz > 0) return true;
    }
    return false;
  }

  /** `others`: el resto de NPCs activos ahora mismo (para no atravesarse entre ellos al moverse). */
  function stepWorker(w, dt, others = []) {
    if (w.leg && w.arrived) {
      if (w.wait > 0) {
        w.wait -= dt;
        return;
      }
      finishLeg(w);
    } else if (!w.leg && w.wait > 0) {
      w.wait -= dt;
      return;
    }
    if (!w.leg) {
      if (w.legs.length === 0) {
        w.action = 'Esperando';
        const task = w.assign(w);
        if (!task) return;
        w.legs = task;
      }
      w.leg = w.legs.shift();
      w.path = expand(w, w.leg);
      w.action = w.leg.label;
      w.arrived = false;
    }
    if (blockedByOther(w, others)) return; // otro NPC mas cerca: se espera un tick en vez de atravesarlo
    if (advance(w, w.speed * dt)) {
      w.arrived = true;
      w.leg.onArrive?.();
      w.wait = w.leg.wait ?? 0;
      if (w.wait <= 0) finishLeg(w);
    }
  }

  /** Altura de horquillas (m) y lado de trabajo de la trilateral (-1 derecha, +1 izquierda), para animarlos en el visor. */
  function forkOf(w) {
    if (w.role === 'trilateral') return w.leg?.fork ?? 0.3;
    if (w.leg && w.arrived) return w.leg.kind === 'pick' ? 0.17 : w.leg.kind === 'drop' ? 0.02 : w.carrying ? 0.17 : 0.02;
    return w.carrying ? 0.17 : 0.02;
  }
  const lateralOf = (w) => (w.leg && w.arrived ? (w.leg.lateral ?? 0) : 0);

  return { expand, finishLeg, stepWorker, forkOf, lateralOf };
}

/** Plantilla comun de un trabajador/NPC para el motor de tareas. */
export function mkWorker(id, name, role, x, z, speed, assign) {
  return { id, name, role, x, z, heading: 0, action: 'Esperando', carrying: false, path: [], legs: [], leg: null, arrived: false, wait: 0, speed, assign };
}
