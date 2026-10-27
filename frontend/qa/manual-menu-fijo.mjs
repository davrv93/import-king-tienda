// Capturas del manual del Modo menú (docs/manual-modo-menu). Necesita la sesión QA y el Vite local en 5621.
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
const auth = JSON.parse(fs.readFileSync('../laravel/storage/app/qa-conocimiento-auth.json', 'utf8'));
const OUT = '../docs/manual-modo-menu';
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const p = await b.newPage();
  await p.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  await p.evaluateOnNewDocument((a) => { sessionStorage.setItem('pjg_oauth_session', JSON.stringify(a)); localStorage.setItem('eule_companies_v1', JSON.stringify([a.company])); localStorage.setItem('eule_active_company_v1', String(a.company.id)); }, auth);
  await p.goto('http://localhost:5621/pf_whatsapp', { waitUntil: 'networkidle2' });
  // Fuera el aviso «Preparando modo offline», que tapa la esquina.
  await p.addStyleTag({ content: '[class*="offline"], .toast-stack { display: none !important; }' });
  const limpiar = () => p.evaluate(() => { for (const e of document.querySelectorAll('body *')) if (e.children.length < 3 && /Preparando modo offline/.test(e.textContent || '')) e.style.display = 'none'; });
  const clic = (sel, txt) => p.evaluate((s, t) => [...document.querySelectorAll(s)].find((x) => x.textContent.trim() === t).click(), sel, txt);
  await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Bot'));
  await limpiar();
  await p.screenshot({ path: `${OUT}/01-whatsapp.png` });
  await clic('button', 'Bot');
  await p.waitForSelector('.mf-menu button');
  await p.$eval('.mf', (e) => e.scrollIntoView({ block: 'start' }));
  await espera(300);
  await limpiar();
  await p.screenshot({ path: `${OUT}/02-modo-menu.png` });
  // Recorte por coordenadas: la vista hace scroll dentro de su contenedor y el screenshot de elemento cae corrido.
  const foto = async (sel, nombre, bloque = 'center', pad = 10) => {
    await p.$eval(sel, (e, b) => e.scrollIntoView({ block: b }), bloque);
    await espera(200);
    await limpiar();
    const vp = p.viewport();
    const r = await p.$eval(sel, (e) => { const b = e.getBoundingClientRect(); return { x: b.x + scrollX, y: b.y + scrollY, w: b.width, h: b.height, sy: scrollY }; });
    const x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
    await p.screenshot({ path: `${OUT}/${nombre}.png`, clip: { x, y, width: Math.min(r.w + 2 * pad, vp.width - x), height: Math.min(r.h + 2 * pad, vp.height + r.sy - y) }, captureBeyondViewport: false });
  };
  await foto('.mf-cab', '03-interruptor');
  await p.evaluate(() => document.querySelectorAll('.mf-menu button')[2].click());
  await espera(250);
  await foto('.mf-telefono', '04-telefono', 'start');
  await foto('.mf-lista', '05-lista');
  await foto('.mf-ficha', '06-ficha');
  // Agregar opción
  await clic('.mf-agregar', '+Agregar opción');
  await espera(200);
  await p.$eval('.mf-ficha input:not([aria-label])', (e) => e.select());
  await p.keyboard.type('Horario de atención');
  await p.$eval('.mf-ficha textarea', (e) => e.focus());
  await p.keyboard.type('Mi king, atendemos {horario} 🕐');
  await espera(200);
  await foto('.mf-ficha', '07-nueva-opcion');
  await foto('.mf-pie', '08-guardar');
  await clic('.mf-pie button', 'Descartar');
  await espera(200);
  await clic('.mf-pestanas button', 'Mensajes fijos');
  await espera(200);
  await foto('.mf-fijos', '09-mensajes-fijos');
  await clic('.mf-pestanas button', 'Opciones 5');
  // Probar
  await clic('.mf-segmento button', 'Probar');
  const di = async (t) => {
    const n = await p.$$eval('.mf-msj.bot:not(.mf-escribiendo)', (x) => x.length);
    await p.evaluate((t) => [...document.querySelectorAll('.mf-rapidos button')].find((x) => x.textContent === t).click(), t);
    await p.waitForFunction((n) => document.querySelectorAll('.mf-msj.bot:not(.mf-escribiendo)').length > n, {}, n);
    await espera(250);
  };
  await di('Hola');
  await foto('.mf-telefono', '10-probar-hola', 'start');
  await di('3');
  await foto('.mf-telefono', '11-probar-voucher', 'start');
  await di('¿Cuánto cuesta?');
  await foto('.mf-telefono', '12-probar-fuera', 'start');
  // Encender: el diálogo de confirmación (se cancela).
  await p.evaluate(() => document.querySelector('.mf-cab-sw input[type=checkbox]').click());
  await p.waitForSelector('[role=dialog]');
  await espera(300);
  await foto('[role=dialog]', '13-confirmar', 'center', 0);
  await p.keyboard.press('Escape');
  // Teléfono (390)
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await espera(400);
  await p.$eval('.mf-telefono', (e) => e.scrollIntoView({ block: 'start' }));
  await espera(300);
  await limpiar();
  await p.screenshot({ path: `${OUT}/14-celular.png` });
  console.log(fs.readdirSync(OUT).join('\n'));
} finally { await b.close(); }
