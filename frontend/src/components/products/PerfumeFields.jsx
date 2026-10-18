// ═══════════════════════════════════════════════════════════════════════════
// FICHA CORTA DE PERFUME — la que ve el rubro perfumería
// (capabilities.simpleProductForm). Una sola tarjeta: lo que el cliente de la
// tienda necesita para elegir y lo que la caja necesita para cobrar. Nada de
// registro sanitario, lotes ni temperaturas.
//
// No guarda nada por su cuenta: escribe en el `form` de ProductCatalogView y el
// `save()` de siempre lo manda. Los datos propios del rubro viajan en
// `form.atributos` (ProductController::sanearAtributos decide qué se queda).
// ═══════════════════════════════════════════════════════════════════════════

import React from 'react';
import { Button, Field } from '../../core/shared.jsx';

export const CONCENTRACIONES = ['Parfum', 'Extrait de Parfum', 'Eau de Parfum', 'Eau de Toilette', 'Eau de Cologne', 'Body splash', 'Body mist'];
export const FAMILIAS = ['Floral', 'Frutal', 'Gourmand', 'Oriental / ámbar', 'Amaderada', 'Cítrica', 'Aromática', 'Acuática', 'Chipre', 'Fougère', 'Especiada'];

export function leerAtributos(raw) {
  let a = raw;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = null; } }
  a = a && typeof a === 'object' ? a : {};
  const n = a.notas && typeof a.notas === 'object' ? a.notas : {};
  return {
    genero: a.genero || '',
    ml: a.ml ? String(a.ml) : '',
    familia: a.familia || '',
    notas: { salida: n.salida || '', corazon: n.corazon || '', fondo: n.fondo || '' },
    descripcion: a.descripcion || '',
    publicado: a.publicado !== false,
    destacado: !!a.destacado,
    fotos: Array.isArray(a.fotos) ? a.fotos : [],
  };
}

const GENEROS = [['mujer', 'Mujer'], ['hombre', 'Hombre'], ['unisex', 'Unisex']];

export default function PerfumeFields({
  form, set, setForm, selected, photo, categoryField, marcaField,
  precio, costo, onPrecio, onCosto,
  stockInicial, onStockInicial, stockActual, onAjustarStock,
}) {
  const at = leerAtributos(form.atributos);
  const setAt = (k, v) => setForm((f) => ({ ...f, atributos: { ...leerAtributos(f.atributos), [k]: v } }));
  const setNota = (k, v) => setForm((f) => {
    const cur = leerAtributos(f.atributos);
    return { ...f, atributos: { ...cur, notas: { ...cur.notas, [k]: v } } };
  });

  return (
    <div className="pf-ficha">
      <div className="catalog-form-section">
        <h3>Perfume</h3>
        <div className="pf-ficha-top">
          <div className="pf-ficha-foto">{photo}</div>
          <div className="form-grid three">
            <Field label="Nombre *">
              <input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Ej. Club de Nuit Intense Man" />
            </Field>
            <Field label="Marca" hint={marcaField ? 'Es la categoría del perfume: filtra la tienda, la lista y los reportes.' : undefined}>
              {marcaField || <input value={form.manufacturer || ''} onChange={(e) => set('manufacturer', e.target.value)} placeholder="Ej. Armaf" />}
            </Field>
            <Field label="Concentración">
              <select value={form.concentration || ''} onChange={(e) => set('concentration', e.target.value)}>
                <option value="">—</option>
                {CONCENTRACIONES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Contenido (ml)">
              <input type="number" min="0" inputMode="numeric" value={at.ml} onChange={(e) => setAt('ml', e.target.value)} placeholder="100" />
            </Field>
            <Field label="Género">
              <div className="pf-seg" role="radiogroup" aria-label="Género">
                {GENEROS.map(([id, label]) => (
                  <button key={id} type="button" role="radio" aria-checked={at.genero === id}
                    className={at.genero === id ? 'is-on' : ''} onClick={() => setAt('genero', at.genero === id ? '' : id)}>
                    {label}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Familia olfativa">
              <input list="pf-familias" value={at.familia} onChange={(e) => setAt('familia', e.target.value)} placeholder="Ej. Amaderada" />
              <datalist id="pf-familias">{FAMILIAS.map((f) => <option key={f} value={f} />)}</datalist>
            </Field>
            {categoryField}
            <Field label="Código de barras">
              <input value={form.barcode || ''} onChange={(e) => set('barcode', e.target.value)} placeholder="Escanea o déjalo autogenerado" />
            </Field>
          </div>
        </div>
      </div>

      <div className="catalog-form-section" style={{ marginTop: 18, paddingTop: 18, borderTop: '1px solid var(--line)' }}>
        <h3 style={{ marginTop: 0 }}>Precio y stock</h3>
        <div className="form-grid three">
          <Field label="Precio de venta S/ *">
            <input type="number" min="0" step="0.01" inputMode="decimal" value={precio} onChange={(e) => onPrecio(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label="Costo S/" hint="Lo que te costó; sirve para la utilidad. Opcional.">
            <input type="number" min="0" step="0.01" inputMode="decimal" value={costo} onChange={(e) => onCosto(e.target.value)} placeholder="0.00" />
          </Field>
          {selected ? (
            <Field label="Stock actual">
              <div className="pf-stock">
                <b>{stockActual}</b>
                <Button size="sm" onClick={onAjustarStock}>Ajustar stock</Button>
              </div>
            </Field>
          ) : (
            <Field label="Stock inicial" hint="Unidades que tienes hoy. Luego se mueve con ventas y compras.">
              <input type="number" min="0" inputMode="numeric" value={stockInicial} onChange={(e) => onStockInicial(e.target.value)} placeholder="0" />
            </Field>
          )}
          <Field label="Stock mínimo">
            <input type="number" min="0" inputMode="numeric" value={form.minStock} onChange={(e) => set('minStock', e.target.value)} placeholder="2" />
          </Field>
        </div>
      </div>

      <details className="catalog-form-section compact" style={{ marginTop: 18, padding: '16px 18px' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 700, color: 'var(--text)' }}>Tienda web <small style={{ color: 'var(--muted)', fontWeight: 500 }}>descripción y notas</small></summary>
        <div style={{ marginTop: 14, display: 'grid', gap: 12 }}>
          <div className="check-grid">
            <label><input type="checkbox" checked={at.publicado} onChange={(e) => setAt('publicado', e.target.checked)} /> Visible en la tienda web</label>
            <label><input type="checkbox" checked={at.destacado} onChange={(e) => setAt('destacado', e.target.checked)} /> Destacado en la portada</label>
          </div>
          <Field label="Descripción corta">
            <textarea rows={3} maxLength={600} value={at.descripcion} onChange={(e) => setAt('descripcion', e.target.value)}
              placeholder="Una o dos frases: cómo huele y para qué ocasión." />
          </Field>
          <div className="form-grid three">
            <Field label="Notas de salida"><input value={at.notas.salida} onChange={(e) => setNota('salida', e.target.value)} placeholder="Bergamota, piña" /></Field>
            <Field label="Notas de corazón"><input value={at.notas.corazon} onChange={(e) => setNota('corazon', e.target.value)} placeholder="Abedul, jazmín" /></Field>
            <Field label="Notas de fondo"><input value={at.notas.fondo} onChange={(e) => setNota('fondo', e.target.value)} placeholder="Almizcle, ámbar gris" /></Field>
          </div>
        </div>
      </details>
    </div>
  );
}
