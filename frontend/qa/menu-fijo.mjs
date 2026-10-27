// Modo menú: el editor se ve bien (cinco temas, 1512/1280/1024/390), tocar una opción la abre y «Probar» conversa con el borrador.
//   docker exec -u www-data ik_tienda_backend php tests/manual/conocimiento_sesion_qa.php   (sesión temporal)
//   node qa/menu-fijo.mjs   ·   …conocimiento_sesion_qa.php limpiar
import fs from 'node:fs';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
const auth = JSON.parse(fs.readFileSync('../laravel/storage/app/qa-conocimiento-auth.json', 'utf8'));
const URL = process.env.MENU_URL || 'http://localhost:5621/pf_whatsapp';
const OUT = '../docs/qa-menu-fijo';
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  const errores = [];
  page.on('pageerror', (e) => errores.push(e.message));
  await page.setViewport({ width: 1512, height: 900 });
  await page.evaluateOnNewDocument((a) => { sessionStorage.setItem('pjg_oauth_session', JSON.stringify(a)); localStorage.setItem('eule_companies_v1', JSON.stringify([a.company])); localStorage.setItem('eule_active_company_v1', String(a.company.id)); }, auth);
  await page.goto(URL, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Bot'));
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Bot').click());
  await page.waitForSelector('.mf-menu button');

  // Tocar la opción 3 en el teléfono la abre en el editor.
  await page.evaluate(() => document.querySelectorAll('.mf-menu button')[2].click());
  const ficha = await page.$eval('.mf-ficha-cab b', (e) => e.textContent);
  assert.equal(ficha, 'Opción 3');
  assert.equal(await page.$eval('.mf-item.on .mf-item-nombre', (e) => e.textContent), 'Ya pagué: enviar voucher');
  console.log('OK tocar la opción 3 en el teléfono la abre en el editor.');

  // Editar el texto se ve al instante en el teléfono.
  await page.$eval('.mf-ficha textarea', (e) => e.focus());
  await page.keyboard.type(' PRUEBA-QA');
  assert(await page.$$eval('.mf-msj.bot', (xs) => xs.some((x) => x.textContent.includes('PRUEBA-QA'))));
  assert.equal(await page.$eval('.mf-pie span', (e) => e.textContent), 'Cambios sin guardar');
  console.log('OK la respuesta editada se ve en el teléfono y el pie avisa «sin guardar».');

  for (const [w, h] of [[1512, 900], [1280, 720], [1024, 768], [390, 844]]) {
    await page.setViewport({ width: w, height: h });
    await page.$eval('.mf', (e) => e.scrollIntoView({ block: 'start' }));
    const m = await page.evaluate(() => {
      const fuera = [...document.querySelectorAll('.mf *')].filter((e) => { const r = e.getBoundingClientRect(); const p = document.querySelector('.mf').getBoundingClientRect(); return r.width > 0 && (r.right > p.right + 1 || r.left < p.left - 1); }).map((e) => e.className).slice(0, 5);
      return { ancho: document.documentElement.scrollWidth, fuera };
    });
    assert(m.ancho <= w, `desborde horizontal a ${w}px`);
    assert.deepEqual(m.fuera, [], `elementos fuera del panel a ${w}px: ${m.fuera}`);
    await page.screenshot({ path: `${OUT}/diseñar-${w}.png` });
    console.log(`OK ${w}×${h}: sin desborde.`);
  }

  // Probar: conversa con el borrador sin guardarlo.
  await page.setViewport({ width: 1512, height: 900 });
  await page.$eval('.mf', (e) => e.scrollIntoView({ block: 'start' }));
  await page.evaluate(() => [...document.querySelectorAll('.mf-segmento button')].find((b) => b.textContent === 'Probar').click());
  const di = async (t) => {
    const n = await page.$$eval('.mf-msj.bot', (x) => x.length);
    await page.evaluate((t) => [...document.querySelectorAll('.mf-rapidos button')].find((b) => b.textContent === t).click(), t);
    await page.waitForFunction((n) => document.querySelectorAll('.mf-msj.bot:not(.mf-escribiendo)').length > n, {}, n);
    return page.$$eval('.mf-msj.bot', (x) => x[x.length - 1].textContent);
  };
  assert((await di('Hola')).includes('1.'));
  const r3 = await di('3');
  assert(r3.includes('PRUEBA-QA') && r3.includes('0'), r3);
  const rx = await di('¿Cuánto cuesta?');
  assert(rx.includes('menú') && rx.includes('1.'), rx);
  await page.screenshot({ path: `${OUT}/probar-1512.png` });
  console.log('OK «Probar» usa el borrador sin guardar (opción 3 con PRUEBA-QA) y una pregunta libre vuelve al menú.');

  for (const tema of ['clinical', 'glass', 'elegant', 'requiem', 'pharma-violet']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), tema);
    await page.evaluate(() => [...document.querySelectorAll('.mf-segmento button')].find((b) => b.textContent === 'Diseñar').click());
    await page.$eval('.mf', (e) => e.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `${OUT}/tema-${tema}.png` });
  }
  console.log('OK capturas de los cinco temas.');
  assert.deepEqual(errores, [], `errores de página: ${errores}`);
} finally { await browser.close(); }
