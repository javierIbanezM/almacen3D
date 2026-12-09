import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Puerto fijo: si el 5173 esta ocupado, falla en vez de abrir otra copia en el 5174, 5175... (asi se acumularon
  // varias copias del visor a la vez). Arrancar con `npm run dev` desde la raiz, que libera lo de antes.
  // host: true = escucha en IPv4 e IPv6 (por defecto solo en ::1 y el navegador que resuelve localhost a 127.0.0.1 no conectaba).
  server: { host: true, port: 5173, strictPort: true, proxy: { '/api': process.env.API_URL ?? 'http://localhost:3001' } },
})
