import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, money } from '../core/shared.jsx';
import { CARD, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import {
  searchPharma, fetchPharmaProduct,
  AVISO_PROFESIONAL, MODOS, SUGERENCIAS, expiryTone, expiryLabel,
} from '../services/pharmaSearchService.js';

// ══════════════════════════════════════════════════════════════════════════
// Buscador Farmacéutico Interno — microapp del MicroHub.
//
// Buscador de mostrador: el boticario escribe nombre comercial, principio
// activo, código, o describe la necesidad del paciente, y ve QUÉ HAY EN SU
// INVENTARIO (stock, lote, vencimiento, precio, si pide receta) más los
// equivalentes con el mismo principio activo.
//
// Esta app NO lleva ImpactHero a propósito: no diagnostica nada, es una
// herramienta. Un número grande arriba ("S/ tanto en juego") sería decorado,
// no información. El protagonista acá es la caja de búsqueda: el boticario
// tiene un cliente delante y necesita escribir y leer, no interpretar KPIs.
//
// Regla sanitaria: esto NO da consejo médico ni posología. Lo bloqueado por
// DIGEMID sale marcado en rojo y al final, jamás como sugerencia de venta.
// ══════════════════════════════════════════════════════════════════════════

function Chip({ children, tone = 'var(--muted)', solid = false }) {
  return (
    <span style={{
      fontSize: 10.5, fontWeight: 700, borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap',
      color: solid ? '#fff' : tone,
      background: solid ? tone : `color-mix(in srgb, ${tone} 12%, transparent)`,
      border: solid ? 'none' : `1px solid color-mix(in srgb, ${tone} 35%, transparent)`,
    }}>{children}</span>
  );
}

/** Tabla compacta de lotes: cantidad, vencimiento y estado sanitario. */
function Lotes({ lotes }) {
  if (!lotes || lotes.length === 0) {
    return <p className="muted" style={{ fontSize: 11.5, margin: '6px 0 0' }}>Sin lotes registrados (stock del maestro de productos).</p>;
  }
  return (
    <div style={{ overflowX: 'auto', marginTop: 6 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
        <thead>
          <tr style={{ borderBottom: '1px solid var(--line)' }}>
            <th style={{ textAlign: 'left', padding: '3px 6px', fontWeight: 600 }}>Lote</th>
            <th style={{ textAlign: 'right', padding: '3px 6px', fontWeight: 600 }}>Cant.</th>
            <th style={{ textAlign: 'left', padding: '3px 6px', fontWeight: 600 }}>Vence</th>
            <th style={{ textAlign: 'left', padding: '3px 6px', fontWeight: 600 }}>Estado</th>
          </tr>
        </thead>
        <tbody>
          {lotes.map((l, i) => (
            <tr key={i} style={{ borderBottom: '1px solid var(--line)', opacity: l.bloqueado ? 0.85 : 1 }}>
              <td style={{ padding: '3px 6px', fontWeight: 600 }}>{l.lote || '—'}</td>
              <td style={{ padding: '3px 6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {l.cantidad === null || l.cantidad === undefined ? '—' : num(l.cantidad)}
              </td>
              <td style={{ padding: '3px 6px', color: expiryTone(l.dias) }}>
                {l.vence || '—'}{l.dias !== null && l.dias !== undefined ? ` · ${expiryLabel(l.dias)}` : ''}
              </td>
              <td style={{ padding: '3px 6px' }}>
                {l.bloqueado
                  ? <Chip tone="var(--danger)" solid>⛔ {l.calidad || l.estado || 'bloqueado'}</Chip>
                  : <span className="muted">{l.estado || 'disponible'}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Tarjeta de producto. `bloqueado` cambia todo el marco a rojo: es la señal
 * de "no vender" que el boticario tiene que ver antes que el precio.
 *
 * `lotes` solo se despliega en la ficha. En la lista de resultados el detalle
 * lote por lote convierte cada tarjeta en media pantalla y hay que hacer
 * scroll para comparar dos productos; ahí basta el stock y el vencimiento
 * más próximo, que ya vienen resumidos en el propio producto.
 */
function ProductCard({ p, onOpen, lotes = false }) {
  const bloqueado = !!p.bloqueado;
  const sinStock = Number(p.stock || 0) <= 0 && Number(p.stock_lotes || 0) <= 0;
  const nLotes = (p.lotes || []).length;

  return (
    <div style={{
      ...CARD,
      padding: 12,
      borderColor: bloqueado ? 'var(--danger)' : 'var(--line)',
      borderLeft: `4px solid ${bloqueado ? 'var(--danger)' : (sinStock ? 'var(--warning)' : 'var(--success)')}`,
      background: bloqueado ? 'color-mix(in srgb, var(--danger) 6%, var(--panel-2))' : 'var(--panel-2)',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0, flex: '1 1 220px' }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 14, color: bloqueado ? 'var(--danger)' : 'var(--text)' }}>{p.nombre}</strong>
            {bloqueado && <Chip tone="var(--danger)" solid>⛔ Bloqueado DIGEMID</Chip>}
            {p.receta && <Chip tone="var(--warning)">🩺 Receta</Chip>}
            {p.controlado && <Chip tone="var(--danger)">🔒 Controlado</Chip>}
          </div>
          <div className="muted" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.45 }}>
            {p.principio_activo
              ? <span><strong style={{ color: 'var(--text)' }}>{p.principio_activo}</strong>{p.concentracion ? ` ${p.concentracion}` : ''}</span>
              : <span>Principio activo no registrado</span>}
            {p.forma ? ` · ${p.forma}` : ''}
            {p.presentacion ? ` · ${p.presentacion}` : ''}
            {p.laboratorio ? ` · ${p.laboratorio}` : ''}
            {p.codigo ? ` · cód. ${p.codigo}` : ''}
          </div>
        </div>

        <div style={{ textAlign: 'right', flex: '0 0 auto' }}>
          <div style={{ fontSize: 19, fontWeight: 850, color: bloqueado ? 'var(--danger)' : 'var(--primary, #0f766e)', fontVariantNumeric: 'tabular-nums' }}>
            {money(p.precio)}
          </div>
          <div style={{
            fontSize: 12.5, fontWeight: 700, marginTop: 2,
            color: sinStock ? 'var(--danger)' : 'var(--success)',
          }}>
            {sinStock ? 'Sin stock' : `${num(p.stock_lotes > 0 ? p.stock_lotes : p.stock)} und.`}
          </div>
          {p.vence_proximo && (
            <div style={{ fontSize: 10.5, marginTop: 2, color: expiryTone(p.dias_para_vencer) }}>
              ⏳ vence {p.vence_proximo}{nLotes > 0 && !lotes ? ` · ${nLotes} lote(s)` : ''}
            </div>
          )}
        </div>
      </div>

      {bloqueado && p.motivos_bloqueo && p.motivos_bloqueo.length > 0 && (
        <div style={{
          marginTop: 8, padding: '7px 9px', borderRadius: 8, fontSize: 11.5, lineHeight: 1.5,
          background: 'color-mix(in srgb, var(--danger) 10%, transparent)',
          border: '1px solid color-mix(in srgb, var(--danger) 30%, transparent)',
          color: 'var(--danger)',
        }}>
          <strong>No dispensar.</strong>
          <ul style={{ margin: '3px 0 0', paddingLeft: 16 }}>
            {p.motivos_bloqueo.map((m, i) => <li key={i}>{m}</li>)}
          </ul>
          {p.alerta && p.alerta.titulo && (
            <div style={{ marginTop: 4, fontStyle: 'italic' }}>“{p.alerta.titulo}”</div>
          )}
        </div>
      )}

      {lotes && <Lotes lotes={p.lotes} />}

      {onOpen && (
        <div style={{ marginTop: 8 }}>
          <Button size="sm" onClick={() => onOpen(p.id)}>Ver lotes y equivalentes</Button>
        </div>
      )}
    </div>
  );
}

export function PharmaSearchView({ toast: toastProp, navigate }) {
  const [q, setQ] = useState('');
  const [modo, setModo] = useState('texto');
  const [data, setData] = useState(null);
  const [ficha, setFicha] = useState(null);
  const [loading, setLoading] = useState(false);
  const [notInstalled, setNotInstalled] = useState(false);
  const [err, setErr] = useState(null);
  const inputRef = useRef(null);

  // El shell pasa `toast` como función; useToast() devuelve {toasts, add}, así
  // que se aceptan ambas formas sin romper si no llega nada.
  const notify = useCallback((msg, kind = 'warning') => {
    if (typeof toastProp === 'function') toastProp(msg, kind);
    else if (toastProp && typeof toastProp.add === 'function') toastProp.add(msg, kind);
  }, [toastProp]);

  const buscar = useCallback(async (texto, modoUsar) => {
    const term = (texto !== undefined ? texto : q).trim();
    const m = modoUsar || modo;
    if (term.length < 2) {
      notify('Escribe al menos 2 caracteres para buscar.', 'warning');
      return;
    }
    setLoading(true);
    setErr(null);
    setFicha(null);
    try {
      const r = await searchPharma(term, m);
      setData(r);
      setNotInstalled(false);
    } catch (e) {
      if (isGate(e)) setNotInstalled(true);
      else { setErr(e.message || 'No se pudo completar la búsqueda.'); notify(e.message || 'Error en la búsqueda', 'error'); }
    } finally {
      setLoading(false);
    }
  }, [q, modo, notify]);

  const abrirFicha = useCallback(async (id) => {
    setLoading(true);
    try {
      const r = await fetchPharmaProduct(id);
      setFicha(r);
    } catch (e) {
      if (isGate(e)) setNotInstalled(true);
      else notify(e.message || 'No se pudo abrir la ficha', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  // El foco arranca en el buscador: la app existe para escribir en esa caja.
  // Va después de los estados para no referenciar `inputRef` antes de tiempo.
  useEffect(() => {
    if (inputRef.current) inputRef.current.focus();
  }, []);

  if (notInstalled) {
    return <NotInstalled icon="💊" title="Buscador Farmacéutico Interno" navigate={navigate} />;
  }

  const resultados = (data && data.resultados) || [];
  const alternativas = (data && data.alternativas) || [];
  const bloqueados = (data && data.bloqueados) || [];
  const interp = data && data.interpretacion;
  const aviso = (data && data.aviso) || (ficha && ficha.aviso) || AVISO_PROFESIONAL;
  const modoActual = MODOS.find((m) => m.key === modo) || {};

  const conStock = resultados.filter((r) => Number(r.stock_lotes || r.stock || 0) > 0).length;
  const conReceta = resultados.filter((r) => r.receta).length;

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>💊 Buscador Farmacéutico</h2>
        <span className="muted" style={{ fontSize: 11.5 }}>Solo muestra lo que existe en TU inventario</span>
      </div>

      {/* ── El buscador: lo primero y lo más grande de la vista ────────── */}
      <div style={{
        borderRadius: 14, padding: '14px 16px', marginBottom: 12,
        background: 'color-mix(in srgb, var(--primary, #0f766e) 6%, var(--panel-2))',
        border: '1px solid color-mix(in srgb, var(--primary, #0f766e) 28%, transparent)',
      }}>
        <form
          onSubmit={(e) => { e.preventDefault(); buscar(); }}
          style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
        >
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={modo === 'natural' ? 'Ej.: algo para la tos de un niño' : 'Ej.: paracetamol, amoxicilina 500, 7501…'}
            style={{
              flex: '1 1 280px', minWidth: 0, fontSize: 17, padding: '13px 15px', borderRadius: 10,
              border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)',
            }}
          />
          <Button type="submit" variant="primary" disabled={loading}>
            {loading ? 'Buscando…' : '🔍 Buscar'}
          </Button>
        </form>

        {/* Modo + atajos en una sola línea: son ajustes del buscador, no
            secciones aparte que merezcan su propio bloque. */}
        <div style={{ display: 'flex', gap: 6, marginTop: 9, flexWrap: 'wrap', alignItems: 'center' }}>
          {MODOS.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => setModo(m.key)}
              style={{
                borderRadius: 999, padding: '4px 11px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
                border: `1px solid ${modo === m.key ? 'var(--primary, #0f766e)' : 'var(--line)'}`,
                background: modo === m.key ? 'var(--primary, #0f766e)' : 'transparent',
                color: modo === m.key ? '#fff' : 'var(--text)',
              }}
            >{m.label}</button>
          ))}
          <span className="muted" style={{ fontSize: 11, flex: '1 1 160px' }}>{modoActual.hint}</span>
        </div>

        <div style={{ display: 'flex', gap: 5, marginTop: 7, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="muted" style={{ fontSize: 11 }}>Prueba:</span>
          {SUGERENCIAS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                const m = /\s/.test(s) && s.split(/\s+/).length > 2 ? 'natural' : 'texto';
                setQ(s); setModo(m); buscar(s, m);
              }}
              style={{
                border: '1px dashed var(--line)', background: 'transparent', color: 'var(--muted)',
                borderRadius: 999, padding: '2px 9px', fontSize: 11, cursor: 'pointer',
              }}
            >{s}</button>
          ))}
        </div>
      </div>

      {err && (
        <div style={{ ...CARD, padding: 10, borderColor: 'var(--danger)', color: 'var(--danger)', marginBottom: 10, fontSize: 12.5 }}>
          {err}
        </div>
      )}

      {/* ── Interpretación de la IA (nunca productos, solo términos) ──── */}
      {interp && (
        <div style={{ ...CARD, padding: 10, marginBottom: 10, borderStyle: 'dashed' }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11.5, fontWeight: 700 }}>
              {data.ai ? '🤖 Se buscó por:' : '📄 Se buscó por:'}
            </span>
            {(interp.principios_activos || []).map((p) => <Chip key={`pa-${p}`} tone="var(--primary, #0f766e)">{p}</Chip>)}
            {(interp.categorias || []).map((c) => <Chip key={`cat-${c}`} tone="var(--info, #0284c7)">{c}</Chip>)}
          </div>
          {interp.notas && <p className="muted" style={{ fontSize: 11.5, margin: '5px 0 0', lineHeight: 1.45 }}>{interp.notas}</p>}
          <p className="muted" style={{ fontSize: 10.5, margin: '5px 0 0' }}>
            La IA solo traduce la necesidad a términos de búsqueda. Los productos salen de tu inventario real; no sugiere marcas, dosis ni tratamientos.
          </p>
        </div>
      )}

      {/* ── Qué se encontró: una línea, no cuatro tarjetas ────────────── */}
      {data && !ficha && resultados.length > 0 && (
        <p className="muted" style={{ fontSize: 12.5, margin: '0 0 8px' }}>
          <strong style={{ color: 'var(--text)' }}>{num(resultados.length)}</strong> coincidencia(s) para “{data.consulta}”
          {' · '}<span style={{ color: 'var(--success)', fontWeight: 700 }}>{num(conStock)} con stock</span>
          {conReceta > 0 && <>{' · '}<span style={{ color: 'var(--warning)', fontWeight: 700 }}>{num(conReceta)} pide receta</span></>}
          {bloqueados.length > 0 && <>{' · '}<span style={{ color: 'var(--danger)', fontWeight: 700 }}>{num(bloqueados.length)} bloqueado(s)</span></>}
        </p>
      )}

      {/* ── Ficha del producto ───────────────────────────────────────── */}
      {ficha && ficha.producto && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>📋 Ficha del producto</h3>
            <Button size="sm" onClick={() => setFicha(null)}>← Volver a resultados</Button>
          </div>
          <ProductCard p={ficha.producto} lotes />
          {(ficha.alternativas || []).length > 0 && (
            <>
              <h4 style={{ margin: '10px 0 6px', fontSize: 13.5 }}>🔁 Equivalentes con el mismo principio activo</h4>
              <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
                {ficha.alternativas.map((a) => <ProductCard key={`fa-${a.id}`} p={a} />)}
              </div>
            </>
          )}
        </div>
      )}

      {/* ── Resultados ───────────────────────────────────────────────── */}
      {data && !ficha && (
        <>
          {resultados.length > 0 ? (
            <div style={{ display: 'grid', gap: 8 }}>
              {resultados.map((p) => <ProductCard key={p.id} p={p} onOpen={abrirFicha} />)}
            </div>
          ) : (
            <p className="muted" style={{ fontSize: 13 }}>
              No hay nada en tu inventario para “{data.consulta}”.
              {modo === 'texto' && ' Prueba con el principio activo o cambia a lenguaje natural.'}
            </p>
          )}

          {alternativas.length > 0 && (
            <>
              <h3 style={{ margin: '14px 0 2px', fontSize: 14 }}>🔁 Equivalentes disponibles</h3>
              <p className="muted" style={{ fontSize: 11.5, margin: '0 0 8px' }}>
                Mismo principio activo, ordenados por disponibilidad y precio. El cambio lo autoriza el químico farmacéutico.
              </p>
              <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
                {alternativas.map((a) => <ProductCard key={`alt-${a.id}`} p={a} onOpen={abrirFicha} />)}
              </div>
            </>
          )}

          {bloqueados.length > 0 && (
            <>
              <h3 style={{ margin: '14px 0 2px', fontSize: 14, color: 'var(--danger)' }}>⛔ Bloqueados por DIGEMID — no dispensar</h3>
              <p className="muted" style={{ fontSize: 11.5, margin: '0 0 8px' }}>
                Van al final y solo para que los identifiques y los retires del mostrador; nunca como sugerencia de venta.
              </p>
              <div style={{ display: 'grid', gap: 8 }}>
                {bloqueados.map((b) => <ProductCard key={`blq-${b.id}`} p={b} />)}
              </div>
            </>
          )}
        </>
      )}

      {!data && !loading && (
        <p className="muted" style={{ fontSize: 13 }}>
          Escribe un nombre comercial, un principio activo o un código de barras — o describe la necesidad del paciente y cambia a “lenguaje natural”.
        </p>
      )}

      {/* ── Aviso profesional fijo ───────────────────────────────────── */}
      <p className="muted" style={{ fontSize: 10.5, marginTop: 16, lineHeight: 1.55 }}>
        <strong>⚠️ Aviso profesional.</strong> {aviso}
      </p>
    </section>
  );
}

export default PharmaSearchView;
