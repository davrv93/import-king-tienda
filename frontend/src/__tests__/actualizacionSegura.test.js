// @vitest-environment jsdom
/**
 * Recarga automática tras un despliegue (core/actualizacionSegura.js).
 *
 * Lo que se prueba es la ASIMETRÍA: `motivoParaNoRecargar()` solo devuelve
 * `null` cuando puede demostrar que no hay nada que perder. Cada caso de duda
 * —carrito, modal, campo escrito, pestaña oculta, sin conexión, actividad
 * reciente— tiene que devolver un motivo, porque un falso «es seguro» cuesta
 * una venta y un falso «no es seguro» cuesta un clic.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  motivoParaNoRecargar,
  marcarTrabajoEnCurso,
  trabajoEnCurso,
  OCIO_MS,
} from '../core/actualizacionSegura.js';

// Pestaña ideal: visible, quieta desde hace mucho, con conexión.
const QUIETA = { ahora: 1_000_000, ultimaActividad: 0, offline: false };

function docCon(html = '') {
  document.body.className = '';
  document.body.innerHTML = html;
  return document;
}

describe('motivoParaNoRecargar', () => {
  beforeEach(() => {
    trabajoEnCurso().forEach((k) => marcarTrabajoEnCurso(k, false));
    docCon('');
  });

  it('deja recargar una pestaña visible, quieta y sin nada escrito', () => {
    expect(motivoParaNoRecargar({ doc: docCon('<div>POS</div>'), ...QUIETA })).toBeNull();
  });

  it('bloquea si hay una venta a medias declarada', () => {
    marcarTrabajoEnCurso('pos:carrito', true);
    expect(motivoParaNoRecargar({ doc: docCon(''), ...QUIETA })).toMatch(/pos:carrito/);
    marcarTrabajoEnCurso('pos:carrito', false);
    expect(motivoParaNoRecargar({ doc: docCon(''), ...QUIETA })).toBeNull();
  });

  it('bloquea con un modal abierto (clase de body y capa suelta)', () => {
    const doc = docCon('');
    doc.body.classList.add('modal-open');
    expect(motivoParaNoRecargar({ doc, ...QUIETA })).toMatch(/modal/i);
    doc.body.classList.remove('modal-open');
    expect(motivoParaNoRecargar({ doc: docCon('<div role="dialog"></div>'), ...QUIETA })).toMatch(/modal/i);
  });

  it('bloquea si algún campo de texto tiene contenido, y no delata el contenido', () => {
    const doc = docCon('<input name="doc_cliente">');
    doc.querySelector('input').value = '  ';               // solo espacios: no cuenta
    expect(motivoParaNoRecargar({ doc, ...QUIETA })).toBeNull();
    doc.querySelector('input').value = '70123456';
    const motivo = motivoParaNoRecargar({ doc, ...QUIETA });
    expect(motivo).toMatch(/doc_cliente/);
    expect(motivo).not.toMatch(/70123456/);
  });

  it('bloquea por un textarea escrito y por un campo deshabilitado no', () => {
    const doc = docCon('<textarea name="nota"></textarea><input name="total" disabled value="12.50">');
    expect(motivoParaNoRecargar({ doc, ...QUIETA })).toBeNull();
    doc.querySelector('textarea').value = 'entregar mañana';
    expect(motivoParaNoRecargar({ doc, ...QUIETA })).toMatch(/nota/);
  });

  it('ignora casillas y selects: en React son indistinguibles de su valor inicial', () => {
    const doc = docCon('<input type="checkbox" checked><select><option>a</option><option selected>b</option></select>');
    expect(motivoParaNoRecargar({ doc, ...QUIETA })).toBeNull();
  });

  it('bloquea si el banner ya está a la vista', () => {
    expect(motivoParaNoRecargar({ doc: docCon('<div id="eule-update-banner"></div>'), ...QUIETA })).toMatch(/banner/);
  });

  it('bloquea si el usuario acaba de interactuar', () => {
    const ahora = 1_000_000;
    expect(motivoParaNoRecargar({ doc: docCon(''), ahora, ultimaActividad: ahora - (OCIO_MS - 1) })).toMatch(/interactuar/);
    expect(motivoParaNoRecargar({ doc: docCon(''), ahora, ultimaActividad: ahora - OCIO_MS })).toBeNull();
  });

  it('bloquea sin conexión y sin DOM', () => {
    expect(motivoParaNoRecargar({ doc: docCon(''), ...QUIETA, offline: true })).toMatch(/conexión/);
    expect(motivoParaNoRecargar({ doc: null, ...QUIETA })).toMatch(/DOM/);
    expect(motivoParaNoRecargar()).toBeTruthy();
  });
});
