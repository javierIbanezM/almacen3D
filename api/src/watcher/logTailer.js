import fs from 'node:fs';

/**
 * Lee solo las lineas NUEVAS que se han ido añadiendo a un fichero de log que crece sin parar (nunca se reescribe
 * entero, como s el events.json). Guarda el offset de bytes ya leido; si el fichero se ha hecho mas pequeño que
 * ese offset (rotacion de log), se vuelve a leer desde el principio.
 */
export function createLogTailer(path) {
  let offset = 0;
  let partial = ''; // resto de la ultima linea incompleta, para pegarlo con lo que venga despues

  function readNewLines() {
    let stat;
    try {
      stat = fs.statSync(path);
    } catch {
      return []; // el fichero aun no existe o no es accesible: se reintenta en el siguiente sondeo
    }
    if (stat.size < offset) {
      offset = 0;
      partial = '';
    }
    if (stat.size === offset) return [];
    let fd;
    try {
      fd = fs.openSync(path, 'r');
      const length = stat.size - offset;
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, offset);
      offset = stat.size;
      const text = partial + buf.toString('utf8');
      const lines = text.split(/\r?\n/);
      partial = lines.pop() ?? '';
      return lines;
    } catch {
      return [];
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  return { readNewLines };
}
