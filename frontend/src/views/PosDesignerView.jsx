// ══════════════════════════════════════════════════════════════════════════
// PosDesignerView — microapp «POS Designer».
//
// Nace de un cliente que dijo que el punto de venta se ve apachurrado. La
// respuesta no es un rediseño fijo, porque lo que a uno le sobra a otro le
// falta: es dejar que cada negocio decida cuánto aire quiere, qué anchura le
// da al panel de cobro y qué bloques no quiere ver.
//
// La configuración es POR EMPRESA (ajustes de la app instalada). Una caja no
// puede verse distinta de la de al lado según quién inició sesión: el POS es
// una estación de trabajo compartida y la memoria muscular del cajero vale más
// que la preferencia personal de cada uno.
//
// Lo que NO se puede ocultar está en posDesignerService y ni se ofrece. No es
// prudencia excesiva: ocultar el botón de cobrar deja un POS que no vende, y
// el cajero no tiene forma de saber por qué.
// ══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, Badge, Button, useDialog, useToast } from '../core/shared.jsx';
import { configureApp } from '../services/microHubService.js';
import {
  ANCHOS_PANEL, CAJAS, CONFIG_POR_DEFECTO, DENSIDADES, ESENCIALES, OCULTABLES, SLUG_POS_DESIGNER,
  normalizar,
} from '../services/posDesignerService.js';

/* ── Maqueta del POS a escala ────────────────────────────────────────────── */
//
// No es una captura: se redibuja con la misma configuración que se está
// editando, así que lo que se ve es lo que va a quedar. Una imagen fija
// envejecería en cuanto alguien tocara el POS de verdad.

function Maqueta({ cfg }) {
  const dens = DENSIDADES.find(d => d.id === cfg.densidad) || DENSIDADES[0];
  const anch = ANCHOS_PANEL.find(a => a.id === cfg.ancho) || ANCHOS_PANEL[1];
  const oculto = (id) => cfg.ocultos.includes(id);
  const gap = parseInt(dens.gap, 10) / 2;
  const asideFr = Math.round((parseInt(anch.valor, 10) / 360) * 100);

  const caja = {
    background: 'var(--panel,#fff)', border: '1px solid var(--line,#e5e7eb)',
    borderRadius: 8, padding: 7, fontSize: 10, color: 'var(--muted,#64748b)',
  };

  return (
    <div style={{
      display: 'grid', gridTemplateColumns: `1fr ${asideFr}px`, gap,
      background: 'var(--bg,#f4f7fa)', padding: 10, borderRadius: 10,
      border: '1px solid var(--line,#e5e7eb)',
    }}>
      <div style={{ display: 'grid', gap, minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 3, alignItems: 'stretch' }}>
          <div style={{ ...caja, flex: 1, borderColor: 'var(--primary,#067a6f)' }}>🔎 Buscar producto</div>
          {c.caja === 'compacta' && (
            <div style={{ ...caja, width: 34, borderColor: '#16a34a', fontSize: 8, textAlign: 'center' }}>caja</div>
          )}
        </div>
        {c.caja === 'tarjeta' && (
          <div style={{ ...caja, borderColor: '#16a34a', minHeight: 16 }}>Selector de caja</div>
        )}
        {!oculto('chips') && (
          <div style={{ display: 'flex', gap: 4 }}>
            {['Lista', 'Más vendidos', 'Lotes'].map(c => (
              <span key={c} style={{ ...caja, padding: '3px 7px', fontSize: 9 }}>{c}</span>
            ))}
          </div>
        )}
        {!oculto('bestsellers') && <div style={{ ...caja, minHeight: 44 }}>Tablero de más vendidos</div>}
        <div style={{ ...caja, minHeight: 60 }}>Carrito</div>
      </div>

      <div style={{ display: 'grid', gap, alignContent: 'start', minWidth: 0 }}>
        <div style={caja}>Comprobante{!oculto('serie') ? ' · serie' : ''}</div>
        {!oculto('fidelizacion') && <div style={{ ...caja, borderColor: '#16a34a' }}>Cliente frecuente</div>}
        {!oculto('descuentos') && <div style={caja}>Descuentos</div>}
        {!oculto('totales') && <div style={caja}>Subtotal · IGV</div>}
        <div style={caja}>Medios de pago</div>
        {!oculto('vuelto') && <div style={caja}>Efectivo · vuelto</div>}
        <div style={{
          background: 'var(--primary,#067a6f)', color: '#fff', borderRadius: 8,
          padding: cfg.densidad === 'amplia' ? '11px 7px' : '7px', fontSize: 10,
          fontWeight: 800, textAlign: 'center',
        }}>Cobrar S/ 1 248,50</div>
      </div>
    </div>
  );
}

/* ── Vista ───────────────────────────────────────────────────────────────── */

export function PosDesignerView({ toast: toastProp, currentUser, navigate }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [cfg, setCfg] = useState(CONFIG_POR_DEFECTO);
  const [guardado, setGuardado] = useState(CONFIG_POR_DEFECTO);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);

  const esAdmin = (currentUser?.role || '') === 'admin';
  const hayCambios = JSON.stringify(normalizar(cfg)) !== JSON.stringify(normalizar(guardado));

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const res = await apiFetch('/apphub/installed');
      const app = (res?.apps || []).find(a => a.slug === SLUG_POS_DESIGNER);
      const n = normalizar(app?.settings);
      setCfg(n);
      setGuardado(n);
    } catch (err) {
      toast('No se pudo leer la configuración: ' + err.message, 'warning');
    } finally {
      setCargando(false);
    }
  }, [toast]);

  useEffect(() => { cargar(); }, [cargar]);

  const alternar = (id) => setCfg(c => ({
    ...c,
    ocultos: c.ocultos.includes(id) ? c.ocultos.filter(x => x !== id) : [...c.ocultos, id],
  }));

  const guardar = async () => {
    const n = normalizar(cfg);
    const ok = await dialog.confirm({
      title: 'Aplicar a todas las cajas',
      text: n.ocultos.length
        ? `Se ocultarán ${n.ocultos.length} bloque(s) del punto de venta para todos los cajeros de la empresa.`
        : 'Se aplicará esta distribución a todas las cajas de la empresa.',
    });
    if (!ok) return;

    setGuardando(true);
    try {
      await configureApp(SLUG_POS_DESIGNER, { settings: n });
      // El POS lee esto por el mismo canal que las demás microapps; el evento
      // hace que se entere sin recargar la página.
      try { window.dispatchEvent(new CustomEvent('microhub:changed')); } catch { /* noop */ }
      toast('Diseño del POS guardado.', 'success');
      await cargar();
    } catch (err) {
      toast(err.message, 'warning');
    } finally {
      setGuardando(false);
    }
  };

  const restablecer = async () => {
    const ok = await dialog.confirm({
      title: 'Volver al diseño original',
      text: 'El punto de venta queda como venía de fábrica.',
    });
    if (ok) setCfg(CONFIG_POR_DEFECTO);
  };

  const cfgN = normalizar(cfg);

  return (
    <>
      {dialogEl}
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>Diseño del punto de venta</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
              Decide cuánto aire tiene tu POS, qué anchura le das al panel de cobro y qué bloques no quieres ver.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="sm" onClick={cargar} disabled={cargando}>
              {cargando ? 'Cargando...' : 'Recargar'}
            </Button>
            {navigate && <Button size="sm" onClick={() => navigate('pos')}>Ir al POS</Button>}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(260px,340px)', gap: 18, marginTop: 18, alignItems: 'start' }}>
          <div>
            {/* ── Aire ─────────────────────────────────────────────────── */}
            <h3 style={{ fontSize: 13, margin: '0 0 8px' }}>Aire entre bloques</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {DENSIDADES.map(d => (
                <button key={d.id} type="button" onClick={() => setCfg(c => ({ ...c, densidad: d.id }))}
                  title={d.desc}
                  style={{
                    padding: '8px 14px', borderRadius: 10, fontSize: 12.5, cursor: 'pointer',
                    textAlign: 'left',
                    fontWeight: cfgN.densidad === d.id ? 700 : 500,
                    border: '1.5px solid ' + (cfgN.densidad === d.id ? 'var(--primary,#067a6f)' : 'var(--line,#e5e7eb)'),
                    background: cfgN.densidad === d.id ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'transparent',
                  }}>
                  {d.label}
                  <small className="muted" style={{ display: 'block', fontSize: 10.5, fontWeight: 400 }}>{d.desc}</small>
                </button>
              ))}
            </div>

            {/* ── Anchura ──────────────────────────────────────────────── */}
            <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>Anchura del panel de cobro</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {ANCHOS_PANEL.map(a => (
                <button key={a.id} type="button" onClick={() => setCfg(c => ({ ...c, ancho: a.id }))}
                  style={{
                    padding: '7px 16px', borderRadius: 999, fontSize: 12.5, cursor: 'pointer',
                    fontWeight: cfgN.ancho === a.id ? 700 : 500,
                    border: '1.5px solid ' + (cfgN.ancho === a.id ? 'var(--primary,#067a6f)' : 'var(--line,#e5e7eb)'),
                    background: cfgN.ancho === a.id ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'transparent',
                    color: cfgN.ancho === a.id ? 'var(--primary,#067a6f)' : 'var(--muted,#64748b)',
                  }}>{a.label}</button>
              ))}
            </div>
            <p className="muted" style={{ fontSize: 11, marginTop: 6 }}>
              En móvil el POS se apila en una sola columna y esta anchura no aplica.
            </p>

            {/* ── Selector de caja ─────────────────────────────────────── */}
            <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>Selector de caja</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {CAJAS.map(k => (
                <button key={k.id} type="button" onClick={() => setCfg(c => ({ ...c, caja: k.id }))}
                  title={k.desc}
                  style={{
                    padding: '8px 14px', borderRadius: 10, fontSize: 12.5, cursor: 'pointer',
                    textAlign: 'left',
                    fontWeight: cfgN.caja === k.id ? 700 : 500,
                    border: '1.5px solid ' + (cfgN.caja === k.id ? 'var(--primary,#067a6f)' : 'var(--line,#e5e7eb)'),
                    background: cfgN.caja === k.id ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'transparent',
                  }}>
                  {k.label}
                  <small className="muted" style={{ display: 'block', fontSize: 10.5, fontWeight: 400 }}>{k.desc}</small>
                </button>
              ))}
            </div>

            {/* ── Qué se ve ────────────────────────────────────────────── */}
            <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>Qué se muestra</h3>
            <div style={{ display: 'grid', gap: 8 }}>
              {OCULTABLES.map(b => {
                const visible = !cfgN.ocultos.includes(b.id);
                return (
                  <label key={b.id} className="app-check" style={{
                    display: 'flex', gap: 10, padding: '9px 11px',
                    border: '1px solid var(--line,#e5e7eb)', borderRadius: 10, cursor: 'pointer',
                  }}>
                    <input type="checkbox" checked={visible} onChange={() => alternar(b.id)} />
                    <span style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: 13 }}>{b.label}</strong>
                      <small className="muted" style={{ display: 'block', fontSize: 11.5 }}>{b.desc}</small>
                      {!visible && b.aviso && (
                        <small style={{ display: 'block', fontSize: 11.5, color: '#c2780a', marginTop: 3 }}>
                          ⚠️ {b.aviso}
                        </small>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>

            {/* ── Intocables ───────────────────────────────────────────── */}
            <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>
              Siempre visibles <Badge type="info">no se pueden ocultar</Badge>
            </h3>
            <p className="muted" style={{ fontSize: 11.5, margin: '0 0 8px' }}>
              Cada uno de estos es el único camino para hacer algo. Sin ellos el POS no vende, y el cajero
              no tendría forma de saber por qué.
            </p>
            <div style={{ display: 'grid', gap: 6 }}>
              {ESENCIALES.map(b => (
                <div key={b.id} style={{
                  padding: '8px 11px', borderRadius: 10, fontSize: 12,
                  background: 'var(--panel-2,#f6f8fa)', border: '1px dashed var(--line,#e5e7eb)',
                }}>
                  <strong style={{ fontSize: 12.5 }}>{b.label}</strong>
                  <small className="muted" style={{ display: 'block', fontSize: 11 }}>{b.desc}</small>
                </div>
              ))}
            </div>
          </div>

          {/* ── Maqueta ────────────────────────────────────────────────── */}
          <div style={{ position: 'sticky', top: 12 }}>
            <h3 style={{ fontSize: 13, margin: '0 0 8px' }}>Cómo quedará</h3>
            <Maqueta cfg={cfgN} />
            <p className="muted" style={{ fontSize: 11, marginTop: 8 }}>
              Maqueta a escala del punto de venta. Se redibuja con lo que estás eligiendo.
            </p>
          </div>
        </div>

        {/* ── Guardar ──────────────────────────────────────────────────── */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 20, paddingTop: 14, borderTop: '1px solid var(--line,#e5e7eb)' }}>
          {esAdmin ? (
            <Button size="sm" variant="primary" onClick={guardar} disabled={guardando || !hayCambios}>
              {guardando ? 'Guardando...' : hayCambios ? 'Aplicar a todas las cajas' : 'Sin cambios'}
            </Button>
          ) : (
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>
              El diseño del POS lo define el administrador: es el mismo para todas las cajas del negocio.
            </p>
          )}
          <Button size="sm" onClick={restablecer} style={{ marginLeft: 'auto' }}>Volver al original</Button>
        </div>
      </section>
    </>
  );
}

export default PosDesignerView;
