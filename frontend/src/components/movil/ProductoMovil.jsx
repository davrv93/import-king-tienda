// ══════════════════════════════════════════════════════════════════════════
// ProductoMovil — la ficha de un producto en un celular: sus lotes y por qué
// sale ese precio.
//
// Sustituye al Drawer «Detalle del producto» de Inventario SOLO por debajo de
// 640px. Sigue la mesa «Producto» del lienzo: nombre, dos cifras (en stock y
// se vende a), los lotes como tarjetas con «SE VENDE ESTE» / «VENCE ANTES», y
// la regla escrita en pantalla en vez de que el cajero la adivine.
//
// La regla es la del negocio (dueño, 15-09-2026): con varios lotes, el precio
// lo pone el lote MÁS CARO con stock, no el que vence antes. FEFO decide de
// qué pila SALE la mercadería; el más caro decide cuánto cuesta. Un lote sin
// stock no puede seguir encareciendo el producto.
// ══════════════════════════════════════════════════════════════════════════
import React, { useMemo } from 'react';
import { Badge, Button, HojaMovil } from '../ui.jsx';

const money = (v) => `S/ ${Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const BLOQUEADOS = ['cuarentena', 'bloqueado', 'digemid', 'rechazado'];

const cantidad = (l) => Number(l.qty_available ?? l.qty ?? 0);
const bloqueado = (l) => BLOQUEADOS.includes(String(l.quality_status || l.status || ''));
const fechaVence = (l) => {
  const v = l.expiry_date || l.expiry_label;
  if (!v) return null;
  const d = new Date(String(v).slice(0, 10));
  return Number.isNaN(d.getTime()) ? null : d;
};
const venceTexto = (l) => {
  const d = fechaVence(l);
  if (!d) return l.expiry_label || l.expiry_date || null;
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
};
const compradoTexto = (l) => {
  const v = l.received_at || l.created_at;
  if (!v) return null;
  const d = new Date(String(v).slice(0, 10));
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/**
 * Quién manda en cada cosa: el lote más caro con stock pone el precio (regla
 * tope); el que vence antes con stock sale primero (FEFO). Pueden ser el mismo.
 */
export function lotesQueMandan(lotes = []) {
  const vivos = lotes.filter((l) => cantidad(l) > 0 && !bloqueado(l));
  if (!vivos.length) return { regulador: null, fefo: null };
  const regulador = vivos.reduce((mejor, l) => (Number(l.price || 0) > Number(mejor.price || 0) ? l : mejor), vivos[0]);
  const conFecha = vivos.filter((l) => fechaVence(l));
  const fefo = conFecha.length
    ? conFecha.reduce((antes, l) => (fechaVence(l) < fechaVence(antes) ? l : antes), conFecha[0])
    : null;
  return { regulador, fefo };
}

export function ProductoMovil({ open, onClose, producto, nombreDeLote, unidad = 'unid.', onVender, onMerma }) {
  const lotes = Array.isArray(producto?.lots) ? producto.lots : [];
  const { regulador, fefo } = useMemo(() => lotesQueMandan(lotes), [lotes]);
  const enStock = lotes.reduce((s, l) => s + cantidad(l), 0);
  const nombre = (l) => (typeof nombreDeLote === 'function' ? nombreDeLote(l) : (l.lot_code || l.code || l.lot || `Lote ${l.id}`));
  const ordenados = useMemo(() => {
    const peso = (l) => (l === regulador ? 0 : l === fefo ? 1 : cantidad(l) > 0 && !bloqueado(l) ? 2 : 3);
    return [...lotes].sort((a, b) => peso(a) - peso(b) || (fechaVence(a)?.getTime() || Infinity) - (fechaVence(b)?.getTime() || Infinity));
  }, [lotes, regulador, fefo]);

  if (!producto) return null;
  const presentacion = producto.presentation || producto.presentationSummary || lotes[0]?.presentation || null;
  const haySegundo = !!regulador && !!fefo && regulador !== fefo;

  return (
    <HojaMovil
      open={open}
      title={producto.name}
      onClose={onClose}
      className="mv-producto"
      footer={(
        <>
          {onMerma && regulador && <Button onClick={() => onMerma(regulador)}>Registrar merma</Button>}
          {onVender && <Button variant="primary" onClick={onVender} disabled={!regulador}>Añadir a la venta</Button>}
        </>
      )}
    >
      {(presentacion || producto.lightSensitive) && (
        <p className="mv-producto-sub">{[presentacion, producto.lightSensitive ? 'Proteger de la luz' : null].filter(Boolean).join(' · ')}</p>
      )}

      <div className="mv-producto-cifras">
        <div>
          <span className="mv-producto-etiqueta">En stock</span>
          <strong>{enStock.toLocaleString('es-PE')} <small>{unidad}</small></strong>
        </div>
        <div>
          <span className="mv-producto-etiqueta">Se vende a</span>
          {regulador
            ? <strong>{money(regulador.price)}</strong>
            : <strong className="mv-producto-sin">—<small>sin lotes con stock</small></strong>}
        </div>
      </div>

      <h2 className="mv-producto-h2">Lotes · {lotes.length}</h2>
      {lotes.length === 0 && <p className="mv-producto-nota">Este producto no tiene lotes registrados. Sin lote no hay precio ni vencimiento que mostrar.</p>}
      <div className="mv-producto-lotes">
        {ordenados.map((l) => {
          const esRegulador = l === regulador;
          const esFefo = l === fefo;
          const sinStock = cantidad(l) <= 0;
          const noVender = bloqueado(l);
          const vence = venceTexto(l);
          const comprado = compradoTexto(l);
          return (
            <article className={`mv-producto-lote${esRegulador ? ' manda' : ''}${sinStock || noVender ? ' apagado' : ''}`} key={l.id}>
              <div className="mv-producto-lote-cab">
                <strong>{nombre(l)}</strong>
                {esRegulador && <span className="mv-producto-sello vende">SE VENDE ESTE</span>}
                {esFefo && haySegundo && <span className="mv-producto-sello antes">VENCE ANTES</span>}
                {noVender && <Badge type="danger">No vender</Badge>}
                <span className="mv-producto-lote-precio">{money(l.price)}</span>
              </div>
              <div className="mv-producto-lote-detalle">
                {cantidad(l).toLocaleString('es-PE')} {unidad}
                {vence ? ` · vence ${vence}` : ''}
                {comprado ? ` · comprado el ${comprado}` : ''}
                {(l.location_code || l.location) ? ` · ${l.location_code || l.location}` : ''}
              </div>
            </article>
          );
        })}
      </div>

      {lotes.length > 1 && (
        <div className="mv-producto-regla">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 16v-5M12 7.5v.01" /></svg>
          <p>
            Se cobra el precio del <strong>lote más caro con stock</strong>, no el del que vence antes.
            {haySegundo ? ' El que vence antes es el que sale primero del estante.' : ''}
            {' '}Es la regla de la tienda, y la pantalla la dice en vez de que el cajero la adivine.
          </p>
        </div>
      )}
    </HojaMovil>
  );
}

export default ProductoMovil;
