import { classifyAbc } from './domain.js';

const BASES = [
  'Toalla de papel', 'Papel higienico', 'Detergente liquido', 'Aceite vegetal', 'Arroz grano largo',
  'Azucar blanca', 'Harina de trigo', 'Bebida cola', 'Agua mineral', 'Jugo de naranja',
  'Cafe molido', 'Galletas dulces', 'Fideos espagueti', 'Atun en lata', 'Salsa de tomate',
  'Shampoo', 'Jabon de tocador', 'Lavalozas', 'Cerveza lata', 'Leche entera',
];
const VARIANTS = ['x12', '500 ml', '1 kg', '2 L', 'x6', 'x24', '750 ml', '250 g'];
const CLIENTS = ['BEBIDAS ANDINAS', 'DISTRIBUIDORA NORTE', 'ALIMENTOS DEL SUR', 'HOGAR LIMPIO', 'RETAIL CENTRAL', 'MAYORISTA PACIFICO', 'COMERCIAL AUSTRAL', 'LOGISTICA UNIDOS'];

/** Catalogo simulado: rotacion (mov/mes) tipo Pareto, para que la clasificacion ABC tenga sentido. */
export function createCatalog(size = 160) {
  const items = Array.from({ length: size }, (_, i) => ({
    sku: `SKU-${12000 + i}`,
    desc: `${BASES[i % BASES.length]} ${VARIANTS[Math.floor(i / BASES.length) % VARIANTS.length]}`,
    client: CLIENTS[(i * 7) % CLIENTS.length],
    rot: Math.max(0.4, Math.round(1800 * Math.pow(i + 1, -1.05) * (0.8 + Math.random() * 0.4) * 10) / 10),
  }));
  const abc = classifyAbc(new Map(items.map((it) => [it.sku, it.rot])));
  for (const it of items) it.abc = abc.get(it.sku);

  // Mas pallets de los SKUs de alta rotacion (peso ~ rot^0.45), como en una bodega real.
  const weights = items.map((it) => Math.pow(it.rot, 0.45));
  const total = weights.reduce((s, w) => s + w, 0);
  return {
    items,
    pick() {
      let r = Math.random() * total;
      for (let i = 0; i < items.length; i++) {
        r -= weights[i];
        if (r <= 0) return items[i];
      }
      return items[items.length - 1];
    },
  };
}
