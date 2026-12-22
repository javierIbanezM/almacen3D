// Las fuentes publican objetos planos. Mantener la referencia solo si coincide la ficha completa.
export function reusePallets(previous, next) {
  if (!previous || previous.length !== next.length) return next;
  for (let i = 0; i < next.length; i++) {
    const a = previous[i], b = next[i];
    if (a === b) continue;
    for (const key in b) if (a[key] !== b[key]) return next;
    for (const key in a) if (!(key in b)) return next;
  }
  return previous;
}
