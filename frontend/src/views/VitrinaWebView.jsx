// ═══════════════════════════════════════════════════════════════════════════
// VITRINA WEB EXPRESS — la mini página pública de la botica: horario,
// WhatsApp, servicios y destacados con oferta, más el QR para la puerta.
// La página vive en un enlace firmado y solo existe con la app activa.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, asArray, Button, Field, useDialog, useToast } from '../core/shared.jsx';
import { usePermission } from '../core/permissions.js';
import { getActiveVertical } from '../verticals/index.js';
import CategoriasTienda from '../components/CategoriasTienda.jsx';
import TiendaDisenoPanel from '../components/TiendaDisenoPanel.jsx';

const NAVY = '#0d2340';
const soles = (v) => 'S/ ' + Number(v || 0).toFixed(2);

export default function VitrinaWebView({ toast: toastProp, currentUser }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialogEl } = useDialog();

  const [data, setData] = useState(null);   // {config, link, qr_b64, app_activa}
  const [cfg, setCfg] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [busca, setBusca] = useState('');
  const [sugeridos, setSugeridos] = useState([]);

  const cargar = useCallback(async () => {
    try {
      const r = await apiFetch('/botica/vitrina/config');
      setData(r); setCfg(r.config);
    } catch (e) { aviso(e.message || 'No se pudo cargar la vitrina.', 'danger'); }
  }, [aviso]);

  useEffect(() => { cargar(); }, [cargar]);

  const vitCan = usePermission(currentUser).can;
  const guardar = async (extra = {}) => {
    if (! vitCan('vitrina:config')) { aviso('Tu rol no puede editar la tienda (vitrina:config).', 'warning'); return; }
    setGuardando(true);
    try {
      const r = await apiFetch('/botica/vitrina/config', { method: 'POST', body: { ...cfg, ...extra } });
      setData(r); setCfg(r.config);
      aviso('Vitrina guardada; el cambio ya está en la página pública.', 'success');
    } catch (e) { aviso(e.message || 'No se pudo guardar.', 'danger'); }
    finally { setGuardando(false); }
  };

  const buscar = async (q) => {
    setBusca(q);
    if (q.trim().length < 2) { setSugeridos([]); return; }
    try {
      const r = await apiFetch(`/botica/vitrina/buscar-productos?f=${encodeURIComponent(q)}`);
      setSugeridos(asArray(r?.items));
    } catch (e) { /* buscador es atajo */ }
  };

  const agregar = (p) => {
    if ((cfg.destacados || []).some((d) => d.id === p.id)) { aviso('Ese producto ya está en la vitrina.', 'warning'); return; }
    setCfg({ ...cfg, destacados: [...(cfg.destacados || []), { ...p, oferta: null }] });
    setBusca(''); setSugeridos([]);
  };

  // Rubro con tienda web propia (perfumería): se configura además cómo se cobra.
  const esTienda = getActiveVertical()?.id === 'perfumeria';
  const comps = cfg?.comprobantes || ['nota'];
  const marcarComp = (k, on) => {
    const next = on ? [...new Set([...comps, k])] : comps.filter((x) => x !== k);
    if (!next.length) { aviso('Deja al menos un comprobante activo.', 'warning'); return; }
    setCfg({ ...cfg, comprobantes: ['nota', 'boleta', 'factura'].filter((x) => next.includes(x)) });
  };
  const pagos = cfg?.pagos || { yape: {}, transferencia: {} };
  const setPago = (medio, campo, v) => setCfg({ ...cfg, pagos: { ...pagos, [medio]: { ...(pagos[medio] || {}), [campo]: v } } });

  if (!cfg) return <section className="panel span-12"><p className="muted" style={{ padding: 18 }}>Cargando la vitrina…</p></section>;

  return (
    <section className="panel span-12">
      {dialogEl}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <h2 style={{ borderLeft: `4px solid ${NAVY}`, paddingLeft: 9, margin: 0, fontSize: 18 }}>{esTienda ? 'Tienda web' : 'Vitrina Web'}</h2>
          <p className="muted" style={{ margin: '3px 0 0 13px', fontSize: 12.5 }}>
            {esTienda
              ? 'Tu tienda pública: textos, ofertas, qué comprobante entregas y los datos para que el cliente pague.'
              : 'La página pública de tu botica: servicios, ofertas y el botón de pedir por WhatsApp. Pega el QR en la puerta.'}
          </p>
        </div>
        <Button size="sm" variant="primary" onClick={() => guardar()} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar cambios'}</Button>
      </div>

      <div className="vitrina-layout">
        <div style={{ display: 'grid', gap: 14 }}>
          {/* ── Identidad ── */}
          <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '14px 16px', display: 'grid', gap: 10 }}>
            <strong style={{ fontSize: 13 }}>1 · Lo que dice tu página</strong>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <Field label={esTienda ? 'Titular del inicio' : 'Nombre a mostrar (vacío = el de tu empresa)'}>
                <input value={cfg.titulo} onChange={(e) => setCfg({ ...cfg, titulo: e.target.value })} placeholder={esTienda ? 'El lujo del perfume árabe' : 'Botica Lima'} />
              </Field>
              <Field label="Horario">
                <input value={cfg.horario} onChange={(e) => setCfg({ ...cfg, horario: e.target.value })} placeholder="Lun–Sáb 8 a. m. – 10 p. m." />
              </Field>
              <Field label="WhatsApp de pedidos (vacío = el de la empresa)">
                <input value={cfg.whatsapp} onChange={(e) => setCfg({ ...cfg, whatsapp: e.target.value })} placeholder="904737368" />
              </Field>
              <Field label="Delivery">
                <input value={cfg.delivery_texto} onChange={(e) => setCfg({ ...cfg, delivery_texto: e.target.value })} placeholder="Gratis en el barrio" />
              </Field>
            </div>
            <Field label="Mensaje de bienvenida (opcional)">
              <input value={cfg.bajada} onChange={(e) => setCfg({ ...cfg, bajada: e.target.value })} placeholder={esTienda ? 'Perfumes originales. Elige, añade y recibe tu número de orden al instante.' : 'Siempre pensando en la salud de tu familia.'} />
            </Field>
            {!esTienda && <Field label="Tipo de negocio (cambia los textos de la página)">
              <select value={cfg.rubro || 'botica'} onChange={(e) => setCfg({ ...cfg, rubro: e.target.value })} style={{ maxWidth: 260 }}>
                <option value="botica">Botica / farmacia</option>
                <option value="tienda">Tienda (otro rubro)</option>
              </select>
            </Field>}
            {/* Colores de la marca: pintan el encabezado y los botones de la tienda pública. */}
            {!esTienda && <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
              {[['color', 'Color de marca (encabezado)', '#0d2340'], ['color2', 'Color de acción (botones y precios)', '#00a651']].map(([k, lbl, def]) => (
                <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5 }}>
                  <input type="color" value={cfg[k] || def}
                    onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })}
                    style={{ width: 34, height: 26, minHeight: 0, padding: 0, border: '1px solid var(--line,#dde4ec)', borderRadius: 6, cursor: 'pointer' }} />
                  {lbl}
                  {cfg[k] && (
                    <button type="button" onClick={() => setCfg({ ...cfg, [k]: '' })}
                      style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, color: 'var(--muted,#64748b)', cursor: 'pointer', textDecoration: 'underline' }}>
                      restablecer
                    </button>
                  )}
                </label>
              ))}
            </div>}
            {!esTienda && <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, cursor: 'pointer' }}>
              <input type="checkbox" checked={!!cfg.mostrar_servicios} onChange={(e) => setCfg({ ...cfg, mostrar_servicios: e.target.checked })}
                style={{ width: 16, height: 16, minHeight: 0, minWidth: 0, padding: 0, margin: 0, flex: 'none', accentColor: '#00a651' }} />
              Mostrar los servicios de la botica con sus precios (salen solos del catálogo)
            </label>}
          </div>

          {esTienda && <TiendaDisenoPanel value={cfg.diseno} onChange={(diseno) => setCfg({ ...cfg, diseno })} />}

          {/* ── Destacados ── */}
          <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '14px 16px', display: 'grid', gap: 10 }}>
            <strong style={{ fontSize: 13 }}>2 · Ofertas y destacados (hasta 12)</strong>
            {/* Período de las ofertas: fuera del rango los precios de oferta NO se
                aplican en la tienda (vuelven al precio normal solos). */}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5 }}>
              <span style={{ fontWeight: 700 }}>Vigencia de las ofertas:</span>
              <input type="date" value={cfg.ofertas_desde || ''} onChange={(e) => setCfg({ ...cfg, ofertas_desde: e.target.value })} style={{ minHeight: 32 }} />
              <span className="muted">al</span>
              <input type="date" value={cfg.ofertas_hasta || ''} onChange={(e) => setCfg({ ...cfg, ofertas_hasta: e.target.value })} style={{ minHeight: 32 }} />
              {(cfg.ofertas_desde || cfg.ofertas_hasta) ? (
                <>
                  {data?.config && data.config.ofertas_vigentes === false && (
                    <span style={{ fontSize: 11.5, fontWeight: 700, color: '#c2780a' }}>fuera del período: la tienda muestra precios normales</span>
                  )}
                  <button type="button" onClick={() => setCfg({ ...cfg, ofertas_desde: '', ofertas_hasta: '' })}
                    style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, color: 'var(--muted,#64748b)', cursor: 'pointer', textDecoration: 'underline' }}>
                    sin límite
                  </button>
                </>
              ) : (
                <span className="muted" style={{ fontSize: 11.5 }}>sin fechas = siempre activas</span>
              )}
            </div>
            <div style={{ position: 'relative' }}>
              <input value={busca} onChange={(e) => buscar(e.target.value)} placeholder="Busca un producto de tu catálogo…" style={{ width: '100%', boxSizing: 'border-box' }} />
              {sugeridos.length > 0 && (
                <div style={{ position: 'absolute', zIndex: 10, left: 0, right: 0, background: 'var(--panel,#fff)', border: '1px solid var(--line,#dde4ec)', borderRadius: 8, marginTop: 3, overflow: 'hidden', boxShadow: '0 8px 22px rgba(13,35,64,.12)' }}>
                  {sugeridos.map((p) => (
                    <button key={p.id} type="button" onClick={() => agregar(p)}
                      style={{ display: 'flex', width: '100%', gap: 8, justifyContent: 'space-between', border: 0, background: 'none', font: 'inherit', fontSize: 12.5, padding: '7px 11px', cursor: 'pointer' }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.nombre}</span>
                      <b style={{ fontVariantNumeric: 'tabular-nums' }}>{soles(p.precio)}</b>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {(cfg.destacados || []).length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 12 }}>Sin destacados todavía: busca arriba y agrégalos. La oferta es opcional — si la pones, el precio normal sale tachado.</p>
            ) : (cfg.destacados || []).map((d, i) => (
              <div key={d.id} style={{ display: 'flex', gap: 10, alignItems: 'center', border: '1px solid var(--line,#eef2f7)', borderRadius: 9, padding: '7px 11px' }}>
                <span style={{ flex: 1, fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.nombre}</span>
                <span className="muted" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', textDecoration: d.oferta ? 'line-through' : 'none' }}>{soles(d.precio)}</span>
                <input type="number" step="0.10" min="0" value={d.oferta ?? ''} placeholder="Oferta S/"
                  onChange={(e) => { const v = [...cfg.destacados]; v[i] = { ...d, oferta: e.target.value === '' ? null : Number(e.target.value) }; setCfg({ ...cfg, destacados: v }); }}
                  style={{ width: 90, minHeight: 30, fontSize: 12 }} />
                <button type="button" onClick={() => setCfg({ ...cfg, destacados: cfg.destacados.filter((x) => x.id !== d.id) })}
                  style={{ border: 0, background: 'none', padding: 0, fontSize: 12, fontWeight: 700, color: '#dc2626', cursor: 'pointer' }}>Quitar</button>
              </div>
            ))}
          </div>

          {esTienda && <CategoriasTienda aviso={aviso} />}
          {esTienda && (
            <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', display: 'grid', gap: 12 }}>
              <strong style={{ fontSize: 13 }}>3 · Cobro en la tienda web</strong>
              <div style={{ display: 'grid', gap: 6 }}>
                <span style={{ fontSize: 12.5, fontWeight: 700 }}>Comprobante que entregas por los pedidos web</span>
                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                  {[['nota', 'Nota de venta'], ['boleta', 'Boleta electrónica'], ['factura', 'Factura electrónica']].map(([k, lbl]) => (
                    <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, cursor: 'pointer' }}>
                      <input type="checkbox" checked={comps.includes(k)} onChange={(e) => marcarComp(k, e.target.checked)}
                        style={{ width: 16, height: 16, minHeight: 0, minWidth: 0, padding: 0, margin: 0, flex: 'none' }} />
                      {lbl}
                    </label>
                  ))}
                </div>
                <p className="muted" style={{ margin: 0, fontSize: 11.5 }}>
                  {comps.length === 1
                    ? `El cliente no elige: recibe ${({ nota: 'una nota de venta', boleta: 'una boleta', factura: 'una factura' })[comps[0]]}.`
                    : 'El cliente elige entre los marcados al hacer su pedido.'}
                  {' '}Activa boleta y factura cuando tengas listo el envío a SUNAT (Comprobantes SUNAT).
                </p>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
                <Field label="Yape · número"><input value={pagos.yape?.numero || ''} onChange={(e) => setPago('yape', 'numero', e.target.value)} placeholder="9XX XXX XXX" inputMode="tel" /></Field>
                <Field label="Yape · titular"><input value={pagos.yape?.titular || ''} onChange={(e) => setPago('yape', 'titular', e.target.value)} /></Field>
                <Field label="Banco"><input value={pagos.transferencia?.banco || ''} onChange={(e) => setPago('transferencia', 'banco', e.target.value)} placeholder="BCP" /></Field>
                <Field label="Número de cuenta"><input value={pagos.transferencia?.cuenta || ''} onChange={(e) => setPago('transferencia', 'cuenta', e.target.value)} inputMode="numeric" /></Field>
                <Field label="CCI"><input value={pagos.transferencia?.cci || ''} onChange={(e) => setPago('transferencia', 'cci', e.target.value)} inputMode="numeric" /></Field>
                <Field label="Titular de la cuenta"><input value={pagos.transferencia?.titular || ''} onChange={(e) => setPago('transferencia', 'titular', e.target.value)} /></Field>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 11.5 }}>Sin número de Yape, la tienda le pide al cliente que lo solicite por WhatsApp. El voucher se ve en «Pedidos web» al confirmar el pago.</p>
            </div>
          )}
          {esTienda && (
            <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', display: 'grid', gap: 10 }}>
              <strong style={{ fontSize: 13 }}>4 · Envío a provincia por Shalom</strong>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, cursor: 'pointer' }}>
                <input type="checkbox" checked={!!cfg.shalom} onChange={(e) => setCfg({ ...cfg, shalom: e.target.checked })}
                  style={{ width: 16, height: 16, minHeight: 0, minWidth: 0, padding: 0, margin: 0, flex: 'none' }} />
                Ofrecer «Envío por Shalom» al hacer el pedido
              </label>
              <p className="muted" style={{ margin: 0, fontSize: 11.5 }}>El cliente escribe la oficina de destino. Sale en la orden, el ticket y la venta.</p>
            </div>
          )}
        </div>

        {/* ── La puerta: enlace + QR ── */}
        <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '14px 16px', display: 'grid', gap: 10, textAlign: 'center' }}>
          <strong style={{ fontSize: 13, textAlign: 'left' }}>3 · Tu enlace y el QR de la puerta</strong>
          {data?.qr_b64 ? (
            <img src={`data:image/png;base64,${data.qr_b64}`} alt="QR de la vitrina" style={{ width: '78%', margin: '0 auto', border: '1px solid var(--line,#dde4ec)', borderRadius: 12, background: '#fff', padding: 8 }} />
          ) : (
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>El QR se genera al guardar (si el generador no responde, usa el enlace).</p>
          )}
          {data?.link && (
            <>
              <div style={{ fontSize: 10.5, fontFamily: 'ui-monospace, Menlo, monospace', overflowWrap: 'anywhere', color: 'var(--muted,#64748b)' }}>{data.link}</div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                <Button size="sm" onClick={() => window.open(esTienda && data.tienda_url ? data.tienda_url : data.link, '_blank', 'noopener,noreferrer')}>Ver mi página</Button>
                <Button size="sm" onClick={() => { try { navigator.clipboard.writeText(data.link); aviso('Enlace copiado.', 'success'); } catch (e) { aviso('Cópialo a mano del recuadro.', 'warning'); } }}>Copiar</Button>
                <Button size="sm" onClick={() => window.open(`${data.link}?cartel=1`, '_blank', 'noopener,noreferrer')}>Cartel para imprimir</Button>
              </div>
            </>
          )}
          {data && !data.app_activa && (
            <p style={{ margin: 0, fontSize: 12, color: '#c2780a', fontWeight: 600 }}>
              La app está desactivada: la página pública responde «no encontrado» hasta activarla en Aplicaciones. Puedes dejarla configurada desde ya.
            </p>
          )}
          <p className="muted" style={{ margin: 0, fontSize: 11, textAlign: 'left' }}>
            Los precios de la página se leen del catálogo en el momento: si cambias un precio, la vitrina lo refleja sola.
          </p>
        </div>
      </div>
    </section>
  );
}
