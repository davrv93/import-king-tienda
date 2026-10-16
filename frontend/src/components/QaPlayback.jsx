import React, { useEffect, useRef, useState } from 'react';
import { Button, Modal } from '../core/shared.jsx';

// ── Reproduce un caso de la matriz sobre la aplicación real ─────────────────
// Qué es: el botón ▶ de un caso abre esto. Carga la SPA en un iframe del MISMO
// origen —así comparte la sesión del usuario que está mirando el panel—, recorre
// los pasos que trazó `e2e/lib/sesion.mjs` y mueve un cursor virtual hasta el
// elemento exacto que el spec pulsó, escribió o verificó.
//
// Qué NO es: no ejecuta el spec ni dispara clics ni teclas. Señala sobre la
// pantalla; nunca pulsa. Por eso puede mostrarse sobre una empresa con datos
// reales: lo único que hace la vista embebida son sus propias lecturas.
//
// Si un paso no se puede ubicar (otro rol, otros datos, layout cambiado) se
// dice, en vez de fingir que señaló algo.

const PASO_MS = 1100;   // ritmo de reproducción automática
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ICONO = { ir: '🧭', espera: '⏳', ver: '🔎', click: '👆', input: '⌨️', campo: '⌨️', api: '🔌' };

function etiquetaPaso(p) {
  switch (p?.tipo) {
    case 'ir': return `Ir a ${p.vista || 'la vista'}`;
    case 'espera': return `Esperar ${p.selector}`;
    case 'ver': return p.texto ? `Comprobar «${p.texto}»` : `Comprobar ${p.selector || ''}`;
    case 'click': return `Pulsar ${p.texto ? `«${p.texto}»` : p.selector}`;
    case 'input': return `Escribir «${p.valor}» en ${p.selector}`;
    case 'campo': return `Campo «${p.texto}» = ${p.valor}`;
    case 'api': return `${p.method || 'GET'} ${p.ruta}`;
    default: return p?.tipo || 'Paso';
  }
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

/** El elemento más pequeño que contiene el texto: el que de verdad lo lleva. */
function porTexto(doc, texto) {
  const objetivo = norm(texto);
  if (!objetivo) return null;
  const todos = Array.from(doc.querySelectorAll('button, a, [role="button"], label, li, td, th, h1, h2, h3, p, span, div'));
  const hit = todos.filter((e) => norm(e.innerText || e.textContent).includes(objetivo));
  if (!hit.length) return null;
  hit.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
  return hit[0];
}

function buscarElemento(doc, paso) {
  if (paso.selector) {
    try { const el = doc.querySelector(paso.selector); if (el) return el; } catch { /* selector raro: cae al texto */ }
  }
  return paso.texto ? porTexto(doc, paso.texto) : null;
}

/** Navega DENTRO del iframe con el mismo contrato que `ir()` del E2E. */
function navegar(win, ruta) {
  const r = String(ruta || '').replace(/^#/, '').replace(/^\/+/, '');
  const esHash = String(win.location.hash || '').startsWith('#') || String(win.location.pathname || '').includes('/micro/');
  if (esHash) { win.location.hash = '#' + r; return; }
  win.history.pushState({}, '', '/' + r);
  win.dispatchEvent(new win.PopStateEvent('popstate'));
}

export function QaPlayback({ caso, onClose }) {
  const pasos = Array.isArray(caso?.pasos) ? caso.pasos : [];
  const [listo, setListo] = useState(false);
  const [indice, setIndice] = useState(-1);
  const [corriendo, setCorriendo] = useState(false);
  const [caja, setCaja] = useState(null);     // anillo sobre el elemento
  const [cursor, setCursor] = useState(null); // posición del cursor virtual
  const [ripple, setRipple] = useState(0);    // re-dispara la onda al pulsar
  const [ubicado, setUbicado] = useState(null);

  const iframeRef = useRef(null);
  const contRef = useRef(null);
  const rutaRef = useRef(null);
  const arrancadoRef = useRef(false);
  const timerRef = useRef(null);

  const irA = (i) => { setCorriendo(false); setIndice(Math.max(0, Math.min(pasos.length - 1, i))); };

  // La app monta después del `load` del iframe: se espera al armazón.
  const onLoad = () => {
    if (arrancadoRef.current) return;
    let n = 0;
    timerRef.current = setInterval(() => {
      n += 1;
      const doc = iframeRef.current?.contentDocument;
      if ((doc && doc.querySelector('#root, .app-main')) || n > 60) {
        clearInterval(timerRef.current);
        timerRef.current = null;
        if (arrancadoRef.current) return; // se cerró mientras cargaba
        arrancadoRef.current = true;
        setListo(true);
        setIndice(pasos.length ? 0 : -1);
        setCorriendo(pasos.length > 0);
      }
    }, 150);
  };

  useEffect(() => () => {
    arrancadoRef.current = true;
    if (timerRef.current) clearInterval(timerRef.current);
  }, []);

  // Avance automático.
  useEffect(() => {
    if (!corriendo || !listo) return undefined;
    if (indice >= pasos.length - 1) { setCorriendo(false); return undefined; }
    const t = setTimeout(() => setIndice((i) => Math.min(pasos.length - 1, i + 1)), PASO_MS);
    return () => clearTimeout(t);
  }, [corriendo, listo, indice, pasos.length]);

  // Aplica el paso: asegura la ruta y luego señala el elemento.
  useEffect(() => {
    if (!listo) return undefined;
    const paso = pasos[indice];
    if (!paso) { setCaja(null); setUbicado(null); return undefined; }
    let vivo = true;
    (async () => {
      const ifr = iframeRef.current;
      if (!ifr?.contentDocument) return;

      let ruta = caso?.vista || '';
      for (let k = 0; k <= indice; k += 1) if (pasos[k]?.tipo === 'ir') ruta = pasos[k].vista;
      if (ruta && ruta !== rutaRef.current) {
        navegar(ifr.contentWindow, ruta);
        rutaRef.current = ruta;
        await sleep(900);
        if (!vivo) return;
      }

      if (paso.tipo === 'ir') { setCaja(null); setUbicado(true); return; }

      const el = buscarElemento(ifr.contentDocument, paso);
      if (!el) { setCaja(null); setUbicado(false); return; }
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch { /* nada */ }
      await sleep(160);
      if (!vivo) return;
      const cont = contRef.current;
      if (!cont) return;
      const r = el.getBoundingClientRect();
      const fr = ifr.getBoundingClientRect();
      const cr = cont.getBoundingClientRect();
      const ox = fr.left - cr.left;
      const oy = fr.top - cr.top;
      setCaja({ x: ox + r.left, y: oy + r.top, w: r.width, h: r.height });
      setCursor({ x: ox + r.left + r.width / 2, y: oy + r.top + r.height / 2 });
      setUbicado(true);
      if (paso.tipo === 'click' || paso.tipo === 'input' || paso.tipo === 'campo') setRipple((n) => n + 1);
    })();
    return () => { vivo = false; };
  }, [indice, listo, pasos, caso?.vista]);

  const titulo = `▶ Reproducir ${caso?.id || ''}`;
  const sinPasos = pasos.length === 0;

  return (
    <Modal
      open
      title={titulo}
      width="xl"
      onClose={onClose}
      bodyStyle={{ padding: 0 }}
      footer={(
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, width: '100%', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <Button size="sm" variant="ghost" onClick={() => { rutaRef.current = null; irA(0); setCorriendo(true); }} disabled={sinPasos} title="Empezar de nuevo">↻</Button>
            <Button size="sm" variant="ghost" onClick={() => irA(indice - 1)} disabled={indice <= 0}>‹</Button>
            <Button size="sm" variant="primary" onClick={() => setCorriendo((c) => !c)} disabled={sinPasos}>
              {corriendo ? '⏸ Pausa' : '▶ Reproducir'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => irA(indice + 1)} disabled={indice >= pasos.length - 1}>›</Button>
            {pasos.length > 0 && <span className="muted" style={{ fontSize: 11.5 }}>{Math.max(1, indice + 1)} / {pasos.length}</span>}
          </div>
          <span className="muted" style={{ fontSize: 11.5 }}>Señala los pasos del caso; no pulsa ni escribe en la aplicación.</span>
        </div>
      )}
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(230px, 320px)', height: '72vh' }}>
        <div ref={contRef} style={{ position: 'relative', overflow: 'hidden', borderRight: '1.5px solid var(--line)', background: 'var(--panel-2)' }}>
          <iframe
            ref={iframeRef}
            src="/"
            title="Vista de la aplicación"
            onLoad={onLoad}
            style={{ width: '100%', height: '100%', border: 0, background: 'var(--panel)' }}
          />
          {caja && <div className="qaplay-ring" style={{ left: caja.x, top: caja.y, width: caja.w, height: caja.h }} />}
          {cursor && (
            <div className="qaplay-cursor" style={{ left: cursor.x, top: cursor.y }} aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M4 2.2l16 8.1-7.1 1.9-2 7.1L4 2.2z" /></svg>
            </div>
          )}
          {cursor && <div key={ripple} className="qaplay-ripple" style={{ left: cursor.x, top: cursor.y }} aria-hidden="true" />}
          {!listo && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'var(--panel)' }}>
              <span className="muted" style={{ fontSize: 12.5 }}>Cargando la vista…</span>
            </div>
          )}
        </div>

        <div style={{ overflowY: 'auto', padding: 12 }}>
          {sinPasos ? (
            <div className="state-card info">
              <strong>Este caso todavía no trae pasos.</strong>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                El caso se describe en la matriz, pero su spec aún no se ha corrido con la traza:
                vuelve a correrlo e impórtalo y aquí se podrá reproducir.
              </p>
            </div>
          ) : (
            <>
              <strong style={{ fontSize: 13 }}>Pasos del caso</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                {pasos.map((p, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => irA(i)}
                    style={{
                      textAlign: 'left', display: 'flex', gap: 7, alignItems: 'flex-start',
                      padding: '6px 8px', fontSize: 12, color: 'var(--text)', cursor: 'pointer',
                      border: `1.5px solid ${i === indice ? 'var(--primary-border)' : 'var(--line)'}`,
                      background: i === indice ? 'var(--primary-bg)' : 'var(--panel)',
                      borderRadius: 'var(--radius-xs)',
                    }}
                  >
                    <span aria-hidden="true">{ICONO[p.tipo] || '•'}</span>
                    <span>{etiquetaPaso(p)}</span>
                  </button>
                ))}
              </div>
              {ubicado === false && (
                <p className="muted" style={{ fontSize: 11.5, margin: '8px 0 0' }}>
                  No se pudo ubicar el elemento en esta pantalla: puede necesitar otro rol,
                  otros datos de prueba o el layout cambió.
                </p>
              )}
            </>
          )}

          {Array.isArray(caso?.asserts) && caso.asserts.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <strong style={{ fontSize: 13 }}>Comprobaciones</strong>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 11.5 }}>
                {caso.asserts.map((a, i) => (
                  <li key={i} style={{ color: a.ok ? 'var(--success)' : 'var(--danger)' }}>
                    {a.ok ? '✓' : '✗'} {a.nombre}{a.detalle ? ` — ${a.detalle}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
