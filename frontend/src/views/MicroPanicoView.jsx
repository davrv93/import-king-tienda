import React, { useCallback, useEffect, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import { PANIC_HOLD_ATTR } from '../core/panicArm.js';

const { apiFetch, useDialog } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Alerta silenciosa — configuración y evidencia (fiel a Panico.dc.html).
 *
 * OJO con lo que esta vista ES y lo que NO es: acá SOLO se configura y se
 * revisa el registro. El disparo no tiene interfaz en ninguna parte —vive en
 * core/panicArm.js, no pinta nada y no pasa por esta pantalla—. Si alguna vez
 * alguien quiere «mejorar» esto agregando un botón de pánico visible en el
 * POS, es exactamente lo que no se debe hacer: un botón visible delata al
 * cajero delante del asaltante.
 *
 * Canales, sin adornos: el CORREO se envía solo desde el servidor; el
 * WhatsApp queda como enlace wa.me para mandar en un tap, porque el sistema no
 * tiene proveedor de WhatsApp contratado. La UI lo dice tal cual.
 * ══════════════════════════════════════════════════════════════════════════ */

const MAX_CONTACTS = 3;
const EMPTY_CONTACT = { name: '', email: '', phone: '' };

const CSS = `
.pnc { display: flex; gap: 18px; align-items: flex-start; }
.pnc-col-a { flex: 1.25; min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.pnc-col-b { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }

.pnc-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); display: flex; flex-direction: column; }
.pnc-pad { padding: 18px; gap: 14px; display: flex; flex-direction: column; }
.pnc-lab { font-size: 11px; font-weight: 800; letter-spacing: .5px; color: var(--muted); }

/* Aviso rector: la función no tiene UI durante el asalto */
.pnc-hero { background: var(--panel); border: 1px solid var(--line); border-left: 3px solid var(--primary);
  border-radius: 12px; padding: 14px 18px; display: flex; align-items: flex-start; gap: 14px;
  box-shadow: var(--shadow-sm); }
.pnc-hero-ic { width: 32px; height: 32px; border-radius: 10px; background: var(--primary-bg);
  display: grid; place-items: center; flex-shrink: 0; font-size: 15px; }
.pnc-hero b { font-size: 13px; font-weight: 800; color: var(--text); }
.pnc-hero span { font-size: 12px; color: var(--text-2); line-height: 1.5; }

/* Interruptor */
.pnc-switch-row { padding: 16px 18px; display: flex; align-items: center; gap: 14px; }
.pnc-switch { width: 46px; height: 26px; border-radius: 99px; border: 0; padding: 3px; cursor: pointer;
  background: var(--line-strong); display: flex; align-items: center; justify-content: flex-start; }
.pnc-switch.on { background: var(--primary); justify-content: flex-end; }
.pnc-switch i { width: 20px; height: 20px; border-radius: 99px; background: #fff; display: block;
  box-shadow: 0 1px 3px rgba(15,23,42,.25); }

/* Disparadores */
.pnc-trg { display: flex; gap: 12px; }
.pnc-trg-box { flex: 1; border: 1px solid var(--line); border-radius: 12px; padding: 14px;
  background: var(--panel-2); display: flex; flex-direction: column; gap: 9px; }
.pnc-keys { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.pnc-key { border: 1px solid var(--line-strong); border-bottom-width: 2px; border-radius: 6px;
  background: var(--panel); padding: 5px 10px; font-size: 12px; font-weight: 750; color: var(--text); }
.pnc-plus { font-size: 12px; color: var(--muted); }
.pnc-hint { font-size: 11.5px; color: var(--muted); line-height: 1.5; }
.pnc-mini { align-self: flex-start; border: 1px solid var(--line); border-radius: 9px; background: var(--panel);
  padding: 7px 12px; font-family: inherit; font-size: 12px; font-weight: 650; color: var(--text-2); cursor: pointer; }
.pnc-mini:hover { border-color: var(--primary); color: var(--primary); }
.pnc-hold-ic { width: 34px; height: 34px; border-radius: 10px; border: 1.5px dashed var(--primary);
  display: grid; place-items: center; font-size: 15px; flex-shrink: 0; }
.pnc-secret { border-top: 1px dashed var(--line); padding-top: 12px; display: flex; align-items: center; gap: 10px; }

/* Contactos */
.pnc-head { padding: 13px 18px; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 10px; }
.pnc-c { padding: 14px 18px; border-bottom: 1px solid var(--line-soft, var(--line)); display: flex; align-items: flex-start; gap: 12px; }
.pnc-c-n { width: 26px; height: 26px; border-radius: 8px; background: var(--panel-3); display: grid; place-items: center;
  font-size: 11px; font-weight: 800; color: var(--muted); flex-shrink: 0; margin-top: 20px; }
.pnc-c-n.on { background: var(--primary-bg); color: var(--primary); }
.pnc-f { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.pnc-f.name { flex: 1.1; } .pnc-f.mail { flex: 1.4; } .pnc-f.tel { flex: 1; }
.pnc-f input { border: 1.5px solid var(--line-strong); border-radius: 10px; padding: 8px 12px;
  background: var(--panel-2); font: inherit; font-size: 12.5px; font-weight: 650; color: var(--text);
  outline: none; min-width: 0; width: 100%; box-sizing: border-box; }
.pnc-f input:focus { border-color: var(--primary); box-shadow: var(--focus); }
.pnc-f input::placeholder { color: var(--muted-2); font-weight: 500; }
.pnc-f.mail input.ok { border-color: var(--primary); background: var(--primary-bg); }

.pnc-note { padding: 12px 18px; background: var(--panel-2); border-bottom: 1px solid var(--line);
  display: flex; align-items: flex-start; gap: 10px; }
.pnc-note span { font-size: 11.5px; color: var(--text-2); line-height: 1.5; }
.pnc-foot { padding: 14px 18px; display: flex; align-items: center; gap: 12px; }
.pnc-save { border: 0; border-radius: 11px; background: linear-gradient(135deg, var(--primary-2), var(--primary));
  color: #fff; font-family: inherit; font-size: 13px; font-weight: 800; padding: 11px 22px; cursor: pointer;
  box-shadow: 0 10px 26px -8px rgba(6,122,111,.55); }
.pnc-save:disabled { opacity: .55; cursor: not-allowed; box-shadow: none; }

/* Registro */
.pnc-kpi { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 14px 16px; display: flex; flex-direction: column; gap: 2px; box-shadow: var(--shadow-sm); }
.pnc-kpi b { font-size: 18px; font-weight: 800; font-variant-numeric: tabular-nums; }
.pnc-kpi small { font-size: 11px; color: var(--muted); }
.pnc-log { padding: 13px 16px; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; gap: 7px; }
.pnc-log.real { border-left: 3px solid var(--danger, #b3122e); }
.pnc-log-top { display: flex; align-items: center; gap: 9px; }
.pnc-log-when { font-size: 12.5px; font-weight: 750; font-variant-numeric: tabular-nums; }
.pnc-log-meta { font-size: 11.5px; color: var(--text-2); line-height: 1.5; }
.pnc-tags { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.pnc-tag { font-size: 10.5px; font-weight: 700; border-radius: 99px; padding: 3px 9px;
  border: 1px solid var(--line); background: var(--panel-3); color: var(--muted); }
.pnc-tag.real { color: #b3122e; background: rgba(179,18,46,.08); border-color: rgba(179,18,46,.22);
  font-weight: 800; letter-spacing: .4px; }
.pnc-tag.ok { color: var(--success, #047857); background: rgba(4,120,87,.09); border-color: rgba(4,120,87,.22); }
.pnc-tag.warn { color: #b45309; background: rgba(180,83,9,.08); border-color: rgba(180,83,9,.22); }
.pnc-wa { font-size: 10.5px; font-weight: 700; border-radius: 99px; padding: 3px 9px; text-decoration: none;
  border: 1px solid rgba(4,120,87,.22); background: rgba(4,120,87,.06); color: var(--success, #047857); }
.pnc-wa:hover { background: rgba(4,120,87,.14); }

.pnc-test { padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; }
.pnc-test button { border: 1px solid var(--line); border-radius: 11px; background: var(--panel);
  color: var(--text-2); font-family: inherit; font-size: 12.5px; font-weight: 700; padding: 10px 0; cursor: pointer; }
.pnc-test button:hover:not(:disabled) { border-color: var(--primary); color: var(--primary); }
.pnc-test button:disabled { opacity: .55; cursor: not-allowed; }

.pnc-warn { background: rgba(180,83,9,.05); border: 1px dashed rgba(180,83,9,.35); border-radius: var(--radius);
  padding: 13px 16px; display: flex; align-items: flex-start; gap: 10px; }
.pnc-warn span { font-size: 11.5px; color: #92400e; line-height: 1.5; }

.pnc-empty { padding: 26px 16px; text-align: center; font-size: 12px; color: var(--muted); line-height: 1.6; }

@media (max-width: 1080px) {
  .pnc { flex-direction: column; }
  .pnc-col-a, .pnc-col-b { width: 100%; flex: none; }
  .pnc-trg { flex-direction: column; }
  .pnc-c { flex-wrap: wrap; }
  .pnc-c-n { margin-top: 0; }
}
`;

/** «Ctrl+Shift+F12» → ['Ctrl','Shift','F12'] para pintar las teclas. */
function keyParts(shortcut) {
  return String(shortcut || '').split('+').map(s => s.trim()).filter(Boolean);
}

function fmtWhen(ts) {
  if (!ts) return '';
  const d = new Date(String(ts).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString('es-PE', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export function MicroPanicoView({ toast = () => {} }) {
  const { dialog, dialogEl } = useDialog();

  const [cfg, setCfg] = useState(null);
  const [contacts, setContacts] = useState([{ ...EMPTY_CONTACT }]);
  const [enabled, setEnabled] = useState(false);
  const [hold, setHold] = useState(true);
  const [shortcut, setShortcut] = useState('');
  const [alerts, setAlerts] = useState({ items: [], summary: { total: 0, real: 0, test: 0 } });
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [loading, setLoading] = useState(true);

  const applyConfig = useCallback((data) => {
    setCfg(data);
    setEnabled(!!data.enabled);
    setHold(!!data.hold);
    setShortcut(data.shortcut || data.default_shortcut || '');
    const rows = Array.isArray(data.contacts) ? data.contacts : [];
    setContacts(rows.length ? rows.map(c => ({ name: c.name || '', email: c.email || '', phone: c.phone || '' }))
                            : [{ ...EMPTY_CONTACT }]);
  }, []);

  const load = useCallback(async () => {
    const [c, a] = await Promise.all([
      apiFetch('/panic/config'),
      apiFetch('/panic/alerts').catch(() => ({ items: [], summary: { total: 0, real: 0, test: 0 } })),
    ]);
    applyConfig(c);
    setAlerts(a && Array.isArray(a.items) ? a : { items: [], summary: { total: 0, real: 0, test: 0 } });
  }, [applyConfig]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await load();
      } catch (err) {
        if (alive) toast(err.message || 'No se pudo cargar la configuración.', 'warning');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [load, toast]);

  const setContact = (i, field, value) => {
    setContacts(prev => prev.map((c, k) => (k === i ? { ...c, [field]: value } : c)));
  };

  const addContact = () => {
    setContacts(prev => (prev.length >= MAX_CONTACTS ? prev : [...prev, { ...EMPTY_CONTACT }]));
  };

  const guardar = async () => {
    // Solo viajan los contactos con algo escrito; el backend descarta los que
    // no traen correo válido (sin correo no hay canal real que avisar).
    const payload = contacts
      .filter(c => (c.name || '').trim() || (c.email || '').trim() || (c.phone || '').trim())
      .map(c => ({ name: c.name.trim(), email: c.email.trim(), phone: c.phone.trim() }));

    setSaving(true);
    try {
      const res = await apiFetch('/panic/config', {
        method: 'PUT',
        body: JSON.stringify({ enabled, hold, shortcut, contacts: payload }),
      });
      applyConfig(res);
      toast('Configuración guardada.', 'success');
    } catch (err) {
      toast(err.message || 'No se pudo guardar.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const cambiarAtajo = async () => {
    const val = await dialog.prompt({
      title: 'Atajo de la alerta silenciosa',
      label: 'Combinación de teclas',
      text: 'Debe combinar al menos un modificador (Ctrl, Alt, Shift) con otra tecla. Una sola tecla se pulsaría sin querer en plena venta y mandaría una alerta falsa.',
      placeholder: cfg?.default_shortcut || 'Ctrl+Shift+F12',
      defaultValue: shortcut,
    });
    if (val === null) return;
    const limpio = String(val).trim();
    setShortcut(limpio || (cfg?.default_shortcut || ''));
  };

  const probar = async () => {
    const ok = await dialog.confirm({
      title: '¿Enviar una alerta de prueba?',
      text: 'Se enviará un correo marcado PRUEBA a tus contactos de emergencia. Avísales antes para que no se asusten.',
    });
    if (!ok) return;

    setTesting(true);
    try {
      await apiFetch('/panic/alert', {
        method: 'POST',
        body: JSON.stringify({ trigger: 'manual', test: true }),
      });
      // El endpoint responde siempre {ok:true} sin decir si el correo salió —
      // es lo que lo hace silencioso en un asalto real. Para saber el
      // resultado se relee el registro, que sí lo guarda.
      const a = await apiFetch('/panic/alerts');
      setAlerts(a && Array.isArray(a.items) ? a : alerts);
      const ultima = a?.items?.[0];
      if (ultima && ultima.notified_email) {
        toast(`Prueba enviada a ${ultima.notified_count} contacto(s). Revisa la bandeja.`, 'success');
      } else if (ultima && ultima.notify_error) {
        await dialog.alert({
          icon: '⚠️',
          title: 'El correo no salió',
          text: `La prueba quedó registrada, pero el envío falló: ${ultima.notify_error}`,
        });
      } else {
        toast('Prueba registrada.', 'success');
      }
    } catch (err) {
      toast(err.message || 'No se pudo enviar la prueba.', 'warning');
    } finally {
      setTesting(false);
    }
  };

  const partes = keyParts(shortcut || cfg?.default_shortcut);
  const activo = !!cfg?.active;
  const s = alerts.summary || { total: 0, real: 0, test: 0 };

  return (
    <div>
      <style>{CSS}</style>
      {dialogEl}

      <div className="pnc-hero" style={{ marginBottom: 16 }}>
        <span className="pnc-hero-ic">🛡️</span>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <b>Esta pantalla solo configura. Al disparar la alerta, el sistema no muestra absolutamente nada.</b>
          <span>
            Sin avisos, sin toasts, sin cambios de color, sin sonido. El cajero sigue cobrando con normalidad
            y el asaltante no puede notar la diferencia. El correo sale <b>desde el servidor</b>, no desde el
            navegador de la caja.
          </span>
        </div>
      </div>

      <div className="pnc">
        {/* ── Activación y contactos ── */}
        <div className="pnc-col-a">

          <div className="pnc-card">
            <div className="pnc-switch-row">
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 13, fontWeight: 750 }}>Alerta silenciosa activada</span>
                <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  {activo
                    ? 'El atajo está armado en todas las cajas de esta botica.'
                    : 'Si la apagas, el atajo deja de enviar avisos y no queda registro.'}
                </span>
              </div>
              <button
                type="button"
                className={`pnc-switch${enabled ? ' on' : ''}`}
                role="switch"
                aria-checked={enabled}
                aria-label="Activar alerta silenciosa"
                onClick={() => setEnabled(v => !v)}
              ><i /></button>
            </div>
          </div>

          <div className="pnc-card">
            <div className="pnc-pad">
              <span className="pnc-lab">CÓMO SE DISPARA</span>

              <div className="pnc-trg">
                <div className="pnc-trg-box">
                  <span className="pnc-lab">1 · ATAJO DE TECLADO</span>
                  <div className="pnc-keys">
                    {partes.map((p, i) => (
                      <React.Fragment key={`${p}-${i}`}>
                        {i > 0 && <span className="pnc-plus">+</span>}
                        <span className="pnc-key">{p}</span>
                      </React.Fragment>
                    ))}
                  </div>
                  <span className="pnc-hint">
                    Combinación improbable de pulsar sin querer. Cámbiala si tu teclado no tiene esa tecla.
                  </span>
                  <button type="button" className="pnc-mini" onClick={cambiarAtajo}>Cambiar atajo</button>
                </div>

                <div className="pnc-trg-box">
                  <span className="pnc-lab">2 · SIN TECLADO (TABLET)</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className="pnc-hold-ic">👆</span>
                    <span style={{ fontSize: 12.5, fontWeight: 700, lineHeight: 1.35 }}>
                      Mantén pulsado <b>{cfg?.hold_seconds || 3} segundos</b><br />el logo de la botica
                    </span>
                  </div>
                  <span className="pnc-hint">
                    Un toque normal no hace nada; hay que sostenerlo.
                  </span>
                  <button
                    type="button"
                    className="pnc-mini"
                    onClick={() => setHold(v => !v)}
                  >{hold ? 'Desactivar pulsación' : 'Activar pulsación'}</button>
                </div>
              </div>

              <div className="pnc-secret">
                <span style={{ fontSize: 13 }}>🤫</span>
                <span className="pnc-hint">
                  Enséñale el atajo a tu personal <b style={{ color: 'var(--text)' }}>en privado</b>.
                  No lo pegues en la caja ni lo anotes donde se vea.
                </span>
              </div>
            </div>
          </div>

          <div className="pnc-card">
            <div className="pnc-head">
              <span className="pnc-lab">CONTACTOS DE EMERGENCIA</span>
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                hasta {cfg?.max_contacts || MAX_CONTACTS} · el correo se envía a todos a la vez
              </span>
            </div>

            {contacts.map((c, i) => {
              const mailOk = /\S+@\S+\.\S+/.test((c.email || '').trim());
              return (
                <div className="pnc-c" key={i}>
                  <span className={`pnc-c-n${mailOk ? ' on' : ''}`}>{i + 1}</span>
                  <div className="pnc-f name">
                    <span className="pnc-lab">NOMBRE</span>
                    <input
                      value={c.name}
                      placeholder="Jorge Peña (dueño)"
                      onChange={e => setContact(i, 'name', e.target.value)}
                    />
                  </div>
                  <div className="pnc-f mail">
                    <span className="pnc-lab">CORREO · envío real</span>
                    <input
                      type="email"
                      className={mailOk ? 'ok' : ''}
                      value={c.email}
                      placeholder="jorge@boticasanjose.pe"
                      onChange={e => setContact(i, 'email', e.target.value)}
                    />
                  </div>
                  <div className="pnc-f tel">
                    <span className="pnc-lab">CELULAR</span>
                    <input
                      value={c.phone}
                      placeholder="987 654 321"
                      onChange={e => setContact(i, 'phone', e.target.value)}
                    />
                  </div>
                </div>
              );
            })}

            {contacts.length < (cfg?.max_contacts || MAX_CONTACTS) && (
              <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--line)' }}>
                <button type="button" className="pnc-mini" onClick={addContact}>+ Agregar contacto</button>
              </div>
            )}

            <div className="pnc-note">
              <span style={{ fontSize: 13, lineHeight: 1.2 }}>ℹ️</span>
              <span>
                El <b>correo se envía solo</b>, desde el servidor. El <b>celular</b> queda guardado para armar
                el enlace de WhatsApp que verás en el registro: hoy hay que tocarlo para enviarlo, porque el
                sistema todavía no tiene un proveedor de WhatsApp contratado. Cuando se contrate, el envío se
                vuelve automático sin cambiar esta pantalla.
              </span>
            </div>

            <div className="pnc-foot">
              <span style={{ fontSize: 11.5, color: 'var(--muted)', flex: 1 }}>
                Los contactos se guardan por empresa y solo el administrador los ve.
              </span>
              <button type="button" className="pnc-save" disabled={saving || loading} onClick={guardar}>
                {saving ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>
        </div>

        {/* ── Registro de alertas ── */}
        <div className="pnc-col-b">
          <div className="pnc-kpi">
            <span className="pnc-lab">ALERTAS REGISTRADAS</span>
            <b>{s.total}</b>
            <small>
              {s.real} real{s.real === 1 ? '' : 'es'} · {s.test} de prueba · sirve de evidencia si hay denuncia
            </small>
          </div>

          <div className="pnc-card">
            <div className="pnc-head"><span className="pnc-lab">REGISTRO</span></div>

            {alerts.items.length === 0 ? (
              <div className="pnc-empty">
                {loading ? 'Cargando…' : 'Todavía no se disparó ninguna alerta. Ojalá siga así.'}
              </div>
            ) : alerts.items.map(a => (
              <div className={`pnc-log${a.kind === 'real' ? ' real' : ''}`} key={a.id}>
                <div className="pnc-log-top">
                  <span className={`pnc-tag${a.kind === 'real' ? ' real' : ''}`}>
                    {a.kind === 'real' ? 'REAL' : 'PRUEBA'}
                  </span>
                  <span className="pnc-log-when">{fmtWhen(a.created_at)}</span>
                </div>
                <span className="pnc-log-meta">
                  {a.user_name}
                  {a.terminal ? ` · ${a.terminal}` : ''}
                  {a.location ? ` · ${a.location}` : ''}
                  {a.trigger_label ? <><br />{a.trigger_label}</> : null}
                </span>
                <div className="pnc-tags">
                  {a.notified_email
                    ? <span className="pnc-tag ok">✓ Correo enviado a {a.notified_count}</span>
                    : <span className="pnc-tag warn">⚠ Correo no salió · registro guardado</span>}
                  {(a.wa_links || []).map((w, i) => (
                    <a
                      key={i}
                      className="pnc-wa"
                      href={w.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Abre WhatsApp con el mensaje listo. No se envió solo."
                    >WhatsApp · {w.name}</a>
                  ))}
                </div>
                {a.notify_error && (
                  <span className="pnc-hint" style={{ color: '#b45309' }}>{a.notify_error}</span>
                )}
              </div>
            ))}
          </div>

          <div className="pnc-card">
            <div className="pnc-test">
              <span style={{ fontSize: 12.5, fontWeight: 750 }}>Probar el envío</span>
              <span className="pnc-hint">
                Manda un correo marcado <b>PRUEBA</b> a tus contactos para confirmar que llega. Avísales antes.
              </span>
              <button type="button" disabled={testing || !activo} onClick={probar}>
                {testing ? 'Enviando…' : 'Enviar alerta de prueba'}
              </button>
              {!activo && (
                <span className="pnc-hint">
                  Guarda al menos un contacto con correo y activa el interruptor para poder probar.
                </span>
              )}
            </div>
          </div>

          <div className="pnc-warn">
            <span style={{ fontSize: 13, lineHeight: 1.2 }}>⚠️</span>
            <span>
              Esto avisa, <b>no protege</b>. Ante un asalto, entrega el dinero: la vida del personal vale más
              que la caja. La alerta sirve para que el dueño llame a la policía y para dejar constancia.
            </span>
          </div>

          <div className="pnc-warn" style={{ background: 'var(--panel-2)', borderColor: 'var(--line)', borderStyle: 'dashed' }}>
            <span style={{ fontSize: 13, lineHeight: 1.2 }}>🔧</span>
            <span style={{ color: 'var(--muted)' }}>
              Para que la pulsación sostenida funcione en tablet, el elemento elegido del POS debe llevar el
              atributo <code>{PANIC_HOLD_ATTR}</code>. El atajo de teclado funciona sin configurar nada.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
