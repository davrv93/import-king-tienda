import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { Modal } from '../components/ui.jsx';
import NavIcon from '../components/NavIcon.jsx';
import { fetchMorningBrief, sendMorningBrief, fetchMorningConfig, saveMorningConfig, fetchMorningHistory } from '../services/morningService.js';
import '../styles/vistas/morning-report.css';

// Reporte matutino: lo que el dueño recibe cada mañana por correo, en pantalla.
// Se lee como una hoja: arriba cómo cerró ayer y cómo va el mes; abajo lo que
// pide acción hoy (lotes por vencer, productos por agotarse) y lo que más se
// vende. El envío por correo se configura en la columna derecha.

const nf = (n) => new Intl.NumberFormat('es-PE').format(Math.round((n || 0) * 10) / 10);
const pct = (n) => `${nf(n)} %`;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/* «2026-10-15» → «15 oct.» */
function fechaCorta(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso || '—');
  return `${Number(m[3])} ${MESES[Number(m[2]) - 1]?.slice(0, 3) || ''}`;
}
/* «2026-10-09» → «viernes 9 de octubre» */
function fechaLarga(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${DIAS[d.getDay()]} ${d.getDate()} de ${MESES[d.getMonth()]}`;
}
function cuando(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('es-PE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}

export function MorningReportView({ toast: tp }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [d, setD] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [cfg, setCfg] = useState(null);        // {email, programado, hora, destinatarios}
  const [emailEdit, setEmailEdit] = useState('');
  const [horaEdit, setHoraEdit] = useState('07:15');
  const [savingCfg, setSavingCfg] = useState(false);
  const [histOpen, setHistOpen] = useState(false);
  const [hist, setHist] = useState(null);       // null = sin pedir / cargando

  const cargarHistorial = useCallback(async () => {
    try { const r = await fetchMorningHistory(); setHist(r?.envios || []); }
    catch { setHist([]); }
  }, []);
  const abrirHistorial = useCallback(() => { setHistOpen(true); if (hist === null) cargarHistorial(); }, [hist, cargarHistorial]);

  const cargarCfg = useCallback(async () => {
    try { const c = await fetchMorningConfig(); setCfg(c); setEmailEdit(c.email || ''); setHoraEdit(c.hora || '07:15'); }
    catch { /* la config es opcional: si falla, el panel de envío no se muestra */ }
  }, []);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setD(await fetchMorningBrief()); }
    catch (e) { setError(e.message || 'No se pudo cargar el reporte.'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); cargarCfg(); cargarHistorial(); }, [load, cargarCfg, cargarHistorial]);

  const guardarCfg = useCallback(async (patch) => {
    setSavingCfg(true);
    try {
      const c = await saveMorningConfig(patch);
      setCfg(prev => ({ ...prev, ...c }));
      if (patch.email !== undefined || patch.hora !== undefined) toast('Configuración del reporte guardada', 'success');
    } catch (e) { toast(e.message || 'No se pudo guardar', 'warning'); }
    finally { setSavingCfg(false); }
  }, [toast]);

  // Un solo botón guarda correo + hora a la vez (lo que haya cambiado).
  const emailDirty = cfg && emailEdit.trim() !== (cfg.email || '');
  const horaDirty = cfg && horaEdit !== (cfg.hora || '07:15');
  const cfgDirty = emailDirty || horaDirty;
  const guardarTodo = useCallback(() => {
    const patch = {};
    if (emailEdit.trim() !== (cfg?.email || '')) patch.email = emailEdit.trim();
    if (horaEdit !== (cfg?.hora || '07:15')) patch.hora = horaEdit;
    if (Object.keys(patch).length) guardarCfg(patch);
  }, [emailEdit, horaEdit, cfg, guardarCfg]);

  const enviarCorreo = useCallback(async () => {
    setSending(true);
    try {
      const r = await sendMorningBrief();
      if (r?.ok) { toast(`Reporte enviado a ${r.count} destinatario(s): ${(r.sent_to || []).join(', ')}`, 'success'); cargarHistorial(); }
      else toast(r?.message || 'No se pudo enviar el correo.', 'warning');
    } catch (e) { toast(e.message || 'No se pudo enviar el correo.', 'danger'); }
    finally { setSending(false); }
  }, [toast, cargarHistorial]);

  const ahora = new Date();
  const esNoche = ahora.getHours() >= 18 || ahora.getHours() < 5;
  const titulo = esNoche ? 'Reporte nocturno' : 'Reporte matutino';
  const hoyTxt = `${DIAS[ahora.getDay()]} ${ahora.getDate()} de ${MESES[ahora.getMonth()]}`;
  const ultimo = Array.isArray(hist) && hist.length ? hist[0] : null;

  const topMax = useMemo(() => Math.max(1, ...((d?.top10 || []).map(r => Number(r.unidades) || 0))), [d]);
  const meta = d?.meta_mes || null;

  return (
    <section className="mr mr-on">
      {histOpen && (
        <Modal open title="Historial de envíos del reporte" width="md" onClose={() => setHistOpen(false)}>
          {hist === null ? (
            <p className="mr-vacio">Cargando…</p>
          ) : hist.length === 0 ? (
            <p className="mr-vacio">Todavía no hay envíos registrados. Aparecerán aquí en cuanto salga el primero.</p>
          ) : (
            <div className="mr-tabla-wrap">
              <table className="mr-tabla">
                <thead><tr><th>Cuándo</th><th>Canal</th><th>Destino</th><th>Resultado</th></tr></thead>
                <tbody>
                  {hist.map((e, i) => (
                    <tr key={i}>
                      <td className="num">{cuando(e.ts)}</td>
                      <td>{e.canal === 'whatsapp' ? 'WhatsApp' : 'Correo'}</td>
                      <td className="mr-dest">{(e.dest || []).join(', ') || '—'}</td>
                      <td>{e.ok
                        ? <span className="badge success">Enviado</span>
                        : <span className="badge danger" title={e.error || ''}>Falló</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Modal>
      )}

      <header className="mr-head">
        <div>
          <h1>{titulo}</h1>
          <p>{hoyTxt[0].toUpperCase() + hoyTxt.slice(1)} · tu botica en un vistazo{d?.generado ? `, datos de las ${cuando(d.generado).split(', ').pop()}` : ''}</p>
        </div>
        <div className="mr-acciones">
          <Button onClick={load} disabled={loading} title="Volver a pedir las cifras">
            <NavIcon name="refresh" size={15} className={loading ? 'is-girando' : ''} /> {loading ? 'Actualizando…' : 'Actualizar'}
          </Button>
          <Button variant="primary" onClick={enviarCorreo} disabled={sending || loading}>
            <NavIcon name="mail" size={15} /> {sending ? 'Enviando…' : 'Enviar ahora'}
          </Button>
        </div>
      </header>

      {error && (
        <div className="mr-error" role="alert">
          <strong>No se pudo cargar el reporte.</strong> {error} <button type="button" onClick={load}>Reintentar</button>
        </div>
      )}

      <div className="mr-tablero">
        {/* ── Ayer y el mes ── */}
        <section className="mr-panel mr-a-ayer" aria-label="Cómo cerró ayer">
          {loading && !d ? <div className="mr-esqueleto" aria-hidden="true" /> : d && (
            <>
              <div className="mr-ayer">
                <span className="mr-etq">Vendido ayer{d.ventas_ayer?.fecha ? `, ${fechaLarga(d.ventas_ayer.fecha)}` : ''}</span>
                <strong className="mr-monto"><small>S/</small>{Number(d.ventas_ayer?.total || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                <span className="mr-sub">
                  {(d.ventas_ayer?.nro || 0) > 0
                    ? `${d.ventas_ayer.nro} venta${d.ventas_ayer.nro === 1 ? '' : 's'} · ticket promedio ${money((d.ventas_ayer.total || 0) / d.ventas_ayer.nro)}`
                    : 'Ayer no hubo ventas'}
                </span>
              </div>
              {meta ? (() => {
                const p = Math.max(0, Math.min(100, Number(meta.progress_pct || 0)));
                const esperado = Math.max(0, Math.min(100, Number(meta.expected_pct || 0)));
                const adelante = Number(meta.progress_pct || 0) >= Number(meta.expected_pct || 0);
                return (
                  <div className="mr-meta">
                    <div className="mr-meta-fila">
                      <span className="mr-etq">Meta de {MESES[ahora.getMonth()]}</span>
                      <span className="mr-meta-cifra"><b>{money(meta.month_to_date)}</b> de {money(meta.monthly)}</span>
                    </div>
                    <div className="mr-meta-pista" role="img"
                      aria-label={`${pct(meta.progress_pct)} de la meta. A esta altura del mes se esperaba ${pct(meta.expected_pct)}.`}>
                      <i className={meta.achieved ? 'is-lograda' : adelante ? '' : 'is-atras'} style={{ width: `${p}%` }} />
                      {!meta.achieved && <b className="mr-meta-ritmo" style={{ left: `${esperado}%` }} title={`Ritmo esperado a hoy: ${pct(meta.expected_pct)}`} />}
                    </div>
                    <p className={`mr-meta-txt${meta.achieved ? ' is-lograda' : adelante ? ' is-adelante' : ' is-atras'}`}>
                      {meta.achieved
                        ? `Meta superada por ${money(meta.month_to_date - meta.monthly)}.`
                        : <><strong>{adelante ? 'Adelante del ritmo' : 'Por debajo del ritmo'}</strong> · {pct(meta.progress_pct)} logrado, {pct(meta.expected_pct)} esperado a hoy · faltan {money(meta.remaining)} · cierre proyectado {money(meta.projection)}</>}
                    </p>
                  </div>
                );
              })() : (
                <p className="mr-nota">Sin meta definida para este mes. Defínela desde el panel de inicio.</p>
              )}
              <dl className="mr-cifras">
                <div><dt>Margen promedio</dt><dd>{d.margen_promedio != null ? pct(d.margen_promedio) : '—'}</dd><small>últimos 30 días</small></div>
                <div><dt>Clientes nuevos</dt><dd>{d.clientes_nuevos || 0}</dd><small>últimos 7 días</small></div>
                <div><dt>Clientes recurrentes</dt><dd>{d.clientes_recurrentes || 0}</dd><small>con 2 compras o más</small></div>
              </dl>
            </>
          )}
        </section>

        {/* ── Envío por correo ── */}
        <section className="mr-panel mr-a-envio" aria-label="Envío del reporte">
          <header className="mr-panel-head">
            <div>
              <h3>Envío por correo</h3>
              <p>{cfg?.programado ? `Cada día a las ${cfg.hora || '07:15'} (hora de Lima)` : 'Envío automático apagado'}</p>
            </div>
            {cfg && (
              <label className={`mr-switch${cfg.programado ? ' on' : ''}`} title="Envío automático cada día">
                <input type="checkbox" checked={!!cfg.programado} disabled={savingCfg} onChange={e => guardarCfg({ programado: e.target.checked })}
                  aria-label="Enviar el reporte cada día" />
                <span className="track" aria-hidden="true"><span className="thumb" /></span>
              </label>
            )}
          </header>
          {cfg ? (
            <div className="mr-envio">
              <div className="mr-campo">
                <label htmlFor="mr-correos">Correos</label>
                <input id="mr-correos" type="text" value={emailEdit}
                  placeholder={cfg.destinatarios?.length ? cfg.destinatarios.join(', ') : 'correo@botica.pe'}
                  onChange={e => setEmailEdit(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && cfgDirty) guardarTodo(); }} />
                <small>{emailEdit.trim()
                  ? 'Varios correos separados por coma.'
                  : `Sin correo propio va a: ${(cfg.destinatarios || []).join(', ') || 'los usuarios de la botica'}.`}</small>
              </div>
              <div className="mr-campo mr-campo-fila">
                <div>
                  <label htmlFor="mr-hora">Hora</label>
                  <input id="mr-hora" type="time" value={horaEdit} onChange={e => setHoraEdit(e.target.value)} />
                </div>
                <Button variant="primary" disabled={savingCfg || !cfgDirty} onClick={guardarTodo}>
                  {savingCfg ? 'Guardando…' : cfgDirty ? 'Guardar' : 'Guardado'}
                </Button>
              </div>
              <p className="mr-ultimo">
                <span>
                  {ultimo
                    ? <>Último: {cuando(ultimo.ts)} · <span className={ultimo.ok ? 'is-ok' : 'is-mal'}>{ultimo.ok ? 'enviado' : 'falló'}</span></>
                    : hist === null ? 'Consultando el último envío…' : 'Todavía no sale ningún envío.'}
                </span>
                <button type="button" className="mr-link" onClick={abrirHistorial}>Historial</button>
              </p>
            </div>
          ) : <p className="mr-vacio">No se pudo leer la configuración del envío.</p>}
        </section>

        {/* ── Por vencer ── */}
        <section className="mr-panel mr-a-vence">
          <header className="mr-panel-head">
            <div>
              <h3>Por vencer</h3>
              <p>{d ? `${d.por_vencer?.nro || 0} lote${(d.por_vencer?.nro || 0) === 1 ? '' : 's'} en los próximos 90 días` : ' '}</p>
            </div>
          </header>
          <div className="mr-cuerpo">
            {(d?.por_vencer?.detalle || []).length ? (
              <ul className="mr-lista">
                {d.por_vencer.detalle.map((r, i) => (
                  <li key={i}>
                    <span className={`mr-dias${r.dias <= 7 ? ' is-critico' : r.dias <= 30 ? ' is-aviso' : ''}`}>
                      {r.dias <= 0 ? 'Vencido' : `${r.dias} d`}
                    </span>
                    <span className="mr-lista-txt">
                      <strong title={r.producto}>{r.producto}</strong>
                      <small>{nf(r.stock)} u · vence {fechaCorta(r.vence)}</small>
                    </span>
                  </li>
                ))}
              </ul>
            ) : d && <p className="mr-vacio">Ningún lote vence en los próximos 90 días.</p>}
          </div>
        </section>

        {/* ── Stock ── */}
        <section className="mr-panel mr-a-stock">
          <header className="mr-panel-head">
            <div>
              <h3>Para reponer</h3>
              <p>{d ? `${d.agotados || 0} agotado${(d.agotados || 0) === 1 ? '' : 's'} · ${d.por_agotarse?.nro || 0} bajo el mínimo` : ' '}</p>
            </div>
          </header>
          <div className="mr-cuerpo">
            {(d?.por_agotarse?.detalle || []).length ? (
              <ul className="mr-lista mr-lista-simple">
                {d.por_agotarse.detalle.map((nm, i) => (
                  <li key={i}>
                    <span className="mr-punto" aria-hidden="true" />
                    <span className="mr-lista-txt"><strong title={nm}>{nm}</strong></span>
                  </li>
                ))}
              </ul>
            ) : d && <p className="mr-vacio">Ningún producto está bajo el mínimo.</p>}
          </div>
        </section>

        {/* ── Más vendidos ── */}
        <section className="mr-panel mr-a-top">
          <header className="mr-panel-head">
            <div>
              <h3>Más vendidos</h3>
              <p>Unidades en los últimos 30 días</p>
            </div>
          </header>
          <div className="mr-cuerpo">
            {(d?.top10 || []).length ? (
              <ol className="mr-top">
                {d.top10.map((r, i) => (
                  <li key={i}>
                    <span className="mr-top-n">{i + 1}</span>
                    <span className="mr-top-txt">
                      <strong title={r.producto}>{r.producto}</strong>
                      <span className="mr-top-pista"><i style={{ width: `${Math.max(2, (Number(r.unidades) || 0) / topMax * 100)}%` }} /></span>
                    </span>
                    <b>{nf(r.unidades)}</b>
                  </li>
                ))}
              </ol>
            ) : d && <p className="mr-vacio">Todavía no hay ventas en los últimos 30 días.</p>}
          </div>
        </section>
      </div>
    </section>
  );
}
