import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createDemoSource } from './models/sources/demoSource.js';
import { createSqlSource } from './models/sources/sqlSource.js';
import { createWarehouseModel } from './models/warehouseModel.js';
import { createWarehouseController } from './controllers/warehouseController.js';
import { createStreamController } from './controllers/streamController.js';
import { createRoutes } from './routes.js';

const env = process.env;
const PORT = Number(env.PORT ?? 3001);
// La simulacion avanza 4 veces por segundo para que el movimiento sea fluido; SQL Server se consulta como mucho 1 vez por segundo.
const POLL_MS = Math.max(env.SOURCE === 'sql' ? 1000 : 100, Number(env.POLL_MS ?? 250));

const source =
  env.SOURCE === 'sql'
    ? createSqlSource(env)
    : createDemoSource({
        aisles: Number(env.AISLES ?? 20),
        bays: Number(env.BAYS ?? 131),
        levels: Number(env.LEVELS ?? 11),
      });

const model = createWarehouseModel(source, POLL_MS / 1000);
await model.init();

const stream = createStreamController(model, POLL_MS);
const app = express();
app.use(cors({ origin: env.CORS_ORIGIN ?? 'http://localhost:5173' }));
app.use('/api', createRoutes(createWarehouseController(model), stream));

stream.start();
app.listen(PORT, () => console.log(`API almacen3d (${model.mode}) en http://localhost:${PORT}`));
