# Estado del Proyecto · WMS 3D (`almacen3d`)

Documento de referencia para retomar el desarrollo sin empezar desde cero. Resume todo lo que ya está implementado en el repositorio, lo que queda pendiente para entorno real (SQL Server) y las optimizaciones recomendadas para mejorar fluidez y eficiencia.

---

## 1. Arquitectura General

El proyecto sigue una arquitectura **MVC desacoplada** dividida en dos paquetes independientes (`api/` y `web/`):

- **Backend (`api/`)**: Node.js (ESM) + Express + `mssql` + SSE (`Server-Sent Events`), puerto `3001`.
  - Avanza la simulación a **4 Hz** (`POLL_MS = 250 ms` en modo `demo`; mínimo `1000 ms` en modo `sql`).
- **Frontend (`web/`)**: React 18 + TypeScript + Vite + Three.js (`@react-three/fiber` y `@react-three/drei`), puerto `5173`.
  - Recibe el estado inicial vía REST y las actualizaciones en tiempo real por SSE (`/api/stream`), interpolando continuamente el movimiento entre ticks.

---

## 2. Qué está hecho actualmente

### 2.1 Backend (`api/src/`)
- **Servidor y rutas** (`server.js`, `routes.js`):
  - Endpoints activos: `/api/health`, `/api/state`, `/api/layout`, `/api/kpis`, `/api/optimizer`, `/api/buscar?q=`, `/api/stream`.
  - Configuración por variables de entorno (`SOURCE=demo|sql`, `AISLES`, `BAYS`, `LEVELS`, `POLL_MS`, `CORS_ORIGIN`, `DB_*`).
- **Modelo y dominio** (`models/warehouseModel.js`, `models/domain.js`, `models/catalog.js`):
  - Nomenclatura estándar de ubicaciones `PASILLO-LADO-POSICION-ALTURA` (ej. `C-D-045-03`).
  - Clasificación **ABC** por rotación acumulada (`A` ≤ 80%, `B` ≤ 95%, `C` resto).
  - Cálculo de KPIs globales (ocupación útil, conteo por estado: `free`, `occupied`, `reserved`, `blocked`, `alert`, y métricas operativas en vivo).
  - Caché de 5 s para la propuesta de optimización.
- **Geometría y navegación sin colisiones** (`models/world.js`):
  - Layout frontal paramétrico: muelles de carga/descarga (hasta 14), playas de 33 palés (`11 × 3`) alineadas con cada muelle, zonas de entrada/salida de pasillo (6 palés por lado), plazas de espera en patio, carreteras y zona de bultos en el suelo.
  - Navegación **A\*** (`createNav`) con `MinHeap` sobre cuadrícula de `0.8 m` + suavizado por línea de vista (`lineClear`) y chaflán (`chamfer`). Bloquea racks, bultos y pared de muelles (solo permite cruzar por las puertas).
- **Simulación operativa completa** (`models/sources/demoSource.js`):
  - Escala por defecto: **20 pasillos (A–T) × 2 lados × 131 bahías × 11 alturas = 57.640 ubicaciones**.
  - **Camiones** (hasta 24 simultáneos, pedidos de 8 a 33 palés): entran por carretera, esperan en plazas del patio si no hay muelle libre, aparcan de culo y salen de cara. Los palés dentro del remolque se muestran en tiempo real.
  - **Operarios y maquinaria**:
    - 20 **Trilaterales** (naranja, 1 por pasillo): operan solo dentro de su pasillo, miran al fondo, suben horquillas al nivel y giran lateralmente al rack.
    - **Transpaletas eléctricas con operario**: 5 de carga (azul), 5 de descarga (violeta), 6 de pedidos (verde), 6 de ubicación (rojo). Entran de frente al camión y salen marcha atrás.
    - 1 **Receptor a pie** (amarillo): recorre playas de recepción dando de alta la mercancía.
- **Optimizador ABC** (`models/optimizer.js`):
  - Calcula ahorro de recorrido (`dist + 2 * level`), plan en 3 etapas y top 8 movimientos de mayor impacto.
- **Adaptador SQL Server** (`models/sources/sqlSource.js`, `api/db/schema.sql`):
  - Lee la vista `dbo.vw_bodega_posiciones` con polling incremental por `ultima_mod`.
- **Pruebas** (`api/test/`):
  - **18 pruebas** unitarias y de simulación (`cd api && npm test`) verificando dominio, navegación sin colisiones, capacidades y flujo de simulación (todas pasando).

### 2.2 Frontend (`web/src/`)
- **Controladores** (`web/src/controllers/`):
  - `useWarehouse.ts`: carga `/api/state` y se suscribe a `/api/stream` (SSE) aplicando actualización parcial de `positions` y calculando el intervalo real entre ticks con EMA para suavizar la interpolación.
  - `useOptimizer.ts`: consulta `/api/optimizer` al activar el modo propuesta.
  - `useWarehouseController.ts`: gestiona modos (`occupancy`, `heat`, `proposal`), filtros por estado y zona, selección, hover, comandos de cámara y parámetro de URL `?cam=x,y,z,tx,ty,tz`.
- **Escena 3D y entidades** (`web/src/views/`):
  - `Scene.tsx`: `Racks` con 3 `InstancedMesh` (montantes, protectores, largueros) y `Boxes` con 2 `InstancedMesh` (~57.640 palés/cargas) + **raycast propio** por *bounding box* de cada rack.
  - `Environment.tsx`: nave, recinto, vallado, farolas, señalización de patio/apron, zona de bultos y árboles instanciados, más textos en el suelo (`GroundText`) y rótulos de pasillo/rack.
  - `Entities.tsx`: pared y puertas de muelles, playas de 33 huecos, zonas de entrada/salida de pasillo y palés dinámicos en playa/buffer.
  - `Vehicles.tsx`: modelos detallados de camiones (`TruckModel`), trilaterales (`Trilateral`), transpaletas (`PalletJack`) y operario a pie (`FootWorker`) con animación de marcha y elevación de horquillas.
  - `motion.ts`: interpolación lineal por tramo (`useSmoothMove`) y amortiguación angular (`dampAngle`).
- **Interfaz HUD**:
  - `Header.tsx` (selector de modos, switches *Iluminar vacías* y *Grúas*, estado de conexión y reloj), `LeftPanel.tsx` (KPIs, actividad en vivo, buscador de SKU/cliente/ubicación, filtros, mapa de calor y vista de propuesta), `RightPanel.tsx` (ficha de ubicación seleccionada y mapa 2D por bloques del rack) y `CameraBar.tsx` (vistas Planta, 3D, Isométrico, Andenes, Pasillo y zoom).

---

## 3. Pendientes para conectar a datos reales (SQL Server)

1. Adaptar `api/db/schema.sql` (`dbo.vw_bodega_posiciones`) a las tablas reales del WMS.
2. Configurar `api/.env` con `SOURCE=sql` y credenciales `DB_*` (Node 20.19+ o 22+ requerido por `mssql`).
3. Implementar `getEntities()` y `getOps()` en `api/src/models/sources/sqlSource.js` (actualmente devuelven vacío) si se quiere visualizar camiones/operarios reales.
4. Cargar el layout físico real (pasillos, racks, muelles) en lugar de inferirlo únicamente de las filas de posiciones.

---

## 4. Cómo arrancar y probar

```bash
# Instalar dependencias (una vez)
npm run install:all

# Terminal 1: API (http://localhost:3001)
npm run dev:api

# Terminal 2: Visor 3D (http://localhost:5173)
npm run dev:web

# Pruebas y build
cd api && npm test
cd web && npm run build
```

---

## 5. Plan de optimización (eficiencia y fluidez)

### Prioridad Alta (mayor impacto en FPS y uso de CPU)
1. **Reducir/virtualizar etiquetas `<Html>` (`Tag.tsx`, `Environment.tsx`, `Entities.tsx`, `Vehicles.tsx`)**:
   - Actualmente hay ~130+ componentes `<Html>` simultáneos (pasillos, racks, muelles, playas, camiones, operarios), cada uno con su propio `useFrame` manipulando `style.transform` en el DOM a 60 fps.
   - **Mejora**: Reemplazar los rótulos estáticos (pasillos, racks, muelles, playas) por texto 3D (`Text` de `@react-three/drei` o sprites en canvas) y limitar `<Html>` solo a elementos con hover/selección o visibles dentro de un radio cercano a la cámara.
2. **Instanciar palés dinámicos y líneas de suelo (`Vehicles.tsx`, `Entities.tsx`)**:
   - `PlayaFloor` crea 33 `<lineSegments>` con `new THREE.PlaneGeometry(...)` por cada playa (~460+ draw calls estáticos). Unir todas las líneas de cada playa (o de todas) en una sola `BufferGeometry` las reduce a 1–2 draw calls.
   - `Pallets` (palés en playas/buffers) y `truck.inside` (palés dentro de remolques) renderizan componentes `<mesh>` individuales con materiales/geometrías repetidas. Pasarlos a `InstancedMesh` compartidos elimina cientos de draw calls por frame.
   - Compartir geometrías y materiales a nivel de módulo en `TruckModel`, `PalletJack`, `Trilateral` y `FootWorker`.
3. **Evitar re-renders completos de React a 4 Hz (`useWarehouse.ts`, `App.tsx`, `Scene.tsx`)**:
   - Cada 250 ms el SSE actualiza `data`, lo que re-renderiza `App`, `Scene`, `Environment`, `Racks`, `Front`, `LeftPanel` y `RightPanel`, además de disparar filtros sobre las 57.640 posiciones (`rackPositions` en `useWarehouseController.ts`).
   - **Mejora**:
     - Separar `positions` de `entities`/`kpis` en dos estados (o store tipo Zustand) para que los ticks de vehículos no disparen recálculos sobre las 57.640 posiciones.
     - Envolver `Environment`, `Racks`, `Front` y `AisleZones` en `React.memo`.

### Prioridad Media (memoria, GC y CPU en backend)
4. **Contadores y listas incrementales en backend (`demoSource.js`, `warehouseModel.js`)**:
   - `recount()` y `computeKpis()` recorren las **57.640 posiciones** 4 veces por segundo aunque solo cambien 0–2 ubicaciones por tick. Mantener `freeByAisle`, `occupiedByAisle` y los conteos por estado de forma incremental convierte esos pasos de $O(N)$ a $O(1)$.
   - Indexar los palés activos de `demoSource.js` por `where` en un `Map` para evitar `[...pallets.values()].filter(...)` repetidos en `compactAll()`, `getOps()` y asignación de tareas.
5. **Reducir asignaciones en `colors.ts` y `Scene.tsx`**:
   - `positionColor()` instancia `new THREE.Color(...)` o `.clone()` en cada llamada (57.640 veces al cambiar de modo). Reutilizar una instancia temporal de `THREE.Color` y cachear los colores de estado/ABC reduce drásticamente la presión sobre el *garbage collector*.
   - Mover `new THREE.Box3()` y `new THREE.Vector3()` fuera del callback `raycast` de `Boxes`.

### Prioridad Baja (ajuste fino gráfico)
6. **Ajustar `dpr` en `Canvas` (`Scene.tsx`)**:
   - Cambiar `dpr={[1, 2]}` a `dpr={[1, 1.5]}` mejora notablemente la fluidez en pantallas Retina/4K sin pérdida visual perceptible.
7. **Pausar o espaciar polling en `streamController.js` cuando no hay clientes**:
   - Especialmente importante al pasar a `SOURCE=sql`, para no ejecutar consultas a SQL Server si `clients.size === 0`.
