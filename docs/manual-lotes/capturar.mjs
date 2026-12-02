// Capturas del manual «Lotes con PEPS»: recorrido real en el Sistema local (escritorio y celular).
// Requiere la demo local: backend en 18531 (base ik_peps_demo) y Vite en 5631.
//   TOKEN_FILE=… ME_FILE=… node docs/manual-lotes/capturar.mjs
// TOKEN_FILE: token de una sesión de prueba (solo local). ME_FILE: respuesta de /api/auth/me de ese usuario.
import { chromium } from '/Users/david.roncal/Downloads/PjgFactSalud_completo/import-king-tienda/frontend/node_modules/playwright-core/index.mjs';
import { mkdirSync, readFileSync } from 'node:fs';

const OUT = new URL('./img/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const SISTEMA = 'http://127.0.0.1:5631';
const tok = readFileSync(process.env.TOKEN_FILE, 'utf8').trim();
const me = JSON.parse(readFileSync(process.env.ME_FILE, 'utf8'));
const auth = { access_token: tok, token: tok, token_type: 'Bearer', user: me, company: me.company, logged_at: new Date().toISOString(), expiresAt: Date.now() + 86400000 };

const b = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const errores = [];

async function contexto(ancho, alto, movil) {
  const ctx = await b.newContext({ viewport: { width: ancho, height: alto }, deviceScaleFactor: 2, isMobile: movil, hasTouch: movil });
  await ctx.addInitScript((a) => {
    sessionStorage.setItem('pjg_oauth_session', JSON.stringify(a));
    // Fuera de cuadro: el aviso de «modo offline» y la pestaña flotante del asistente.
    const css = document.createElement('style');
    css.textContent = '.mv-flotante[role="status"],.edge-ai-restore-tab{display:none!important}';
    document.addEventListener('DOMContentLoaded', () => document.head.appendChild(css));
  }, auth);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errores.push(`${ancho}: ${e.message}`));
  return p;
}
async function limpiar(p) {
  await p.evaluate(() => {
    document.querySelectorAll('body *').forEach((el) => {
      const s = getComputedStyle(el);
      if (s.position === 'fixed' && el.textContent.trim() === 'Aura') el.style.display = 'none';
    });
  });
}
async function ir(p, ruta, ms = 2500) { await p.goto(SISTEMA + ruta, { waitUntil: 'networkidle' }); await espera(ms); await limpiar(p); }
const foto = (p, nombre, opts = {}) => p.screenshot({ path: OUT + nombre, ...opts });
const dialogo = (p) => p.locator('[role="dialog"]').last();
async function boton(p, nombre, dentroDialogo = false) {
  const raiz = dentroDialogo ? dialogo(p) : p;
  await raiz.getByRole('button', { name: nombre, exact: true }).first().click();
  await espera(1300);
}
async function perfume(p, indice, texto) {
  const input = dialogo(p).locator('.searchable-select input').nth(indice);
  await input.click(); await input.fill(texto); await espera(700);
  await p.locator('.searchable-select-menu button', { hasText: texto }).first().click(); await espera(600);
}
async function elegir(p, inicio) {
  const sel = dialogo(p).locator('select').first();
  const valor = await sel.evaluate((s, ini) => [...s.options].find((o) => o.textContent.startsWith(ini))?.value, inicio);
  await sel.selectOption(valor); await espera(700);
}
async function scrollA(p, texto, exacto = true, selector = null) {
  const loc = selector ? p.locator(selector).first() : p.getByText(texto, { exact: exacto }).first();
  await loc.evaluate((el) => {
    el.scrollIntoView({ block: 'start', behavior: 'instant' });
    // Deja aire arriba (la barra superior es fija), en la ventana o en el contenedor que haga scroll.
    let c = el.parentElement;
    while (c && !(c.scrollHeight > c.clientHeight && /(auto|scroll)/.test(getComputedStyle(c).overflowY))) c = c.parentElement;
    (c || window).scrollBy({ top: -90, behavior: 'instant' });
  });
  await espera(900);
}

// ── ESCRITORIO ──
const o = await contexto(1366, 820, false);

await ir(o, '/lotes');
await foto(o, '01-tablero.png');
await scrollA(o, '', true, '.lt-filtros');
await foto(o, '02-lista.png');

// Nuevo lote
await ir(o, '/lotes');
await boton(o, 'Nuevo lote');
const d = dialogo(o);
await d.locator('input').nth(0).fill('Importación diciembre');
await d.locator('input').nth(2).fill('Armaf Dubai');
await d.locator('input[placeholder="Serie y número"]').fill('INV-2340');
await perfume(o, 0, 'Odyssey Mega');
const linea = (n) => d.locator('.lt-linea:not(.lt-linea-cab):not(.lt-linea-gasto)').nth(n);
await linea(0).locator('input[inputmode="numeric"]').fill('10');
await linea(0).locator('input[inputmode="decimal"]').first().fill('48');
await boton(o, 'Otro perfume', true);
await perfume(o, 1, 'Club de Nuit Untold');
await linea(1).locator('input[inputmode="numeric"]').fill('6');
await linea(1).locator('input[inputmode="decimal"]').first().fill('95');
await boton(o, 'Gasto', true);
const gasto = d.locator('.lt-linea-gasto:not(.lt-linea-cab)').first();
await gasto.locator('input:not([inputmode])').fill('DHL Dubai–Lima');
await gasto.locator('input[inputmode="decimal"]').fill('80');
await espera(500);
await foto(o, '03-nuevo-lote.png');
await boton(o, 'Guardar borrador', true);
await espera(2500); await limpiar(o);
await foto(o, '04-borrador.png');
await boton(o, 'Confirmar ingreso');
await foto(o, '05-confirmar.png');
await dialogo(o).getByRole('button', { name: 'Confirmar ingreso' }).click();
await espera(2500); await limpiar(o);
await foto(o, '06-activo.png');

// Detalle de un lote con ventas
await ir(o, '/lotes/1');
await foto(o, '07-detalle.png');
await scrollA(o, '¿Ya recuperé lo que invertí?', false);
await foto(o, '08-objetivos.png');
await scrollA(o, '', true, '.lt-pestanas');
await foto(o, '09-perfumes.png');
await o.locator('table').first().getByRole('button', { name: /^Ver ficha de/ }).first().click(); await espera(1200);
await foto(o, '10-ficha.png');
await dialogo(o).getByRole('button', { name: 'Kardex', exact: true }).click(); await espera(2000);
await foto(o, '18-kardex.png');

// Simular venta
await ir(o, '/lotes');
await boton(o, 'Simular venta');
await perfume(o, 0, 'Beach Party');
await dialogo(o).locator('.lt-linea-sim:not(.lt-linea-cab) input[inputmode="numeric"]').fill('5'); await espera(1800);
await foto(o, '11-simular.png');

// Registrar entrada (con precio nuevo: aparece «Cobrar desde hoy…»)
await ir(o, '/lotes/2');
await boton(o, 'Entrada');
await perfume(o, 0, 'Beach Party');
await dialogo(o).locator('input[inputmode="numeric"]').first().fill('8');
await dialogo(o).locator('input[inputmode="decimal"]').first().fill('60');
await dialogo(o).locator('input[inputmode="decimal"]').nth(1).fill('95'); await espera(1800);
await foto(o, '12-agregar-stock.png');

// Merma, ajuste, gasto, historial, meta y cierre sobre L-0001
await ir(o, '/lotes/1');
await boton(o, 'Salida');
await elegir(o, 'Club de Nuit Maleka');
await dialogo(o).locator('input[inputmode="numeric"]').first().fill('1');
await dialogo(o).locator('select').nth(1).selectOption('rotura');
await dialogo(o).locator('textarea').fill('Se cayó al acomodar la vitrina'); await espera(1600);
await foto(o, '13-merma.png');
await o.keyboard.press('Escape'); await espera(800);

await boton(o, 'Ajuste');
await elegir(o, 'Club de Nuit Woman');
await dialogo(o).locator('input[inputmode="numeric"]').first().fill('4');
await dialogo(o).locator('textarea').fill('Conteo del 26-11 con Henrry'); await espera(1600);
await foto(o, '14-ajuste.png');
await o.keyboard.press('Escape'); await espera(800);

await boton(o, 'Gasto');
await dialogo(o).locator('input[inputmode="decimal"]').fill('45');
await dialogo(o).locator('input').nth(1).fill('Envío Olva a provincia'); await espera(600);
await foto(o, '15-gasto.png');
await o.keyboard.press('Escape'); await espera(800);

await o.getByRole('tab', { name: 'Historial' }).click(); await espera(1800);
await scrollA(o, '', true, '.lt-pestanas');
await foto(o, '16-historial.png');

await ir(o, '/lotes/1');
await boton(o, 'Nueva meta');
await foto(o, '17-meta.png');
await o.keyboard.press('Escape'); await espera(800);

await boton(o, 'Cerrar');
await foto(o, '19-cerrar.png');
await o.keyboard.press('Escape'); await espera(600);

// ── CELULAR ──
const m = await contexto(390, 844, true);
await ir(m, '/lotes', 3000);
await foto(m, '20-cel-tablero.png');
await scrollA(m, '', true, '.lt-lista');
await foto(m, '21-cel-lotes.png');
await ir(m, '/lotes/1', 3000);
await foto(m, '22-cel-detalle.png');
await scrollA(m, '', true, '.lt-dos');
await foto(m, '22b-cel-objetivos.png');
await scrollA(m, '', true, '.lt-pestanas');
await foto(m, '22c-cel-perfumes.png');
await m.getByRole('button', { name: 'Ver ficha de Club de Nuit Woman', exact: true }).first().click(); await espera(1200);
await foto(m, '26-cel-ficha.png');
await m.keyboard.press('Escape'); await espera(700);
await ir(m, '/lotes', 2500);
await boton(m, 'Nuevo lote');
await perfume(m, 0, 'Odyssey Mega');
await dialogo(m).locator('.lt-linea:not(.lt-linea-cab) input[inputmode="decimal"]').first().pressSequentially('48,50'); await espera(600);
await m.locator('[role="dialog"] .lt-lineas').first().evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' })); await espera(700);
await foto(m, '24-cel-nuevo-lote.png');
await dialogo(m).getByRole('button', { name: 'Guardar borrador', exact: true }).click(); await espera(900);
await m.locator('[role="dialog"] .lt-falta').first().evaluate((el) => el.scrollIntoView({ block: 'end', behavior: 'instant' })); await espera(700);
await foto(m, '25-cel-falta.png');
await m.keyboard.press('Escape'); await espera(800);
await ir(m, '/lotes/1', 3000);
await boton(m, 'Salida');
await elegir(m, 'Club de Nuit Maleka');
await dialogo(m).locator('input[inputmode="numeric"]').first().fill('1'); await espera(1600);
await foto(m, '23-cel-merma.png');

await b.close();
console.log(errores.length ? errores.join('\n') : 'capturas listas sin errores');
