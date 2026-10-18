import { test } from 'node:test';
import assert from 'node:assert/strict';
import { disenoTienda, paginaCatalogo, perfumesPortada } from './src/presentacion.js';

const productos = [
  { id: 1, nombre: 'Ámbar', marca: 'Marca A', cat: 8, img: '/1.png', stock: 2, precio: 90 },
  { id: 2, nombre: 'Noche', marca: 'Marca B', cat: 9, img: '/2.png', stock: 3, precio: 150, oferta: 80 },
  { id: 3, nombre: 'Brisa', marca: 'Marca A', cat: 8, img: '/3.png', stock: 0, precio: 100 },
  { id: 4, nombre: 'Sin foto', marca: 'Marca A', cat: 8, img: null, stock: 2, precio: 70 },
];

test('el catálogo combina marca, búsqueda sin tildes y precio de oferta antes de paginar', () => {
  const r = paginaCatalogo(productos, { f: 'ambar', g: '8', pagina: 99 }, 8);
  assert.deepEqual(r.items.map((p) => p.id), [1]);
  assert.equal(r.pagina, 1);
  const orden = paginaCatalogo(productos, { o: 'precio_asc', pagina: 2 }, 2);
  assert.deepEqual(orden.items.map((p) => p.id), [1, 3]);
  assert.equal(orden.total, 4);
  assert.equal(paginaCatalogo(productos, { f: 'inexistente' }, 12).total, 0);
  assert.equal(paginaCatalogo(productos, { pagina: -4 }, 12).pagina, 1);
});

test('la portada respeta orden de destacados, disponibilidad y límite sin modificar el catálogo', () => {
  assert.deepEqual(perfumesPortada(productos, [{ id: 2 }, { id: 3 }], 2).map((p) => p.id), [2, 1]);
  assert.deepEqual(productos.map((p) => p.id), [1, 2, 3, 4]);
  assert.equal(perfumesPortada(productos, [], 1).length, 1);
});

test('las opciones no admitidas no se convierten en estilos o tamaños arbitrarios', () => {
  const d = disenoTienda({ catalogo_columnas: '99;display:none', catalogo_por_pagina: 0, ciudad_activa: false, animaciones: false });
  assert.equal(d.catalogo_columnas, 4);
  assert.equal(d.catalogo_por_pagina, 12);
  assert.equal(d.ciudad_activa, false);
  assert.equal(d.animaciones, false);
  assert.equal(disenoTienda(null).inicio_estilo, 'editorial');
});
