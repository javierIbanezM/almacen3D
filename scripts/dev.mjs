#!/usr/bin/env node
/**
 * Arranque unico de desarrollo: `npm run dev` desde la raiz del repo.
 *
 * Antes de arrancar cierra lo que dejo un arranque anterior, para que no se acumulen copias (llego a haber 19
 * APIs y 6 fronts a la vez peleandose por los puertos 3001/5173 en cada recarga):
 *  - los procesos que arranco este mismo script la ultima vez (guardados en .dev-pids.json);
 *  - lo que tenga ocupado el puerto del API (3001) si es Node, junto con su "node --watch" padre;
 *  - los Vite cuya ruta es la de ESTE repo (web/node_modules/vite). Los de otros proyectos no se tocan.
 * Luego arranca el API (node --watch) y el front (Vite, puerto 5173 fijo: si esta ocupado, falla en vez de abrir
 * otra copia en el 5174). Ctrl+C cierra los dos.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PIDFILE = path.join(root, '.dev-pids.json');
const API_PORT = 3001;
const isWin = process.platform === 'win32';

function killTree(pid) {
  try {
    if (isWin) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGTERM');
  } catch {
    // ya no existia
  }
}

function powershell(script) {
  const encoded = Buffer.from(`$ProgressPreference = 'SilentlyContinue'\n${script}`, 'utf16le').toString('base64');
  return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function cleanup() {
  try {
    for (const pid of JSON.parse(fs.readFileSync(PIDFILE, 'utf8'))) killTree(pid);
  } catch {
    // sin arranque anterior registrado
  }
  if (!isWin) return;
  // Ruta tal cual: va entre comillas simples en PowerShell, que no interpreta las barras invertidas.
  const webDir = path.join(root, 'web');
  const out = powershell(`
    $all = Get-CimInstance Win32_Process
    $byId = @{}; foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }
    $kill = New-Object System.Collections.Generic.List[int]
    foreach ($c in @(Get-NetTCPConnection -State Listen -LocalPort ${API_PORT} -ErrorAction SilentlyContinue)) {
      $p = $byId[[int]$c.OwningProcess]
      if ($p -and $p.Name -eq 'node.exe') {
        $kill.Add([int]$p.ProcessId)
        $parent = $byId[[int]$p.ParentProcessId]
        if ($parent -and $parent.CommandLine -match '--watch') { $kill.Add([int]$parent.ProcessId) }
      }
    }
    foreach ($p in $all) {
      if ($p.Name -eq 'node.exe' -and $p.CommandLine -match [regex]::Escape('${webDir}') -and $p.CommandLine -match 'vite') { $kill.Add([int]$p.ProcessId) }
    }
    ($kill | Sort-Object -Unique) -join ','
  `).trim();
  const pids = out ? out.split(',').map(Number).filter(Boolean) : [];
  for (const pid of pids) killTree(pid);
  if (pids.length) console.log(`[dev] cerrados ${pids.length} proceso(s) de un arranque anterior`);
}

cleanup();

const opts = { cwd: root, stdio: 'inherit', shell: true, detached: !isWin };
const api = spawn('npm', ['--prefix', 'api', 'run', 'dev'], opts);
const web = spawn('npm', ['--prefix', 'web', 'run', 'dev'], opts);
fs.writeFileSync(PIDFILE, JSON.stringify([api.pid, web.pid]));
console.log(`[dev] API en http://localhost:${API_PORT} · visor en http://localhost:5173`);

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  killTree(api.pid);
  killTree(web.pid);
  try {
    fs.rmSync(PIDFILE);
  } catch {
    // nada
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
api.on('exit', (code) => code && console.log(`[dev] el API termino (codigo ${code})`));
web.on('exit', (code) => code && console.log(`[dev] el visor termino (codigo ${code})`));
