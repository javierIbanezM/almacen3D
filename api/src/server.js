import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createDemoSource } from './models/sources/demoSource.js';
import { createEventSource } from './models/sources/eventSource.js';
import { createSqlSource } from './models/sources/sqlSource.js';
import { createWarehouseModel } from './models/warehouseModel.js';
import { createWarehouseController } from './controllers/warehouseController.js';
import { createStreamController } from './controllers/streamController.js';
import { createRoutes } from './routes.js';

const env = process.env;
const PORT = Number(env.PORT ?? 3001);
// La simulacion avanza 4 veces por segundo para que el movimiento sea fluido; SQL Server se consulta como mucho 1 vez por segundo.
const POLL_MS = Math.max(env.SOURCE === 'sql' ? 1000 : 100, Number(env.POLL_MS ?? 250));

const layoutEnv = { aisles: Number(env.AISLES ?? 20), bays: Number(env.BAYS ?? 131), levels: Number(env.LEVELS ?? 11) };
const source =
  env.SOURCE === 'sql'
    ? createSqlSource(env)
    : env.SOURCE === 'events'
      ? createEventSource({ ...layoutEnv, file: env.EVENTS_FILE ?? './data/events.json' })
      : createDemoSource(layoutEnv);

const model = createWarehouseModel(source, POLL_MS / 1000);

// Si la fuente no arranca (VPN cortada, contraseña de la base de datos caducada...) NO se cierra el proceso: se
// reintenta cada RETRY_MS y arranca sola en cuanto vuelva a poder conectar. Antes se cerraba y no habia quien lo
// relanzara, y el navegador se quedaba enseñando el ultimo estado como si fuera en vivo.
const RETRY_MS = Number(env.START_RETRY_MS ?? 15000);
for (let attempt = 1; ; attempt++) {
  try {
    await model.init();
    break;
  } catch (err) {
    console.error(`\nNo se pudo iniciar la fuente "${source.mode}" (intento ${attempt}): ${err.message}`);
    if (source.mode === 'sql') {
      console.error('Revisa en api/.env: DB_SERVER, DB_NAME, DB_USER, DB_PASSWORD (una cuenta caducada tambien da este error), la VPN, y que ese usuario tenga permiso de SELECT sobre dbo.stockSGADet.');
    }
    console.error(`Se reintenta en ${Math.round(RETRY_MS / 1000)} s.`);
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
}

const stream = createStreamController(model, POLL_MS);
const app = express();
app.use(cors({ origin: env.CORS_ORIGIN ?? 'http://localhost:5173' }));
app.use('/api', createRoutes(createWarehouseController(model), stream));

stream.start();
app.listen(PORT, () => console.log(`API almacen3d (${model.mode}) en http://localhost:${PORT}`));
