import fsp from 'node:fs/promises';

/**
 * Lee solo las lineas NUEVAS que se han ido añadiendo a un fichero de log que crece sin parar (nunca se reescribe
 * entero, como s el events.json). Guarda el offset de bytes ya leido; si el fichero se ha hecho mas pequeño que
 * ese offset (rotacion de log), se vuelve a leer desde el principio.
 *
 * Con `fromEnd`, lo que ya hubiera en el fichero al empezar se salta: solo cuenta lo que se escriba a partir de
 * ese momento (para un log en vivo; si no, cada arranque reprocesaria de golpe todo lo ocurrido en el dia).
 *
 * Asincrono a proposito: el log de LUX esta en una unidad de red (T:\, por la VPN) y cada lectura puede tardar
 * varios segundos; en sincrono eso congelaba todo el servidor (animacion y envio de posiciones) ese tiempo.
 * Quien lo llame no debe lanzar una lectura mientras otra sigue en curso.
 */
export function createLogTailer(path, { fromEnd = false } = {}) {
  let offset = 0;
  let primed = !fromEnd;
  let partial = ''; // resto de la ultima linea incompleta, para pegarlo con lo que venga despues

  async function readNewLines() {
    let stat;
    try {
      stat = await fsp.stat(path);
    } catch {
      return []; // el fichero aun no existe o no es accesible: se reintenta en el siguiente sondeo
    }
    if (!primed) {
      primed = true;
      offset = stat.size;
      return [];
    }
    if (stat.size < offset) {
      offset = 0;
      partial = '';
    }
    if (stat.size === offset) return [];
    let fh;
    try {
      fh = await fsp.open(path, 'r');
      const length = stat.size - offset;
      const buf = Buffer.alloc(length);
      await fh.read(buf, 0, length, offset);
      offset = stat.size;
      const text = partial + buf.toString('utf8');
      const lines = text.split(/\r?\n/);
      partial = lines.pop() ?? '';
      return lines;
    } catch {
      return [];
    } finally {
      await fh?.close();
    }
  }

  return { readNewLines };
}
