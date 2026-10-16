// ══════════════════════════════════════════════════════════════════════════
// Runner de la matriz de pruebas. Lee el manifest (laravel/qa/manifest.json),
// ejecuta por caso y deja qa/report.json listo para importar al backend.
//
//   node qa/runner.mjs --module=pos
//   node qa/runner.mjs --id=E2E-BOT-001 --id=E2E-BOT-002
//   node qa/runner.mjs --engine=playwright --base=http://localhost/pos
//   node qa/runner.mjs --solo=front        # front | back | ambos
//
// Un caso 'por_escribir' NO se ejecuta: sale como PENDIENTE. Nunca se pinta
// verde lo que no se corrió.
// ══════════════════════════════════════════════════════════════════════════
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, '..');
const LARAVEL = path.resolve(FRONTEND, '..', 'laravel');
const MANIFEST = process.env.QA_MANIFEST || path.join(LARAVEL, 'qa', 'manifest.json');
const OUT = process.env.QA_OUT
  || (process.argv.slice(2).find((a) => a.startsWith('--out=')) || '').slice(6)
  || path.join(HERE, 'report.json');
// `--base=` estaba documentado en la cabecera desde el principio y NO se leía:
// solo se miraba E2E_BASE. Quien lo usara creía apuntar a una instancia y
// estaba corriendo contra localhost:5173 — y los casos e2e no fallan por eso,
// simplemente prueban otra cosa. Una bandera documentada que no hace nada es
// peor que una que no existe. El orden es el de siempre: la bandera manda
// sobre el entorno, y el entorno sobre el valor por defecto.
const BASE = (process.argv.slice(2).find((a) => a.startsWith('--base=')) || '').slice(7)
  || process.env.E2E_BASE
  || 'http://localhost:5173';

// TOPE POR SPEC. Sin él, la matriz no tiene garantía de terminar: un spec
// colgado en el login se queda ahí para siempre, y el panel diciendo
// «corriendo…» con él. El vigilante del EC2 manda 120 000 con Lightpanda
// (14 specs × 120 s = 28 min, dentro de su tope global de 30). Aquí, si nadie
// dice nada, 3 minutos.
const TOPE_SPEC_MS = Number(process.env.QA_SPEC_TIMEOUT_MS) > 0
  ? Number(process.env.QA_SPEC_TIMEOUT_MS)
  : 3 * 60 * 1000;

function arg(nombre, def = null) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${nombre}=`));
  return hit ? hit.slice(nombre.length + 3) : def;
}
function repetido(nombre) {
  return process.argv.slice(2)
    .filter((a) => a.startsWith(`--${nombre}=`))
    .map((a) => a.slice(nombre.length + 3));
}

// `defecto_conocido` es un caso que corre, sale en rojo, y está en rojo porque
// el PRODUCTO tiene un fallo ya identificado y anotado — no porque la prueba
// esté mal ni porque haya una regresión nueva. Se cuenta aparte para que el
// panel pueda decir «esto ya lo sabemos» en vez de teñir la matriz: una matriz
// en rojo permanente deja de mirarse, y entonces el rojo que sí es nuevo pasa
// desapercibido. NO es `pendiente` (un caso sin escribir) ni `no_ejecutado`
// (uno escrito al que la corrida no llegó).
const estado = { ejecutados: 0, ok: 0, falla: 0, pendiente: 0, error: 0, defecto_conocido: 0 };

function casoPlano(modulo, c) {
  return {
    id: c.id,
    modulo: modulo.id,
    moduloLabel: modulo.label,
    titulo: c.titulo,
    cubre: c.cubre || '',
    capa: c.capa || 'front',
    runner: c.runner || 'e2e',
    explicacion: c.explicacion || '',
    vista: c.vista || '',
    rol: c.rol || '',
    estado: c.estado || 'por_escribir',
    // `nota` explica POR QUÉ un caso no está listo (p. ej. la función está en
    // beta). Si no se copia aquí, el motivo del reporte no puede contarlo.
    nota: c.nota || '',
    spec: c.spec || '',
    specId: c.specId || c.id,
    comando: c.comando || '',
  };
}

function main() {
  if (!fs.existsSync(MANIFEST)) {
    console.error(`No existe el manifest: ${MANIFEST}`);
    process.exit(2);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const filtroModulo = arg('module');
  const filtroIds = repetido('id');
  const filtroCapa = arg('solo') || arg('capa');
  // TANDA: 'rapida' (specs de mocks, segundos) o 'lenta' (specs de sesión real,
  // minutos en la máquina acotada). Sin bandera corren las dos. La lista vive
  // en el manifest para no duplicar el conocimiento de qué spec abre sesión
  // real. Un spec entero es rápido o lento: no se parte, porque el fichero
  // corre todos sus casos aunque el filtro elija unos pocos.
  const filtroTanda = (arg('tanda') || '').toLowerCase();
  const SPECS_LENTA = new Set((manifest.tandas && manifest.tandas.lenta) || []);
  const engine = (arg('engine') || process.env.QA_ENGINE || 'puppeteer').toLowerCase();

  const seleccion = [];
  for (const modulo of manifest.modulos) {
    if (filtroModulo && modulo.id !== filtroModulo) continue;
    for (const c of modulo.casos) {
      if (filtroIds.length && !filtroIds.includes(c.id)) continue;
      if (filtroCapa && filtroCapa !== 'ambos' && c.capa !== filtroCapa) continue;
      if (filtroTanda === 'rapida' && SPECS_LENTA.has(c.spec)) continue;
      if (filtroTanda === 'lenta' && !SPECS_LENTA.has(c.spec)) continue;
      seleccion.push(casoPlano(modulo, c));
    }
  }

  console.log(`Runner QA · motor=${engine} · base=${BASE} · tanda=${filtroTanda || 'ambas'} · ${seleccion.length} caso(s)\n`);

  if (process.argv.includes('--list')) {
    for (const c of seleccion) console.log(`${c.id}\t${c.estado}\t${c.runner}\t${c.modulo}\t${c.titulo}`);
    process.exit(0);
  }

  // ── E2E: un spec puede cubrir varios casos; se ejecuta una sola vez ──────
  const e2e = seleccion.filter((c) => c.runner === 'e2e' && c.estado === 'listo');
  for (const c of seleccion.filter((c) => c.estado !== 'listo')) {
    c.resultado = 'pendiente';
    // EL MOTIVO DEPENDE DE POR QUÉ NO ESTÁ LISTO. Decir siempre «spec aún no
    // implementado» es falso cuando el caso SÍ está escrito y lo que pasa es
    // que la función todavía no se ha lanzado: el que lo lea se pone a buscar
    // una prueba que ya existe. `estado: "beta"` es eso — escrita, a la espera
    // de que la función salga—, y `nota` explica el caso concreto.
    c.motivo = c.estado === 'beta'
      ? (c.nota || 'La función está en beta: la prueba existe pero todavía no procede exigirle nada.')
      : 'Caso descrito en la matriz; spec aún no implementado.';
    estado.pendiente += 1;
  }

  // TODO LO QUE VA A CORRER NACE COMO «no_ejecutado». Si la corrida muere a
  // medias —tope global, OOM, un kill—, el reporte dice la verdad: estos
  // casos no se corrieron. Antes, o se corría todo o no había reporte.
  for (const c of e2e) {
    c.resultado = 'no_ejecutado';
    c.motivo = 'La corrida no llegó a este spec';
  }

  // EL REPORTE SE ESCRIBE DESPUÉS DE CADA SPEC, no sólo al final. Es la pieza
  // sin la que los topes de tiempo engañan: si el tope global mata la corrida
  // con diez specs hechos, sin esto el panel no enseña ninguno de los diez.
  const escribirReporte = () => {
    const modulos = manifest.modulos
      .map((m) => {
        const casos = seleccion.filter((c) => c.modulo === m.id);
        if (!casos.length) return null;
        const cuenta = (r) => casos.filter((c) => c.resultado === r).length;
        return { id: m.id, label: m.label, icono: m.icono || '', casos,
          resumen: { total: casos.length, ok: cuenta('ok'), falla: cuenta('falla'), pendiente: cuenta('pendiente'),
            error: cuenta('error'), no_ejecutado: cuenta('no_ejecutado'),
            defecto_conocido: cuenta('defecto_conocido') } };
      })
      .filter(Boolean);
    const noEjecutados = seleccion.filter((c) => c.resultado === 'no_ejecutado').length;
    const reporte = {
      version: 1,
      fuente: manifest.fuente,
      generado: new Date().toISOString(),
      motor: engine,
      base: BASE,
      host: os.hostname(),
      completo: noEjecutados === 0,
      resumen: { total: seleccion.length, ...estado, no_ejecutado: noEjecutados },
      modulos,
    };
    fs.writeFileSync(OUT, JSON.stringify(reporte, null, 2));
    return reporte;
  };
  escribirReporte();

  const porSpec = new Map();
  for (const c of e2e) {
    if (!fs.existsSync(path.join(FRONTEND, c.spec))) {
      c.resultado = 'error';
      c.motivo = `No existe el spec ${c.spec}`;
      estado.error += 1;
      continue;
    }
    if (!porSpec.has(c.spec)) porSpec.set(c.spec, []);
    porSpec.get(c.spec).push(c);
  }

  for (const [spec, casos] of porSpec) {
    console.log(`── ${spec} (${casos.length} caso(s))`);
    const tmp = path.join(os.tmpdir(), `qa-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
    const env = {
      ...process.env,
      QA_ENGINE: engine,
      QA_SPEC: spec,
      QA_REPORT: tmp,
      E2E_BASE: BASE,
    };
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [path.join(FRONTEND, spec)], {
      cwd: FRONTEND, env, encoding: 'utf8', timeout: TOPE_SPEC_MS,
    });
    const duracion = Date.now() - t0;
    // spawnSync no lanza al agotar el tiempo: deja r.error con ETIMEDOUT y
    // r.signal con lo que usó para matarlo. Se anota para que el motivo diga
    // «se pasó de tiempo» y no «el spec no reportó este caso».
    const excedido = r.error?.code === 'ETIMEDOUT' || (r.signal && !r.status);
    if (excedido) console.log(`  ⏱ ${spec} superó los ${Math.round(TOPE_SPEC_MS / 1000)} s y fue detenido`);
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);

    let reporte = null;
    try { reporte = JSON.parse(fs.readFileSync(tmp, 'utf8')); } catch { /* sin reporte */ }
    fs.rmSync(tmp, { force: true });

    const porId = new Map((reporte?.casos || []).map((x) => [x.id, x]));
    for (const c of casos) {
      const res = porId.get(c.specId);
      c.duracion_ms = duracion;
      if (!res) {
        c.resultado = 'error';
        // EL MOTIVO TIENE QUE DECIR LO QUE PASÓ. «¿id cambiado?» mandaba a
        // buscar un id mal escrito cuando lo normal es otra cosa: el spec se
        // murió ANTES de llegar a este caso y se llevó por delante a todos los
        // que venían detrás. Con el reporte delante, quien lo lee necesita
        // saber cuál de las dos cosas fue.
        c.motivo = excedido
          ? `El spec superó el tope de ${Math.round(TOPE_SPEC_MS / 1000)} s y fue detenido`
          : (reporte
            ? 'El spec terminó sin reportar este caso (¿id distinto en el manifiesto?)'
            : 'El spec abortó antes de llegar a este caso: mira el log de la corrida');
        estado.error += 1;
      } else {
        c.asserts = res.asserts;
        if (Array.isArray(res.pasos)) c.pasos = res.pasos;
        if (res.ok) {
          c.resultado = 'ok';
          c.motivo = '';
          estado.ok += 1;
        } else if (res.defecto_conocido) {
          // El spec lo marcó con `caso(..., { fixme: true, motivo })`. Se
          // conserva la aserción que falla COMO MOTIVO TÉCNICO y se añade el
          // porqué que escribió quien lo marcó: sin eso, el panel diría
          // «defecto conocido» sin decir cuál, que es peor que no decir nada.
          c.resultado = 'defecto_conocido';
          c.motivo = res.motivo || (res.asserts.find((a) => !a.ok)?.nombre || 'defecto conocido del producto');
          estado.defecto_conocido += 1;
        } else {
          c.resultado = 'falla';
          c.motivo = res.asserts.find((a) => !a.ok)?.nombre || 'aserción fallida';
          estado.falla += 1;
        }
      }
      estado.ejecutados += 1;
    }
    escribirReporte();
  }

  // ── Vitest / phpunit: un sólo comando por runner ─────────────────────────
  for (const c of seleccion.filter((c) => c.estado === 'listo' && c.runner !== 'e2e')) {
    console.log(`── ${c.id} · ${c.comando || c.runner}`);
    let r;
    // LO QUE NO SE PUEDE EJECUTAR AQUÍ NO ES UNA FALLA. En el EC2 el runner
    // trabaja sobre una copia del repositorio SIN `node_modules` ni `artisan`:
    // `npm test` salía con código 127 («no existe la orden») y `php artisan
    // test` con código null, y el panel enseñaba dos casos en rojo como si las
    // suites hubieran fallado. No fallaron: no llegaron a correr, y decir lo
    // contrario manda a alguien a buscar un fallo que no existe.
    //
    // Se comprueba ANTES de lanzar nada y se marca `no_ejecutado`, que el panel
    // ya sabe pintar aparte de las fallas.
    const faltaEntorno = c.runner === 'vitest'
      ? (! fs.existsSync(path.join(FRONTEND, 'node_modules', '.bin', 'vitest')) ? `no hay vitest instalado en ${FRONTEND}` : '')
      : (c.runner === 'phpunit' && ! fs.existsSync(path.join(LARAVEL, 'artisan')) ? `no hay artisan en ${LARAVEL}` : '');
    if (faltaEntorno) {
      c.resultado = 'no_ejecutado';
      c.motivo = `${faltaEntorno} — esta suite se corre donde está el proyecto completo, no en el runner del servidor`;
      console.log(`   ↷ ${c.id} no se puede correr aquí: ${faltaEntorno}`);
      continue;
    }

    if (c.runner === 'vitest') {
      // `spec` acota la corrida a un fichero. Sin él se corre la suite entera,
      // como siempre. Sirve para que un caso de la matriz signifique UNA cosa:
      // si «las pantallas montan» sale en rojo, es eso lo que está roto, y no
      // hay que leer 672 pruebas para saber cuál.
      const args = c.spec ? ['test', '--silent', '--', c.spec] : ['test', '--silent'];
      r = spawnSync('npm', args, { cwd: FRONTEND, env: { ...process.env, CI: '1' }, encoding: 'utf8', timeout: 10 * 60 * 1000 });
    } else if (c.runner === 'phpunit') {
      r = spawnSync('php', ['artisan', 'test'], { cwd: LARAVEL, env: process.env, encoding: 'utf8', timeout: 10 * 60 * 1000 });
    } else {
      c.resultado = 'pendiente'; c.motivo = `Runner desconocido: ${c.runner}`; estado.pendiente += 1; continue;
    }
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    const bien = r.status === 0;
    c.resultado = bien ? 'ok' : 'falla';
    c.motivo = bien ? '' : `El comando salió con código ${r.status}`;
    estado.ejecutados += 1;
    bien ? (estado.ok += 1) : (estado.falla += 1);
  }

  // ── Reporte final: la misma escritura que tras cada spec ─────────────────
  escribirReporte();
  console.log(`\nReporte: ${OUT}`);
  const sinEjecutar = seleccion.filter((c) => c.resultado === 'no_ejecutado').length;
  console.log(`Resumen: ${estado.ok} ok · ${estado.falla} falla · ${estado.pendiente} pendiente · ${estado.error} error`
    + (estado.defecto_conocido ? ` · ${estado.defecto_conocido} defecto(s) conocido(s)` : '')
    + (sinEjecutar ? ` · ${sinEjecutar} sin ejecutar` : ''));
  process.exitCode = estado.falla + estado.error > 0 ? 1 : 0;
}

main();
