#!/usr/bin/env node
/**
 * Anade un evento de movimiento al fichero que lee el modo SOURCE=events (api/data/events.json por defecto).
 * Pensado para probar el mecanismo a mano, sin esperar al sistema real.
 *
 * Uso:
 *   node scripts/append-event.mjs <desde> <hasta> [--sku=SKU-123] [--desc="texto"] [--qty=24] [--role=loader] [--file=ruta]
 *
 * Ejemplos:
 *   node scripts/append-event.mjs 201 J-D-010-03
 *   node scripts/append-event.mjs F-I-050-05 206 --sku=SKU-12050 --desc="Picking pedido 9001"
 */
import fs from 'node:fs';

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const opts = Object.fromEntries(
  args
    .filter((a) => a.startsWith('--'))
    .map((a) => a.slice(2).split('='))
    .map(([k, v]) => [k, v ?? true]),
);

const [from, to] = positional;
if (!from || !to) {
  console.error('Uso: node scripts/append-event.mjs <desde> <hasta> [--sku=] [--desc=] [--client=] [--qty=] [--lot=] [--role=] [--file=]');
  process.exit(1);
}

const file = opts.file ?? './data/events.json';
const evt = { id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, from, to };
if (opts.sku) evt.sku = opts.sku;
if (opts.desc) evt.desc = opts.desc;
if (opts.client) evt.client = opts.client;
if (opts.qty) evt.qty = Number(opts.qty);
if (opts.lot) evt.lot = opts.lot;
if (opts.role) evt.role = opts.role;

let arr = [];
try {
  arr = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(arr)) arr = [];
} catch {
  arr = [];
}
arr.push(evt);
fs.writeFileSync(file, JSON.stringify(arr, null, 2));
console.log('Evento anadido:', evt);
