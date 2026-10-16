import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as Shared from '../core/shared.jsx';

const { apiFetch, useDialog } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Alertas antifraude — bandeja y configuración (fiel a Alertas.dc.html).
 *
 * Qué resuelve: el dueño no vive en el local. Mientras no está, alguien puede
 * anular una venta cobrada, hacerse un descuento o sacar plata de la caja.
 * Todo eso YA quedaba anotado en la auditoría del sistema; lo que faltaba era
 * que alguien lo mirara.
 *
 * OJO con el ruido, que es lo que mata esta función: NUNCA sale un correo por
 * alerta. El servidor junta lo de una ventana corta en un solo resumen y tiene
 * tope diario. Si alguien quiere «mejorar» esto haciendo que cada alerta avise
 * al instante, es exactamente lo que no se debe hacer: un dueño que recibe 40
 * correos deja de leerlos y la función muere. La pantalla explica los frenos
 * para que se entienda por qué a veces el aviso llega agrupado.
 *
 * Canales, sin adornos: el CORREO se envía solo desde el servidor; el WhatsApp
 * queda como enlace wa.me para mandar en un tap, porque el sistema no tiene
 * proveedor de WhatsApp contratado. La UI lo dice tal cual.
 * ══════════════════════════════════════════════════════════════════════════ */

const MAX_CONTACTS = 3;
const EMPTY_CONTACT = { name: '', email: '', phone: '' };

const CSS = `
.frd { display: flex; gap: 18px; align-items: flex-start; }
.frd-col-a { flex: 1.35; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.frd-col-b { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }

.frd-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); display: flex; flex-direction: column; }
.frd-lab { font-size: 11px; font-weight: 800; letter-spacing: .5px; color: var(--muted); }
.frd-hd { padding: 13px 18px; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; gap: 2px; }
.frd-hint { font-size: 11px; color: var(--muted); line-height: 1.5; }

/* Aviso rector: de dónde salen las alertas */
.frd-hero { background: var(--panel); border: 1px solid var(--line); border-left: 3px solid var(--primary);
  border-radius: 12px; padding: 14px 18px; display: flex; align-items: flex-start; gap: 14px;
  box-shadow: var(--shadow-sm); margin-bottom: 16px; }
.frd-hero-ic { width: 32px; height: 32px; border-radius: 10px; background: var(--primary-bg);
  display: grid; place-items: center; flex-shrink: 0; font-size: 15px; }
.frd-hero b { font-size: 13px; font-weight: 800; color: var(--text); display: block; }
.frd-hero span { font-size: 12px; color: var(--text-2); line-height: 1.5; }

/* Resumen */
.frd-tiles { display: flex; gap: 12px; }
.frd-tile { flex: 1; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 13px 15px; display: flex; flex-direction: column; gap: 2px; box-shadow: var(--shadow-sm); }
.frd-tile.alert { border-left: 3px solid var(--danger); }
.frd-tile-n { font-size: 20px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); }
.frd-tile.alert .frd-tile-n { color: var(--danger); }
.frd-tile-sub { font-size: 11.5px; font-weight: 650; color: var(--muted); }

/* Filtros */
.frd-filters { padding: 11px 14px; display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.frd-chip { font-size: 11.5px; font-weight: 650; color: var(--text); background: var(--panel);
  border: 1px solid var(--line); border-radius: 99px; padding: 5px 12px; cursor: pointer; font-family: inherit; }
.frd-chip.on { background: var(--primary); border-color: var(--primary); color: #fff; font-weight: 750; }
.frd-link { border: 0; background: none; font-family: inherit; font-size: 11.5px; font-weight: 700;
  color: var(--primary); cursor: pointer; padding: 0; }
.frd-link:disabled { color: var(--muted); cursor: default; }

/* Lista */
.frd-row { padding: 14px 16px; border-bottom: 1px solid var(--line-soft, var(--line));
  display: flex; align-items: flex-start; gap: 12px; }
.frd-row:last-child { border-bottom: 0; }
.frd-row.nuevo { border-left: 3px solid var(--muted); background: var(--panel); }
.frd-row.nuevo.alta { border-left-color: var(--danger); }
.frd-row.nuevo.media { border-left-color: var(--warn, #b45309); }
.frd-row.visto { background: var(--panel-2); opacity: .62; padding: 12px 16px; align-items: center; }
.frd-ic { width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center;
  font-size: 14px; flex-shrink: 0; background: var(--panel-2); }
.frd-row.nuevo.alta .frd-ic { background: var(--danger-bg, rgba(179,18,46,.08)); }
.frd-row.nuevo.media .frd-ic { background: var(--warn-bg, rgba(180,83,9,.08)); }
.frd-msg { font-size: 13.5px; font-weight: 750; line-height: 1.45; color: var(--text); }
.frd-row.visto .frd-msg { font-size: 12.5px; font-weight: 550; color: var(--text-2); }
.frd-meta { font-size: 11.5px; color: var(--muted); line-height: 1.45; }
.frd-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.frd-side { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; flex-shrink: 0; }

.frd-pill { font-size: 10.5px; font-weight: 700; border-radius: 99px; padding: 3px 9px; white-space: nowrap; }
.frd-pill.ok { color: var(--ok, #047857); background: var(--ok-bg, rgba(4,120,87,.09)); border: 1px solid var(--ok-line, rgba(4,120,87,.22)); }
.frd-pill.mute { color: var(--muted); background: var(--panel-2); border: 1px solid var(--line); }
.frd-pill.warn { color: var(--warn, #b45309); background: var(--warn-bg, rgba(180,83,9,.08)); border: 1px solid var(--warn-line, rgba(180,83,9,.22)); }
.frd-tag { font-size: 10px; font-weight: 800; letter-spacing: .4px; border-radius: 99px; padding: 2.5px 9px; }
.frd-tag.alta { color: var(--danger); background: var(--danger-bg, rgba(179,18,46,.07)); border: 1px solid var(--danger-line, rgba(179,18,46,.2)); }
.frd-tag.media { color: var(--warn, #b45309); background: var(--warn-bg, rgba(180,83,9,.07)); border: 1px solid var(--warn-line, rgba(180,83,9,.2)); }
.frd-tag.baja { color: var(--muted); background: var(--panel-2); border: 1px solid var(--line); }
.frd-btn-sm { font-size: 11.5px; font-weight: 700; color: var(--primary); border: 1px solid var(--line);
  border-radius: 9px; padding: 5px 11px; background: var(--panel); cursor: pointer; font-family: inherit; }

/* Interruptor */
.frd-switch-row { padding: 16px 18px; display: flex; align-items: center; gap: 14px; }
.frd-switch { width: 46px; height: 26px; border-radius: 99px; border: 0; padding: 3px; cursor: pointer;
  background: var(--line-strong); display: flex; align-items: center; justify-content: flex-start; flex-shrink: 0; }
.frd-switch.on { background: var(--primary); justify-content: flex-end; }
.frd-switch i { width: 20px; height: 20px; border-radius: 99px; background: #fff; display: block;
  box-shadow: 0 1px 3px rgba(15,23,42,.25); }

/* Eventos */
.frd-ev { padding: 10px 18px; border-bottom: 1px solid var(--line); display: flex; align-items: center;
  gap: 11px; cursor: pointer; background: none; border-left: 0; border-right: 0; border-top: 0;
  width: 100%; font-family: inherit; text-align: left; }
.frd-ev:last-of-type { border-bottom: 0; }
.frd-ev.off { background: var(--panel-2); }
.frd-ev-name { flex: 1; font-size: 12.5px; font-weight: 650; color: var(--text); min-width: 0; }
.frd-ev.off .frd-ev-name { font-weight: 550; color: var(--muted); }
.frd-box { width: 17px; height: 17px; border-radius: 5px; flex-shrink: 0; display: grid; place-items: center;
  background: var(--primary); color: #fff; font-size: 11px; font-weight: 800; }
.frd-box.off { background: var(--panel); border: 1.5px solid var(--line-strong); }
.frd-ev-ic { font-size: 13px; }
.frd-ev.off .frd-ev-ic { opacity: .5; }

/* Umbrales */
.frd-th { padding: 14px 18px; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 12px; }
.frd-th:last-child { border-bottom: 0; }
.frd-th-t { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.frd-th-t b { font-size: 12.5px; font-weight: 700; color: var(--text); }
.frd-inp { border: 1.5px solid var(--line-strong); border-radius: 10px; background: var(--panel-2);
  padding: 7px 10px; font-size: 13px; font-weight: 750; font-family: inherit; color: var(--text);
  font-variant-numeric: tabular-nums; width: 74px; text-align: right; }
.frd-inp:focus { outline: none; border-color: var(--primary); background: var(--primary-bg); }
.frd-inp.time { width: 78px; text-align: center; }
.frd-unit { font-size: 12px; font-weight: 700; color: var(--muted); }
.frd-th-ctl { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }

/* Destinatarios */
.frd-ct { padding: 12px 18px; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 11px; }
.frd-ct-n { width: 24px; height: 24px; border-radius: 8px; display: grid; place-items: center;
  font-size: 10.5px; font-weight: 800; flex-shrink: 0; background: var(--panel-2); color: var(--muted); }
.frd-ct-n.on { background: var(--primary-bg); color: var(--primary); }
.frd-ct-f { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.frd-ct-in { border: 1.5px solid var(--line-strong); border-radius: 10px; padding: 7px 11px;
  background: var(--panel-2); font-size: 12.5px; font-weight: 600; font-family: inherit;
  color: var(--text); width: 100%; box-sizing: border-box; }
.frd-ct-in:focus { outline: none; border-color: var(--primary); background: var(--primary-bg); }
.frd-ct-lab { font-size: 10.5px; font-weight: 800; letter-spacing: .4px; color: var(--muted); }

.frd-note { padding: 11px 18px; background: var(--panel-2); border-bottom: 1px solid var(--line);
  display: flex; align-items: flex-start; gap: 9px; }
.frd-note span { font-size: 11px; color: var(--text-2); line-height: 1.5; }

.frd-save { border: 0; border-radius: 11px; background: var(--primary); color: #fff; font-family: inherit;
  font-size: 13px; font-weight: 800; padding: 10px 22px; cursor: pointer; }
.frd-save:disabled { opacity: .55; cursor: default; }
.frd-foot { padding: 13px 18px; display: flex; align-items: center; gap: 12px; }

.frd-tip { border: 1px dashed var(--primary-line, rgba(6,122,111,.35)); border-radius: var(--radius);
  padding: 13px 16px; display: flex; align-items: flex-start; gap: 11px; background: var(--primary-bg); }
.frd-tip span { font-size: 11.5px; color: var(--text-2); line-height: 1.55; }

.frd-empty { padding: 34px 18px; text-align: center; display: flex; flex-direction: column; gap: 6px; }
.frd-empty b { font-size: 13px; font-weight: 750; color: var(--text); }
.frd-empty span { font-size: 12px; color: var(--muted); }

@media (max-width: 1080px) { .frd { flex-direction: column; } .frd-col-a, .frd-col-b { width: 100%; flex: none; } }
`;

/** «26 ago · 18:42» — el formato corto que usa la bandeja. */
function fecha(ts) {
  if (!ts) return '';
  const d = new Date(String(ts).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(ts);
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getDate()} ${meses[d.getMonth()]} · ${hh}:${mm}`;
}

export function MicroAlertasView({ toast = () => {} }) {
  const { dialog, dialogEl } = useDialog();

  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [cfg, setCfg] = useState(null);
  const [bandeja, setBandeja] = useState({ items: [], summary: {}, by_event: [], available: true });
  const [filtro, setFiltro] = useState('');

  // Borrador editable de la configuración (no se guarda hasta pulsar Guardar).
  const [enabled, setEnabled] = useState(false);
  const [eventos, setEventos] = useState({});
  const [umbrales, setUmbrales] = useState({});
  const [contactos, setContactos] = useState([{ ...EMPTY_CONTACT }]);

  const aplicarCfg = useCallback((c) => {
    setCfg(c);
    setEnabled(!!c.enabled);
    const map = {};
    (c.events || []).forEach((e) => { map[e.key] = !!e.enabled; });
    setEventos(map);
    setUmbrales({ ...(c.thresholds || {}) });
    const cs = Array.isArray(c.contacts) ? c.contacts.map((x) => ({ ...EMPTY_CONTACT, ...x })) : [];
    setContactos(cs.length ? cs : [{ ...EMPTY_CONTACT }]);
  }, []);

  const cargar = useCallback(async () => {
    const [c, a] = await Promise.all([
      apiFetch('/fraud/config'),
      apiFetch('/fraud/alerts').catch(() => ({ items: [], summary: {}, by_event: [], available: false })),
    ]);
    return { c, a };
  }, []);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const { c, a } = await cargar();
        if (!vivo) return;
        aplicarCfg(c);
        setBandeja(a);
      } catch (err) {
        if (vivo) toast(err.message || 'No se pudieron cargar las alertas.', 'warning');
      } finally {
        if (vivo) setCargando(false);
      }
    })();
    return () => { vivo = false; };
  }, [cargar, aplicarCfg, toast]);

  const refrescarBandeja = useCallback(async (ev) => {
    try {
      const qs = ev ? `?event=${encodeURIComponent(ev)}` : '';
      const a = await apiFetch(`/fraud/alerts${qs}`);
      setBandeja(a);
    } catch (err) {
      toast(err.message || 'No se pudo actualizar la bandeja.', 'warning');
    }
  }, [toast]);

  const guardar = useCallback(async () => {
    setGuardando(true);
    try {
      const limpios = contactos
        .map((c) => ({ name: (c.name || '').trim(), email: (c.email || '').trim(), phone: (c.phone || '').trim() }))
        .filter((c) => c.email !== '');
      const res = await apiFetch('/fraud/config', {
        method: 'PUT',
        body: JSON.stringify({ enabled, events: eventos, thresholds: umbrales, contacts: limpios }),
      });
      aplicarCfg(res);
      toast('Configuración guardada.', 'success');
    } catch (err) {
      toast(err.message || 'No se pudo guardar.', 'warning');
    } finally {
      setGuardando(false);
    }
  }, [enabled, eventos, umbrales, contactos, aplicarCfg, toast]);

  const marcarRevisadas = useCallback(async (ids) => {
    try {
      await apiFetch('/fraud/alerts/review', { method: 'POST', body: JSON.stringify({ ids }) });
      await refrescarBandeja(filtro);
    } catch (err) {
      toast(err.message || 'No se pudo marcar como revisada.', 'warning');
    }
  }, [refrescarBandeja, filtro, toast]);

  const marcarTodo = useCallback(async () => {
    const sinVer = Number(bandeja.summary?.unreviewed || 0);
    if (!sinVer) return;
    // Nada de confirm() nativo: el diálogo del sistema mantiene la identidad
    // visual y el manejo de foco/Escape.
    const ok = await dialog.confirm({
      title: '¿Marcar todo como revisado?',
      text: filtro
        ? 'Se marcarán las alertas del tipo que estás viendo. Seguirán en la bandeja, pero dejarán de contar como nuevas.'
        : `Se marcarán las ${sinVer} alertas sin revisar. Seguirán en la bandeja, pero dejarán de contar como nuevas.`,
    });
    if (!ok) return;
    try {
      await apiFetch('/fraud/alerts/review', {
        method: 'POST',
        body: JSON.stringify({ all: true, event: filtro || undefined }),
      });
      await refrescarBandeja(filtro);
      toast('Alertas marcadas como revisadas.', 'success');
    } catch (err) {
      toast(err.message || 'No se pudo actualizar.', 'warning');
    }
  }, [bandeja.summary, filtro, dialog, refrescarBandeja, toast]);

  const cambiarFiltro = useCallback((ev) => {
    setFiltro(ev);
    refrescarBandeja(ev);
  }, [refrescarBandeja]);

  const setUmbral = useCallback((k, v) => setUmbrales((u) => ({ ...u, [k]: v })), []);
  const setContacto = useCallback((i, k, v) => {
    setContactos((cs) => cs.map((c, j) => (j === i ? { ...c, [k]: v } : c)));
  }, []);

  const sinRevisar = Number(bandeja.summary?.unreviewed || 0);
  const items = bandeja.items || [];
  const activos = useMemo(() => Object.values(eventos).filter(Boolean).length, [eventos]);

  if (cargando) {
    return <div style={{ padding: 28, color: 'var(--muted)', fontSize: 13 }}>Cargando alertas…</div>;
  }

  return (
    <>
      {dialogEl}
      <style>{CSS}</style>

      {/* De dónde salen las alertas: no es un sistema nuevo, es el registro de siempre */}
      <div className="frd-hero">
        <span className="frd-hero-ic">🛡️</span>
        <div style={{ flex: 1 }}>
          <b>El sistema ya anotaba todo esto. Lo nuevo es que ahora te avisa.</b>
          <span>
            Cada anulación, apertura de caja y retiro ya quedaba registrado en la auditoría.
            Estas alertas <b>leen ese registro</b> — no cambian cómo funciona la caja ni el POS.
            Si las apagas, todo se sigue anotando igual; solo dejas de recibir el correo.
          </span>
        </div>
      </div>

      <div className="frd">
        {/* ══════════ Bandeja ══════════ */}
        <div className="frd-col-a">
          <div className="frd-tiles">
            <div className={`frd-tile${sinRevisar ? ' alert' : ''}`}>
              <span className="frd-lab">SIN REVISAR</span>
              <span className="frd-tile-n">{sinRevisar}</span>
            </div>
            <div className="frd-tile">
              <span className="frd-lab">ESTA SEMANA</span>
              <span className="frd-tile-n">{Number(bandeja.summary?.week || 0)}</span>
            </div>
            <div className="frd-tile" style={{ flex: 1.5 }}>
              <span className="frd-lab">CORREOS ENVIADOS HOY</span>
              <span className="frd-tile-n">
                {Number(bandeja.summary?.sent_today || 0)}{' '}
                <span className="frd-tile-sub">de {Number(bandeja.summary?.daily_cap || 12)} máx.</span>
              </span>
            </div>
          </div>

          {/* Filtros por tipo */}
          <div className="frd-card frd-filters">
            <span className="frd-lab" style={{ marginRight: 3 }}>FILTRAR</span>
            <button type="button" className={`frd-chip${filtro === '' ? ' on' : ''}`} onClick={() => cambiarFiltro('')}>
              Todas · {Number(bandeja.summary?.total || 0)}
            </button>
            {(bandeja.by_event || []).map((g) => (
              <button
                key={g.event}
                type="button"
                className={`frd-chip${filtro === g.event ? ' on' : ''}`}
                onClick={() => cambiarFiltro(g.event)}
              >
                {g.icon} {g.label} · {g.count}
              </button>
            ))}
            <span style={{ flex: 1 }} />
            <button type="button" className="frd-link" onClick={marcarTodo} disabled={!sinRevisar}>
              Marcar todo revisado
            </button>
          </div>

          {/* Lista */}
          <div className="frd-card" style={{ overflow: 'hidden' }}>
            {items.length === 0 ? (
              <div className="frd-empty">
                <b>Nada que reportar</b>
                <span>
                  {cfg?.active
                    ? 'No se detectó ningún movimiento fuera de lo normal. Es la mejor noticia posible.'
                    : 'Las alertas están apagadas. Enciéndelas en la columna de la derecha para empezar a vigilar.'}
                </span>
              </div>
            ) : (
              items.map((a) => (
                <div
                  key={a.id}
                  className={`frd-row ${a.reviewed ? 'visto' : `nuevo ${a.severity || 'media'}`}`}
                >
                  <span className="frd-ic">{a.icon}</span>
                  <div className="frd-body">
                    <span className="frd-msg">{a.message}</span>
                    {a.reviewed ? (
                      <span className="frd-meta">{fecha(a.occurred_at)}{a.detail ? ` · ${a.detail}` : ''}</span>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span className={`frd-tag ${a.severity || 'media'}`}>
                          {String(a.event_label || '').toUpperCase()}
                        </span>
                        <span className="frd-meta">{a.detail || fecha(a.occurred_at)}</span>
                      </div>
                    )}
                  </div>
                  {a.reviewed ? (
                    <span className="frd-pill mute">Revisado</span>
                  ) : (
                    <div className="frd-side">
                      {a.notified
                        ? <span className="frd-pill ok">✓ Avisado</span>
                        : <span className="frd-pill mute" title={a.notify_error || ''}>
                            {a.notify_error ? 'Agrupada' : 'En cola'}
                          </span>}
                      <button type="button" className="frd-btn-sm" onClick={() => marcarRevisadas([a.id])}>
                        Revisar
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          {/* Por qué a veces el aviso llega agrupado */}
          <div className="frd-tip">
            <span style={{ fontSize: 14, lineHeight: 1.2 }}>📬</span>
            <span>
              <b>Nunca un correo por alerta.</b> El sistema junta todo lo que pasa en una ventana de{' '}
              {cfg?.noise?.digest_minutes || 5} minutos y manda <b>un solo correo</b> con el resumen.
              Además tiene tope diario: pase lo que pase, no recibirás más de{' '}
              <b>{cfg?.noise?.daily_cap || 12} correos al día</b>. Las alertas que quedan fuera del tope{' '}
              <b>igual se registran acá</b> — nunca se pierden, solo no te suena el teléfono.
            </span>
          </div>
        </div>

        {/* ══════════ Configuración ══════════ */}
        <div className="frd-col-b">
          {/* Interruptor general */}
          <div className="frd-card frd-switch-row">
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 13, fontWeight: 750, color: 'var(--text)' }}>Alertas antifraude activadas</span>
              <span className="frd-hint">Si las apagas, todo se sigue registrando pero no se envía ningún correo.</span>
            </div>
            <button
              type="button"
              className={`frd-switch${enabled ? ' on' : ''}`}
              aria-pressed={enabled}
              aria-label="Activar alertas antifraude"
              onClick={() => setEnabled((v) => !v)}
            >
              <i />
            </button>
          </div>

          {/* Qué eventos avisan */}
          <div className="frd-card" style={{ overflow: 'hidden' }}>
            <div className="frd-hd">
              <span className="frd-lab">QUÉ ME AVISA</span>
              <span className="frd-hint">Apaga lo que en tu botica es rutina; deja lo que te sorprendería.</span>
            </div>
            {(cfg?.events || []).map((e) => {
              const on = !!eventos[e.key];
              return (
                <button
                  key={e.key}
                  type="button"
                  className={`frd-ev${on ? '' : ' off'}`}
                  aria-pressed={on}
                  title={e.hint}
                  onClick={() => setEventos((m) => ({ ...m, [e.key]: !m[e.key] }))}
                >
                  <span className={`frd-box${on ? '' : ' off'}`}>{on ? '✓' : ''}</span>
                  <span className="frd-ev-ic">{e.icon}</span>
                  <span className="frd-ev-name">{e.label}</span>
                  <span className={`frd-tag ${e.severity}`}>{e.severity.toUpperCase()}</span>
                </button>
              );
            })}
          </div>

          {/* Umbrales */}
          <div className="frd-card" style={{ overflow: 'hidden' }}>
            <div className="frd-hd">
              <span className="frd-lab">A PARTIR DE CUÁNDO ME AVISA</span>
            </div>

            <div className="frd-th">
              <div className="frd-th-t">
                <b>Descuento mayor a</b>
                <span className="frd-hint">Sobre el precio de lista del producto.</span>
              </div>
              <div className="frd-th-ctl">
                <input
                  className="frd-inp" type="number" min="1" max="99" inputMode="numeric"
                  value={umbrales.discount_percent ?? 20}
                  onChange={(e) => setUmbral('discount_percent', e.target.value)}
                />
                <span className="frd-unit">%</span>
              </div>
            </div>

            <div className="frd-th">
              <div className="frd-th-t">
                <b>Solo si la venta pasa de</b>
                <span className="frd-hint">Un descuento en una venta de S/ 5 no vale un correo.</span>
              </div>
              <div className="frd-th-ctl">
                <span className="frd-unit">S/</span>
                <input
                  className="frd-inp" type="number" min="0" inputMode="decimal"
                  value={umbrales.min_sale_amount ?? 30}
                  onChange={(e) => setUmbral('min_sale_amount', e.target.value)}
                />
              </div>
            </div>

            <div className="frd-th">
              <div className="frd-th-t">
                <b>Retiro de efectivo mayor a</b>
                <span className="frd-hint">Los retiros grandes ya piden tu aprobación en caja.</span>
              </div>
              <div className="frd-th-ctl">
                <span className="frd-unit">S/</span>
                <input
                  className="frd-inp" type="number" min="0" inputMode="decimal"
                  value={umbrales.withdrawal_amount ?? 200}
                  onChange={(e) => setUmbral('withdrawal_amount', e.target.value)}
                />
              </div>
            </div>

            <div className="frd-th">
              <div className="frd-th-t">
                <b>Horario del local</b>
                <span className="frd-hint">Fuera de esta franja, cualquier movimiento avisa.</span>
              </div>
              <div className="frd-th-ctl">
                <input
                  className="frd-inp time" type="time"
                  value={umbrales.hours_from ?? '08:00'}
                  onChange={(e) => setUmbral('hours_from', e.target.value)}
                />
                <span className="frd-unit">a</span>
                <input
                  className="frd-inp time" type="time"
                  value={umbrales.hours_to ?? '22:00'}
                  onChange={(e) => setUmbral('hours_to', e.target.value)}
                />
              </div>
            </div>
          </div>

          {/* Destinatarios */}
          <div className="frd-card" style={{ overflow: 'hidden' }}>
            <div className="frd-hd">
              <span className="frd-lab">A QUIÉN AVISO</span>
              <span className="frd-hint">Hasta {cfg?.max_contacts || MAX_CONTACTS} · el correo llega a todos a la vez.</span>
            </div>

            {Array.from({ length: cfg?.max_contacts || MAX_CONTACTS }).map((_, i) => {
              const c = contactos[i] || EMPTY_CONTACT;
              const usado = (c.email || '').trim() !== '';
              return (
                <div className="frd-ct" key={i}>
                  <span className={`frd-ct-n${usado ? ' on' : ''}`}>{i + 1}</span>
                  <div className="frd-ct-f">
                    <span className="frd-ct-lab">NOMBRE</span>
                    <input
                      className="frd-ct-in" type="text" placeholder="Sin usar" maxLength={120}
                      value={c.name || ''}
                      onChange={(e) => setContacto(i, 'name', e.target.value)}
                    />
                  </div>
                  <div className="frd-ct-f" style={{ flex: 1.4 }}>
                    <span className="frd-ct-lab">CORREO · envío real</span>
                    <input
                      className="frd-ct-in" type="email" placeholder="—" maxLength={160}
                      value={c.email || ''}
                      onChange={(e) => setContacto(i, 'email', e.target.value)}
                    />
                  </div>
                  <div className="frd-ct-f">
                    <span className="frd-ct-lab">CELULAR</span>
                    <input
                      className="frd-ct-in" type="tel" placeholder="—" maxLength={30}
                      value={c.phone || ''}
                      onChange={(e) => setContacto(i, 'phone', e.target.value)}
                    />
                  </div>
                </div>
              );
            })}

            {/* Honestidad sobre los canales: correo real, WhatsApp preparado */}
            <div className="frd-note">
              <span style={{ fontSize: 12, lineHeight: 1.2 }}>ℹ️</span>
              <span>
                El <b>correo se envía solo</b>, desde el servidor. El <b>celular</b> sirve para armar el
                enlace de WhatsApp de cada alerta: hoy hay que tocarlo para enviarlo, porque todavía no
                hay proveedor de WhatsApp contratado. Cuando se contrate, el envío se vuelve automático
                sin cambiar esta pantalla.
              </span>
            </div>

            <div className="frd-foot">
              <span className="frd-hint" style={{ flex: 1 }}>
                {enabled && activos === 0
                  ? 'Marca al menos un evento para poder activar.'
                  : 'Solo el administrador ve esta pantalla.'}
              </span>
              <button type="button" className="frd-save" onClick={guardar} disabled={guardando}>
                {guardando ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>

          {/* Una alerta no es una acusación */}
          <div className="frd-tip" style={{ borderColor: 'var(--warn-line, rgba(180,83,9,.35))', background: 'var(--warn-bg, rgba(180,83,9,.05))' }}>
            <span style={{ fontSize: 13, lineHeight: 1.2 }}>⚠️</span>
            <span>
              Una alerta <b>no es una acusación</b>. Un descuento alto puede ser un cliente frecuente y
              una anulación puede ser un error real. Esto te da la <b>pregunta</b>, no la respuesta.
            </span>
          </div>
        </div>
      </div>
    </>
  );
}
