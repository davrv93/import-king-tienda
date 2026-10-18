// Prueba local de lectura: usa el catálogo del backend y no crea pedidos.
// Con Vite en marcha: node qa-presentacion.mjs
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const require = createRequire(new URL('../frontend/package.json', import.meta.url));
const puppeteer = require('puppeteer-core');
const base = process.env.IK_QA_URL || 'http://127.0.0.1:5620/import-king/';
const salida = process.env.IK_QA_SALIDA || '/tmp/ik-presentacion-qa';
const datos = await fetch(`${base}api/public/tienda`).then((r) => { assert.ok(r.ok); return r.json(); });
mkdirSync(salida, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const errores = [];
let override = {};
try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => errores.push(error.message));
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === new URL(`${base}api/public/tienda`).pathname) {
      r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...datos, diseno: { ...datos.diseno, ...override } }) });
    } else r.continue();
  });
  const pausa = (ms = 250) => new Promise((r) => setTimeout(r, ms));
  const abrir = async (ruta = '') => {
    await page.goto(base + ruta, { waitUntil: 'networkidle2' });
    await page.waitForSelector('body.lista');
  };
  // La máscara conserva los píxeles del producto y elimina el suelo blanco.
  const recorte = await page.goto(`${base}perfumes/beach-party-recorte.svg`);
  assert.ok(recorte.ok(), 'Falta la fotografía original con máscara vectorial');
  const sinOverflow = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Desbordamiento horizontal');
  for (const [ancho, alto] of [[1440, 900], [390, 844]]) {
    await page.setViewport({ width: ancho, height: alto });
    await abrir();
    assert.equal(await page.$('#catalogo'), null, 'El inicio no debe montar el catálogo');
    assert.equal(await page.$('.relato'), null, 'No debe volver el relato negro');
    assert.ok(await page.$('.marcas-indice'), 'Se conserva Elige tu marca');
    assert.ok((await page.$$('.car-item')).length <= 6);
    assert.ok(await page.$('#ik-contorno'), 'Falta el tratamiento de contornos');
    assert.ok(await page.$('img[src$="beach-party-recorte.svg"]'), 'No se aplica la máscara a Beach Party');
    await sinOverflow();
    await pausa(900);
    await page.screenshot({ path: `${salida}/inicio-${ancho}.png` });
    await page.$eval('.marcas-indice', (el) => el.scrollIntoView());
    await page.screenshot({ path: `${salida}/marcas-${ancho}.png` });
    for (const progreso of [.10, .30, .58]) {
      await page.$eval('.ciudad-portada', (el, p) => scrollTo(0, el.offsetTop + (el.offsetHeight - innerHeight) * p), progreso);
      await pausa(350);
      const estado = await page.$eval('.ciudad-portada', (el) => ({
        nace: Number(el.style.getPropertyValue('--nace')),
        frasco: Number(el.style.getPropertyValue('--frasco')),
        gotas: [...el.querySelectorAll('.ciudad-gota')].filter((g) => Number(g.style.opacity) > .1).length,
      }));
      if (progreso === .10) { assert.equal(estado.nace, 0); assert.equal(estado.frasco, 0); assert.ok(estado.gotas > 0); }
      if (progreso === .30) assert.ok(estado.nace > 0 && estado.nace < 1);
      if (progreso === .58) { assert.equal(estado.nace, 1); assert.equal(estado.frasco, 1); }
      await page.screenshot({ path: `${salida}/bruma-${ancho}-${progreso}.png` });
    }
    await page.$eval('.ciudad-portada', (el) => scrollTo(0, el.offsetTop + (el.offsetHeight - innerHeight) * .90));
    await pausa(1900);
    assert.equal(await page.$$eval('[data-ciudad-perfume].on', (els) => els.length), 1);
    assert.equal(await page.$eval('[data-ciudad-ir="2"]', (el) => el.getAttribute('aria-pressed')), 'true');
    await page.$eval('[data-ciudad-ir="0"]', (el) => el.click());
    assert.equal(await page.$eval('[data-ciudad-ir="0"]', (el) => el.getAttribute('aria-pressed')), 'true');
    await pausa(1900);
    await page.screenshot({ path: `${salida}/ciudad-${ancho}.png` });
    await page.$eval('.marca-indice', (el) => el.click());
    await page.waitForSelector('[data-grilla-cat] .card');
    assert.ok(new URL(page.url()).searchParams.get('cat'), 'La marca abre el catálogo filtrado');
    assert.equal((await page.$$('[data-grilla-cat] .card')).length, 12);
    await sinOverflow();
    await pausa(1300);
    await page.screenshot({ path: `${salida}/catalogo-${ancho}.png` });
    const primera = await page.$eval('.card', (el) => el.dataset.busca);
    await page.click('[data-pag-cat="2"]');
    await pausa();
    assert.notEqual(await page.$eval('.card', (el) => el.dataset.busca), primera);
    assert.equal(new URL(page.url()).searchParams.get('page'), '2');
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.catalogo [aria-current="page"]');
    assert.equal(await page.$eval('[aria-current="page"]', (el) => el.textContent), '2');
    await page.type('[data-busca-cat]', 'no-existe-qa');
    assert.equal((await page.$$('[data-grilla-cat] .card')).length, 0);
    assert.equal(await page.$eval('[data-vacio-cat]', (el) => el.hidden), false);
    await page.click('[data-limpiar-cat]');
    await page.select('[data-orden-cat]', 'precio_asc');
    const precios = await page.$$eval('.card-precio', (els) => els.map((el) => Number(el.textContent.replace(/[^0-9.]/g, ''))));
    assert.deepEqual(precios, [...precios].sort((a, b) => a - b));
    await page.$eval('.card-comprar', (el) => el.click());
    assert.ok(Number(await page.$eval('[data-cuenta]', (el) => el.textContent)) > 0);
    console.log(`OK ${ancho}px: marcas, ciudad, catálogo, paginación, filtros y bolsa`);
  }
  override = { inicio_estilo: 'esencial', ciudad_activa: false, catalogo_por_pagina: 8, catalogo_columnas: 3, catalogo_densidad: 'amplia', catalogo_detalles: false, animaciones: false };
  await abrir();
  assert.equal((await page.$$('.car-item')).length, 1);
  assert.equal(await page.$('.ciudad-portada'), null);
  await abrir('catalogo');
  assert.equal((await page.$$('.card')).length, 8);
  assert.equal(await page.$eval('.catalogo', (el) => el.dataset.columnas), '3');
  assert.equal(await page.$eval('.card-det', (el) => getComputedStyle(el).display), 'none');
  await page.click('[data-tema-btn]');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.tema), 'oscuro');
  await sinOverflow();
  await page.screenshot({ path: `${salida}/catalogo-oscuro-390.png` });
  await page.click('[data-tema-btn]');
  override = { ciudad_activa: true, animaciones: true };
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await abrir();
  assert.ok(await page.$('.ciudad-portada.fija'));
  assert.equal((await page.$$('[data-ciudad-perfume][inert]')).length, 0);
  await sinOverflow();
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  override = { ciudad_activa: true, animaciones: false };
  await abrir();
  assert.ok(await page.$('.ciudad-portada.fija'), 'La configuración puede desactivar el movimiento sin depender del SO');
  assert.equal((await page.$$('[data-ciudad-perfume][inert]')).length, 0);
  assert.deepEqual(errores, []);
  console.log(`OK: opciones de diseño y movimiento reducido. Capturas: ${salida}`);
} finally { await browser.close(); }
