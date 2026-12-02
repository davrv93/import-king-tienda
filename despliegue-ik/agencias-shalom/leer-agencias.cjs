// ═══════════════════════════════════════════════════════════════════════════
// Lee las agencias de Shalom de su página pública (https://shalom.com.pe/agencias)
// como lo haría una persona: busca cada departamento, abre cada sede y anota lo
// que la página muestra (nombre, distrito, dirección, referencia, horario) y el
// punto que usa su botón «Cómo llegar».
//
// No toca la API de Shalom ni descifra nada: la página carga su catálogo una vez
// y todo lo demás pasa en el navegador. No resuelve captchas ni se disfraza: si la
// página no carga, se detiene. Pensado para correrlo a mano de vez en cuando
// (Shalom abre y cierra sedes) y subir el resultado al servidor:
//
//   node despliegue-ik/agencias-shalom/leer-agencias.cjs [salida.json] [Departamento…]
//   despliegue-ik/agencias-shalom/subir.sh salida.json
//
// Necesita playwright-core (frontend/node_modules) y un Chromium: CHROME=ruta.
// ═══════════════════════════════════════════════════════════════════════════

const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require(path.join(__dirname, '../../frontend/node_modules/playwright-core'));

const DEPARTAMENTOS = ['Amazonas', 'Ancash', 'Apurimac', 'Arequipa', 'Ayacucho', 'Cajamarca', 'Callao', 'Cusco',
  'Huancavelica', 'Huanuco', 'Ica', 'Junin', 'La Libertad', 'Lambayeque', 'Lima', 'Loreto', 'Madre de Dios',
  'Moquegua', 'Pasco', 'Piura', 'Puno', 'San Martin', 'Tacna', 'Tumbes', 'Ucayali'];
const SALIDA = process.argv[2] || path.join(process.cwd(), 'agencias-shalom.json');
const SOLO = process.argv.slice(3);
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
// Nombre + inicio de la dirección (la de la lista trae la referencia pegada; la del detalle, no).
const claveDe = (nombre, dir) => norm(nombre) + '|' + norm(dir).slice(0, 20);
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const ctx = await b.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'es-PE' });
  // «Cómo llegar» abre Google Maps en otra pestaña: se anota la dirección en vez de abrirla.
  await ctx.addInitScript(() => { window.__abiertos = []; window.open = (u) => { window.__abiertos.push(String(u)); return null; }; });
  const p = await ctx.newPage();
  await p.goto('https://shalom.com.pe/agencias', { waitUntil: 'networkidle', timeout: 90000 });
  const caja = p.locator('input[placeholder*="departamento"]');
  await caja.waitFor({ timeout: 30000 });

  const items = () => p.locator('div.flex-1.ml-1');
  const buscar = async (texto) => {
    await caja.fill('');
    await caja.pressSequentially(texto, { delay: 25 });
    await pausa(1200);
    const ver = p.locator('text=Ver todo');
    if (await ver.count()) { await ver.first().click(); await pausa(900); }
  };

  const porClave = new Map();
  // CONTINUAR=1: parte de lo ya leído en la salida (para reanudar una lectura cortada).
  if (process.env.CONTINUAR && fs.existsSync(SALIDA)) {
    for (const x of JSON.parse(fs.readFileSync(SALIDA, 'utf8')).agencias || []) porClave.set(claveDe(x.nombre, x.direccionLista || x.direccion), x);
    console.log(`continuando con ${porClave.size}`);
  }
  // Una misma sede puede salir en dos listas con el texto algo distinto: se queda una por nombre y punto.
  const guardar = () => {
    const vistas = new Set();
    const agencias = [...porClave.values()].filter((a) => {
      const k = `${norm(a.nombre)}|${a.lat?.toFixed(4)}|${a.lng?.toFixed(4)}`;
      if (vistas.has(k)) return false;
      vistas.add(k); return true;
    });
    fs.writeFileSync(SALIDA, JSON.stringify({ fuente: 'https://shalom.com.pe/agencias', leido: new Date().toISOString(), agencias }, null, 1));
  };
  // Busca `dep` y abre cada sede de la lista que aún no se tenga.
  const procesar = async (dep) => {
    await buscar(dep);
    const n = await items().count();
    let nuevas = 0;
    for (let i = 0; i < n; i++) {
      // Tras volver del detalle la lista vuelve a 4: se rehace la búsqueda si hace falta.
      if ((await items().count()) <= i) await buscar(dep);
      const fila = items().nth(i);
      const [nombre, dirLista] = await fila.locator('p').allInnerTexts();
      const tamanoLista = ((await fila.locator('xpath=..').innerText()).match(/\b(Micro|Pequeña|Mediana|Grande)(?: \/ Co)?\b/) || [''])[0];
      const clave = claveDe(nombre, dirLista);
      if (porClave.has(clave)) continue;
      await fila.click();
      await pausa(500);
      await p.evaluate(() => { window.__abiertos = []; });
      const llegar = p.locator('text=Cómo llegar').first();
      if (await llegar.count()) { await llegar.click(); await pausa(250); }
      const det = await p.evaluate(() => {
        const ps = [...document.querySelectorAll('p.font-Fira-Sans, p')].map((x) => x.innerText.trim()).filter(Boolean);
        const jer = ps.find((t) => (t.match(/ \/ /g) || []).length >= 3) || '';
        const i = ps.indexOf(jer);
        const cuerpo = document.body.innerText;
        const h = cuerpo.match(/LUNES[^\n]*\n[^\n]*(?:\n(?:SÁBADO|SABADO|DOMINGO)[^\n]*\n[^\n]*)*/);
        return {
          titulo: i > 0 ? ps[i - 1] : '', jerarquia: jer, direccion: i >= 0 ? (ps[i + 1] || '') : '',
          horario: h ? h[0].replace(/\n/g, ' · ') : '', tamano: (cuerpo.match(/\b(Micro|Pequeña|Mediana|Grande)(?: \/ Co)?\b/) || [''])[0],
          abiertos: window.__abiertos,
        };
      });
      const m = (det.abiertos[0] || '').match(/daddr=(-?\d+\.\d+),(-?\d+\.\d+)/);
      const [d, pr, di] = det.jerarquia.split(' / ').map((s) => s.trim());
      const dir = det.direccion || dirLista;
      const r = dir.match(/^(.*?)[,.\s-]*\bRef(?:erencia)?\b\.?:?\s*(.*)$/i);
      porClave.set(clave, {
        nombre, direccionLista: dirLista, departamento: d || '', provincia: pr || '', distrito: di || '',
        direccion: (r ? r[1] : dir).trim(), referencia: r ? r[2].trim() : '',
        horario: det.horario, tamano: tamanoLista || det.tamano,
        lat: m ? Number(m[1]) : null, lng: m ? Number(m[2]) : null,
      });
      nuevas++;
      // Volver a la lista: el ícono de la derecha del encabezado del detalle.
      const volver = p.locator('div.cursor-pointer:has(svg)').first();
      if (await volver.count()) { await volver.click(); await pausa(400); }
    }
    if (nuevas || !SOLO.length) console.log(`${dep}: ${n} en la lista, ${nuevas} nuevas, ${porClave.size} en total`);
    guardar();
  };
  const intentar = async (t) => {
    try { await procesar(t); } catch (e) {
      console.log(`${t}: falló (${e.message.split('\n')[0]}), se recarga la página y se reintenta`);
      await p.goto('https://shalom.com.pe/agencias', { waitUntil: 'networkidle', timeout: 90000 });
      try { await procesar(t); } catch (e2) { console.log(`${t}: se omite`); }
    }
  };
  for (const dep of (SOLO.length ? SOLO : DEPARTAMENTOS)) await intentar(dep);
  // Segunda pasada: buscar por departamento no siempre lista todas (p. ej. «Huaycán
  // Entrada» no salía). Se busca cada provincia y distrito ya vistos.
  if (!SOLO.length) {
    const hechos = new Set(DEPARTAMENTOS.map(norm));
    const terminos = [...new Set([...porClave.values()].flatMap((a) => [a.provincia, a.distrito]).filter(Boolean))];
    for (const t of terminos) {
      if (hechos.has(norm(t))) continue;
      hechos.add(norm(t));
      await intentar(t);
    }
  }
  const sinPunto = [...porClave.values()].filter((a) => a.lat == null).length;
  console.log(`listo: ${porClave.size} agencias (${sinPunto} sin coordenadas) → ${SALIDA}`);
  await b.close();
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
