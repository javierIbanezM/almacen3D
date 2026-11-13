# WMS 3D · Almacén 3D

Visor 3D de bodega en tiempo real con arquitectura MVC: racks, muelles, patio de maniobras con camiones, playas de recepción/despacho, grúas y operarios que se mueven por rutas reales (sin atravesar racks, paredes ni vallado), mapa de calor por rotación y propuesta de reorganización ABC. Versión genérica con datos simulados; el adaptador SQL Server está listo.

## Arrancar

```bash
npm run install:all           # una vez
npm run dev:api               # http://localhost:3001  (copia api/.env.example a api/.env)
npm run dev:web               # http://localhost:5173
```

Si el puerto 3001 o 5173 está ocupado por una ejecución anterior, ciérrala primero.

## Qué incluye

- **Modos:** Ocupación (estados), Mapa de calor (rotación mov/mes) y Propuesta de orden (reorganización por rotación ABC con ahorro de recorrido, plan por etapas y movimientos de mayor impacto).
- **Estanterías:** 20 pasillos rotulados **A a T**, cada uno con dos lados (D derecha, I izquierda según entra la trilateral). Cada lado tiene posiciones **1 a 131 en módulos de 3 palés de punta** (un bastidor cada 3 palés) y **hasta 11 alturas**. Código de ubicación: `PASILLO-LADO-POSICIÓN-ALTURA`, p. ej. `C-D-045-03`. Cada hueco muestra su palet de madera con la carga encima.
- **Operativa (todo con rutas reales, nada atraviesa racks, paredes ni vallado):**
  - **Camiones:** entran por la carretera, maniobran en el patio, **aparcan de culo** en su muelle (descarga a la izquierda, carga a la derecha) y **salen de cara**. Esperan en plazas del patio si no hay muelle libre.
  - **Playas:** una por muelle, **en vertical, alineada con su camión** (misma dirección), de **33 palés europeos** (11 filas x 3). Entre el culo del camión y la playa hay un apron de maniobra, y entre la playa y las entradas de pasillo queda la calle frontal.
  - **Pedidos de tamaño variable:** cada camión trae o se lleva entre 8 y 33 palés. **Cada palé que entra o sale se ve dentro del remolque** (13,6 m, 11 filas de 3). Un camión de carga solo se va con su pedido completo; uno de descarga, cuando queda vacío.
  - **Entrada de cada pasillo:** a la derecha de la trilateral, zona de **6 palés** de entrada; a la izquierda, zona de **6 palés** de salida de pedidos. Funcionan como cola.
  - **Trilaterales (naranja):** una por pasillo; no salen de él, siempre miran hacia el fondo y retroceden. Suben las horquillas al nivel, las giran hacia el rack y meten o sacan el palé.
  - **Transpaletas eléctricas con persona encima:** azul carga el camión desde la playa de su muelle · verde coge un palé real de la salida del pasillo y lo deja en la playa del camión que se está cargando · rojo lleva palés de la playa de recepción a la entrada del pasillo · violeta descarga el camión a la playa. Entran de frente en el camión y salen marcha atrás mirando al interior; tras dejar o coger un palé **retroceden y se van**.
  - **Amarillo (a pie, una persona):** va de playa en playa dando de alta la mercancía (una fila de hasta 3 palés por parada).
- **Movimiento fluido:** la simulación avanza 4 veces por segundo y el visor interpola de forma continua entre muestras, así que no va a trompicones.
- **Interfaz:** cabecera con modos, "Iluminar vacías" y "Grúas" (trilaterales), panel izquierdo por modo con leyenda de colores y actividad en vivo, ficha de la ubicación con módulo y mapas de posiciones, y barra de vistas (Planta, 3D, Isométrico, Andenes, Pasillo, zoom). Vista inicial por URL: `?cam=x,y,z,tx,ty,tz`.

## Estructura MVC

```
api/src
  models/        warehouseModel.js (acceso a datos), domain.js (ABC, KPIs, ids), world.js (geometria + navegacion A*),
                 catalog.js (SKUs y rotacion), optimizer.js (propuesta),
                 sources/demoSource.js (simulacion) y sources/sqlSource.js (SQL Server)
  controllers/   warehouseController.js (REST), streamController.js (SSE en vivo)
  views/         warehouseView.js (serializa JSON/SSE)
  routes.js, server.js
web/src
  models/        types.ts, geometry.ts, colors.ts, views.ts
  controllers/   useWarehouse.ts (datos en vivo), useOptimizer.ts, useWarehouseController.ts (modo, filtros, seleccion, camara)
  views/         App, Header, LeftPanel, RightPanel, CameraBar, Scene, Entities, Environment, styles.css
```

Endpoints: `/api/state`, `/api/stream` (SSE), `/api/optimizer`, `/api/kpis`, `/api/layout`, `/api/buscar?q=`, `/api/health`.

## Conectar tu base de datos

1. Adapta `api/db/schema.sql`: solo hay que redefinir la vista `dbo.vw_bodega_posiciones` con tus tablas (incluye cliente y rotación mov/mes por SKU).
2. En `api/.env`: `SOURCE=sql` y las variables `DB_*` (usuario con SELECT únicamente).
3. `mssql` requiere Node 20.19+ o 22+ (con Node 20.12 solo funciona el modo demo).
4. Camiones, operarios y playas hoy son simulados; con tus datos se alimentan desde tablas equivalentes (`getEntities` en `sqlSource.js`). Falta también cargar tu plano (pasillos, racks, muelles) en lugar de la geometría generada.

## Pruebas

```bash
cd api && npm test    # 18 pruebas: navegación sin colisiones, simulación, optimizador, dominio
cd web && npm run build
```
