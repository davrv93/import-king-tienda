// ═══════════════════════════════════════════════════════════════════════════
// MODO MENÚ (Tienda → WhatsApp → Bot · Import King, 27-10)
//
// El dueño pidió que el bot «se ciña al menú»: encendido, solo responde al número
// que el cliente teclea, con la respuesta que el dueño escribió aquí, y siempre
// termina con el pie («0 = volver al menú» y el recordatorio del voucher).
//
// La pantalla es el menú tal como lo ve el cliente, dentro de un teléfono: se toca
// una opción y se edita a la derecha. «Probar» conversa con el BORRADOR (sin
// guardarlo, sin enviar nada a nadie). Toda la lógica vive en Bot\MenuFijo.
//
// API: GET/PUT /botica/whatsapp/bot/menu-fijo · POST /botica/whatsapp/bot/menu-fijo/probar
// ═══════════════════════════════════════════════════════════════════════════

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, asArray, Badge, Button } from '../core/shared.jsx';
import '../styles/vistas/bot-menu.css';

const MAX_OPCIONES = 9;
const MAX_ETIQUETA = 24;
const MAX_TEXTO = 1000;

const TIPOS = [
  { id: 'texto', icono: '💬', nombre: 'Texto', desc: 'Sale solo lo que escribes.' },
  { id: 'catalogo', icono: '🛍️', nombre: 'Catálogo', desc: 'Usa {tienda} para mandar el enlace de tu tienda web.' },
  { id: 'pago', icono: '💳', nombre: 'Datos de pago', desc: 'Tu texto y, debajo, la cuenta que tienes en «Pagos».' },
  { id: 'voucher', icono: '📸', nombre: 'Recibir voucher', desc: 'Pide la captura. La foto entra como orden OV01 para validar en caja.' },
  { id: 'orden', icono: '📦', nombre: 'Estado de orden', desc: 'Pide el código OV01-… y contesta cómo va esa orden.' },
  { id: 'asesor', icono: '🙋', nombre: 'Pasar a asesor', desc: 'Manda tu texto y una persona toma el chat (el bot calla 2 h).' },
];
const TIPO = Object.fromEntries(TIPOS.map((t) => [t.id, t]));

const VARIABLES = [
  { k: 'cliente', etq: 'Nombre del cliente' },
  { k: 'negocio', etq: 'Negocio' },
  { k: 'tienda', etq: 'Tienda web' },
  { k: 'direccion', etq: 'Dirección' },
  { k: 'horario', etq: 'Horario' },
];

const FIJOS = [
  { k: 'saludo', titulo: 'Saludo', ayuda: 'Va arriba de las opciones. Sale con «hola», con «0» y la primera vez que alguien escribe.', filas: 3 },
  { k: 'pie_menu', titulo: 'Debajo de las opciones', ayuda: 'Una línea corta que invita a responder con el número.', filas: 1 },
  { k: 'pie', titulo: 'Al final de cada respuesta', ayuda: 'Siempre sale. Debe decir cómo volver al menú; aprovecha para recordar el voucher.', filas: 2 },
  { k: 'no_entiendo', titulo: 'Cuando escriben otra cosa', ayuda: 'El bot no improvisa: dice esto y vuelve a mostrar el menú, solo cuando ya pasó el tiempo de abajo.', filas: 2 },
];

const clonar = (o) => JSON.parse(JSON.stringify(o));
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Las variables con los datos reales de la configuración; la que no tiene dato se marca, no se inventa. */
function rellenar(t, datos) {
  const v = {
    cliente: ' Luis',
    negocio: datos?.negocio || 'Imports King',
    tienda: datos?.tienda || '⟨falta la tienda web⟩',
    direccion: datos?.direccion || '⟨falta la dirección⟩',
    horario: datos?.horario || '⟨falta el horario⟩',
  };
  return String(t || '').replace(/\{(cliente|negocio|tienda|direccion|horario)\}/g, (_, k) => v[k]);
}

/** Formato de WhatsApp: *negrita* y _cursiva_, sin HTML. */
function Wa({ texto }) {
  const lineas = String(texto || '').split('\n');
  return <span className="mf-txt">{lineas.map((l, i) => (
    <React.Fragment key={i}>
      {l.split(/(\*[^*\n]+\*|_[^_\n]+_)/g).map((p, j) => {
        if (/^\*[^*]+\*$/.test(p)) return <b key={j}>{p.slice(1, -1)}</b>;
        if (/^_[^_]+_$/.test(p)) return <i key={j}>{p.slice(1, -1)}</i>;
        return <React.Fragment key={j}>{p}</React.Fragment>;
      })}
      {i < lineas.length - 1 && <br />}
    </React.Fragment>
  ))}</span>;
}

export default function BotMenuFijo({ aviso, dialog, Interruptor }) {
  const [datos, setDatos] = useState(null);       // lo guardado + datos del negocio
  const [b, setB] = useState(null);               // borrador
  const [sel, setSel] = useState(0);              // opción que se edita
  const [pestana, setPestana] = useState('opciones');
  const [vista, setVista] = useState('menu');     // menu | probar
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const textoRef = useRef(null);

  const aplicar = (r) => { setDatos(r); setB(clonar(r.menu)); };

  useEffect(() => {
    let vivo = true;
    apiFetch('/botica/whatsapp/bot/menu-fijo', { requireNetwork: true })
      .then((r) => { if (vivo) aplicar(r); })
      .catch((e) => { if (vivo) setError(e.message || 'No se pudo leer el menú.'); });
    return () => { vivo = false; };
  }, []);

  if (error) return <section className="mf wv-panel"><p className="bk-falta">{error}</p></section>;
  if (!b) return <section className="mf wv-panel"><p className="muted">Cargando el menú…</p></section>;

  const sucio = !igual(b, datos.menu);
  const ops = b.opciones;
  const op = ops[Math.min(sel, ops.length - 1)];
  const info = datos.datos || {};

  const cambiar = (k, v) => setB((x) => ({ ...x, [k]: v }));
  const cambiarOp = (k, v) => setB((x) => ({ ...x, opciones: x.opciones.map((o, i) => (i === sel ? { ...o, [k]: v } : o)) }));
  const mover = (d) => {
    const j = sel + d;
    if (j < 0 || j >= ops.length) return;
    setB((x) => { const o = [...x.opciones]; [o[sel], o[j]] = [o[j], o[sel]]; return { ...x, opciones: o }; });
    setSel(j);
  };
  const agregar = () => {
    if (ops.length >= MAX_OPCIONES) return;
    setB((x) => ({ ...x, opciones: [...x.opciones, { emoji: '✨', etiqueta: 'Nueva opción', tipo: 'texto', texto: '' }] }));
    setSel(ops.length);
    setPestana('opciones');
    setVista('menu');
  };
  const quitar = async () => {
    if (ops.length <= 1) return;
    const ok = await dialog.confirm({ title: `¿Quitar «${op.etiqueta}»?`, text: 'Las opciones de abajo suben un número. El cambio se aplica al guardar.', danger: true, confirmText: 'Quitar' });
    if (!ok) return;
    setB((x) => ({ ...x, opciones: x.opciones.filter((_, i) => i !== sel) }));
    setSel((s) => Math.max(0, s - 1));
  };
  const insertar = (k) => {
    const el = textoRef.current;
    const t = `{${k}}`;
    if (!el) { cambiarOp('texto', `${op.texto}${t}`); return; }
    const [a, z] = [el.selectionStart ?? op.texto.length, el.selectionEnd ?? op.texto.length];
    cambiarOp('texto', op.texto.slice(0, a) + t + op.texto.slice(z));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + t.length, a + t.length); });
  };

  const guardar = async (menu = b, okMsj = 'Menú guardado: el bot ya responde así.') => {
    setGuardando(true);
    try {
      const r = await apiFetch('/botica/whatsapp/bot/menu-fijo', { method: 'PUT', body: { menu } });
      aplicar(r);
      aviso(okMsj, 'success');
      return true;
    } catch (e) {
      aviso(e.message || 'No se pudo guardar el menú.', 'danger');
      return false;
    } finally { setGuardando(false); }
  };

  const encender = async (on) => {
    if (on) {
      const ok = await dialog.confirm({
        title: '¿Encender el modo menú?',
        text: 'El bot deja de conversar libremente: solo responde a los números de este menú, con tus textos. Las fotos de voucher siguen entrando como órdenes.',
        confirmText: 'Encender',
      });
      if (!ok) return;
    }
    await guardar({ ...b, activo: on }, on ? 'Modo menú encendido: el bot solo responde con el menú.' : 'Modo menú apagado: el bot vuelve a conversar como antes.');
  };

  const restaurar = async () => {
    const ok = await dialog.confirm({ title: '¿Volver al menú sugerido?', text: 'Se reemplazan tus opciones y textos por los sugeridos. No se guarda hasta que toques «Guardar».', confirmText: 'Reemplazar' });
    if (ok) { setB({ ...clonar(datos.por_defecto), activo: b.activo }); setSel(0); }
  };

  const faltaPago = ops.some((o) => o.tipo === 'pago') && !info.pagos_listos;
  const faltaTienda = !info.tienda && ops.some((o) => /\{tienda\}/.test(o.texto));
  const conVoucher = ops.some((o) => o.tipo === 'voucher');

  return (
    <section className={b.activo ? 'mf wv-panel mf-on' : 'mf wv-panel'} aria-label="Modo menú del bot">
      <header className="mf-cab">
        <div className="mf-cab-texto">
          <span className="mf-sello" aria-hidden="true">#</span>
          <div>
            <h3>Modo menú</h3>
            <p className="muted">El bot solo responde con este menú: el cliente escribe un número y recibe tu respuesta. Nada de inventar ni de irse por las ramas.</p>
          </div>
        </div>
        <div className="mf-cab-sw">
          <Interruptor on={!!datos.menu.activo} disabled={guardando} onChange={encender} titulo={datos.menu.activo ? 'Encendido' : 'Apagado'}>
            {datos.menu.activo ? (datos.bot_activo ? 'Los clientes reciben este menú.' : 'Listo, pero el bot está apagado arriba.') : 'El bot conversa como antes.'}
          </Interruptor>
        </div>
      </header>

      {(faltaPago || faltaTienda || !conVoucher) && (
        <ul className="mf-avisos">
          {!conVoucher && <li>Ninguna opción recibe el voucher. Lo que más vende es que el cliente mande su captura: agrega una opción de tipo «Recibir voucher».</li>}
          {faltaPago && <li>Hay una opción «Datos de pago», pero falta la cuenta en la sección <b>Pagos</b>: sin cuenta, esa opción pasa al asesor.</li>}
          {faltaTienda && <li>Usas {'{tienda}'}, pero falta la tienda web en la sección <b>Negocio</b>.</li>}
        </ul>
      )}

      <div className="mf-cuerpo">
        {/* ── El teléfono ─────────────────────────────────────────── */}
        <div className="mf-telefono">
          <div className="mf-tel-cab">
            <span className="mf-avatar" aria-hidden="true">👑</span>
            <span className="mf-tel-nombre"><b>{info.negocio || 'Imports King'}</b><small>{vista === 'probar' ? 'Prueba: no se envía nada' : 'Así lo ve tu cliente'}</small></span>
          </div>
          <div className="mf-segmento" role="tablist" aria-label="Vista del teléfono">
            <button type="button" role="tab" aria-selected={vista === 'menu'} className={vista === 'menu' ? 'on' : ''} onClick={() => setVista('menu')}>Diseñar</button>
            <button type="button" role="tab" aria-selected={vista === 'probar'} className={vista === 'probar' ? 'on' : ''} onClick={() => setVista('probar')}>Probar</button>
          </div>
          {vista === 'menu'
            ? <VistaMenu b={b} info={info} sel={sel} onSel={(i) => { setSel(i); setPestana('opciones'); }} />
            : <Probar b={b} aviso={aviso} />}
        </div>

        {/* ── El editor ───────────────────────────────────────────── */}
        <div className="mf-editor">
          <div className="mf-pestanas" role="tablist" aria-label="Qué editar">
            <button type="button" role="tab" aria-selected={pestana === 'opciones'} className={pestana === 'opciones' ? 'on' : ''} onClick={() => setPestana('opciones')}>Opciones <span>{ops.length}</span></button>
            <button type="button" role="tab" aria-selected={pestana === 'fijos'} className={pestana === 'fijos' ? 'on' : ''} onClick={() => setPestana('fijos')}>Mensajes fijos</button>
          </div>

          {pestana === 'opciones' && (
            <>
              <ol className="mf-lista">
                {ops.map((o, i) => (
                  <li key={i}>
                    <button type="button" className={i === sel ? 'mf-item on' : 'mf-item'} onClick={() => { setSel(i); setVista('menu'); }} aria-current={i === sel}>
                      <span className="mf-num">{i + 1}</span>
                      <span className="mf-item-emoji" aria-hidden="true">{o.emoji || '·'}</span>
                      <span className="mf-item-texto">
                        <span className="mf-item-nombre">{o.etiqueta || <i className="muted">Sin nombre</i>}</span>
                        <span className="mf-item-tipo">{TIPO[o.tipo]?.nombre}</span>
                      </span>
                    </button>
                  </li>
                ))}
                {ops.length < MAX_OPCIONES && (
                  <li><button type="button" className="mf-agregar" onClick={agregar}><span className="mf-num">+</span>Agregar opción</button></li>
                )}
              </ol>

              {op && (
                <div className="mf-ficha">
                  <div className="mf-ficha-cab">
                    <b>{`Opción ${sel + 1}`}</b>
                    <div className="mf-ficha-acc">
                      <button type="button" className="mf-ico" onClick={() => mover(-1)} disabled={sel === 0} aria-label="Subir">↑</button>
                      <button type="button" className="mf-ico" onClick={() => mover(1)} disabled={sel === ops.length - 1} aria-label="Bajar">↓</button>
                      <button type="button" className="mf-ico peligro" onClick={quitar} disabled={ops.length <= 1} aria-label="Quitar opción">✕</button>
                    </div>
                  </div>

                  <div className="mf-fila-nombre">
                    <label className="mf-campo mf-campo-emoji">
                      <span>Ícono</span>
                      <input value={op.emoji} maxLength={4} onChange={(e) => cambiarOp('emoji', e.target.value)} aria-label="Emoji de la opción" />
                    </label>
                    <label className="mf-campo">
                      <span>Nombre en el menú <em className={op.etiqueta.length > MAX_ETIQUETA ? 'mf-cuenta mal' : 'mf-cuenta'}>{`${op.etiqueta.length}/${MAX_ETIQUETA}`}</em></span>
                      <input value={op.etiqueta} maxLength={MAX_ETIQUETA} onChange={(e) => cambiarOp('etiqueta', e.target.value)} placeholder="Ver catálogo" />
                    </label>
                  </div>

                  <div className="mf-campo">
                    <span>Qué hace</span>
                    <div className="mf-tipos" role="radiogroup" aria-label="Qué hace la opción">
                      {TIPOS.map((t) => (
                        <button key={t.id} type="button" role="radio" aria-checked={op.tipo === t.id} className={op.tipo === t.id ? 'mf-tipo on' : 'mf-tipo'} onClick={() => cambiarOp('tipo', t.id)}>
                          <span aria-hidden="true">{t.icono}</span>{t.nombre}
                        </button>
                      ))}
                    </div>
                    <small className="muted">{TIPO[op.tipo]?.desc}</small>
                  </div>

                  <label className="mf-campo">
                    <span>Respuesta <em className={op.texto.length > MAX_TEXTO ? 'mf-cuenta mal' : 'mf-cuenta'}>{`${op.texto.length}/${MAX_TEXTO}`}</em></span>
                    <textarea ref={textoRef} rows={6} value={op.texto} maxLength={MAX_TEXTO} onChange={(e) => cambiarOp('texto', e.target.value)}
                      placeholder={op.tipo === 'pago' ? 'Opcional: los datos de la cuenta salen solos debajo.' : 'Lo que el bot responde cuando eligen esta opción.'} />
                  </label>
                  <div className="mf-vars">
                    <small className="muted">Insertar:</small>
                    {VARIABLES.map((v) => <button key={v.k} type="button" className="mf-var" onClick={() => insertar(v.k)} title={`Inserta {${v.k}}`}>{v.etq}</button>)}
                  </div>
                  <small className="muted mf-nota">Usa *asteriscos* para negrita, como en WhatsApp. El bot nunca puede decir que un pago está confirmado: eso lo hace la caja.</small>
                </div>
              )}
            </>
          )}

          {pestana === 'fijos' && (
            <div className="mf-fijos">
              {FIJOS.map((f) => (
                <label key={f.k} className="mf-campo">
                  <span>{f.titulo}</span>
                  <textarea rows={f.filas} value={b[f.k]} maxLength={500} onChange={(e) => cambiar(f.k, e.target.value)} />
                  <small className="muted">{f.ayuda}</small>
                </label>
              ))}
              <label className="mf-campo">
                <span>Ignorar lo que no sea una opción durante (horas)</span>
                <input type="number" min="0" max="24" step="0.5" value={b.silencio_horas ?? 2} onChange={(e) => cambiar('silencio_horas', e.target.value)} />
                <small className="muted">Tras mandar el menú, el bot calla hasta que el cliente elija. Con 0 repite el menú a cada mensaje.</small>
              </label>
              <p className="muted mf-nota">También vuelven al menú: «0», «menú», «volver», «inicio» y los saludos.</p>
            </div>
          )}

          <footer className={sucio ? 'mf-pie sucio' : 'mf-pie'}>
            <span>{sucio ? 'Cambios sin guardar' : 'Todo guardado'}</span>
            <div>
              <Button size="sm" onClick={restaurar} disabled={guardando}>Menú sugerido</Button>
              <Button size="sm" onClick={() => setB(clonar(datos.menu))} disabled={!sucio || guardando}>Descartar</Button>
              <Button size="sm" variant="primary" onClick={() => guardar()} disabled={!sucio || guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
            </div>
          </footer>
        </div>
      </div>
    </section>
  );
}

/** El menú dentro del teléfono; tocar una opción la abre en el editor y muestra su respuesta. */
function VistaMenu({ b, info, sel, onSel }) {
  const op = b.opciones[sel];
  const chatRef = useRef(null);
  useEffect(() => { const el = chatRef.current; if (el) el.scrollTop = el.scrollHeight; }, [sel]);
  const respuesta = op ? rellenar(op.texto, info) : '';
  return (
    <div className="mf-chat" ref={chatRef}>
      <div className="mf-msj cliente"><Wa texto="Hola" /></div>
      <div className="mf-msj bot">
        <Wa texto={rellenar(b.saludo, info)} />
        <ul className="mf-menu">
          {b.opciones.map((o, i) => (
            <li key={i}>
              <button type="button" className={i === sel ? 'on' : ''} onClick={() => onSel(i)}>
                <b>{`${i + 1}.`}</b> {o.emoji ? `${o.emoji} ` : ''}{o.etiqueta}
              </button>
            </li>
          ))}
        </ul>
        {b.pie_menu && <span className="mf-tenue"><Wa texto={rellenar(b.pie_menu, info)} /></span>}
      </div>
      {op && (
        <>
          <div className="mf-msj cliente"><Wa texto={String(sel + 1)} /></div>
          <div className="mf-msj bot">
            {respuesta ? <Wa texto={respuesta} /> : op.tipo !== 'pago' && <span className="mf-hueco">Escribe la respuesta de esta opción →</span>}
            {op.tipo === 'pago' && (
              <span className={info.pagos_listos ? 'mf-bloque' : 'mf-bloque falta'}>
                {info.pagos_listos ? '💳 Aquí van los datos de pago de tu sección «Pagos».' : '⚠️ Falta la cuenta en «Pagos»: así, esta opción pasa al asesor.'}
              </span>
            )}
            {op.tipo !== 'asesor' && b.pie && <span className="mf-pie-msj"><Wa texto={rellenar(b.pie, info)} /></span>}
            {op.tipo === 'asesor' && <span className="mf-bloque">🙋 El chat pasa a una persona.</span>}
          </div>
        </>
      )}
    </div>
  );
}

/** Conversación de prueba contra el borrador: el motor real con simular=true, sin guardar ni enviar. */
function Probar({ b, aviso }) {
  const [msjs, setMsjs] = useState([]);
  const [sesion, setSesion] = useState({});
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const chatRef = useRef(null);
  const idRef = useRef(0);
  const firma = useMemo(() => JSON.stringify(b), [b]);

  // Si cambia el borrador, la conversación de prueba empieza de nuevo: si no, mezclaría dos menús.
  useEffect(() => { setMsjs([]); setSesion({}); }, [firma]);
  useEffect(() => { const el = chatRef.current; if (el) el.scrollTop = el.scrollHeight; }, [msjs, enviando]);

  const enviar = async (t) => {
    const m = String(t ?? texto).trim();
    if (!m || enviando) return;
    setTexto('');
    const visible = /^ik:m(\d)$/.test(m) ? m.slice(4) : m;
    setMsjs((x) => [...x, { id: ++idRef.current, rol: 'cliente', texto: visible }]);
    setEnviando(true);
    try {
      const r = await apiFetch('/botica/whatsapp/bot/menu-fijo/probar', { method: 'POST', body: { texto: m, sesion, menu: b, nombre: 'Luis' } });
      setSesion(r.sesion && typeof r.sesion === 'object' ? r.sesion : {});
      const resp = asArray(r.respuestas).map((x) => (typeof x === 'string' ? { texto: x } : { texto: x?.texto ?? '' }));
      setMsjs((x) => [...x, ...(resp.length ? resp : [{ texto: '(el bot no respondió)' }]).map((y) => ({ id: ++idRef.current, rol: 'bot', texto: y.texto, deriva: !!r.derivar }))]);
    } catch (e) {
      aviso(e.message || 'No se pudo probar.', 'danger');
    } finally { setEnviando(false); }
  };

  return (
    <>
      <div className="mf-chat" ref={chatRef} role="log" aria-live="polite">
        {!msjs.length && <p className="mf-vacio">Escribe como un cliente: «hola», un número, o cualquier pregunta para ver que el bot no se sale del menú.</p>}
        {msjs.map((m) => (
          <div key={m.id} className={`mf-msj ${m.rol === 'bot' ? 'bot' : 'cliente'}`}>
            <Wa texto={m.texto} />
            {m.deriva && <span className="mf-bloque">🙋 Aquí el chat pasa a una persona.</span>}
          </div>
        ))}
        {enviando && <div className="mf-msj bot mf-escribiendo"><span /><span /><span /></div>}
      </div>
      <div className="mf-rapidos">
        {['Hola', '0', ...b.opciones.map((_, i) => String(i + 1)), '¿Cuánto cuesta?'].map((a) => (
          <button key={a} type="button" onClick={() => enviar(a)} disabled={enviando}>{a}</button>
        ))}
      </div>
      <form className="mf-entrada" onSubmit={(e) => { e.preventDefault(); enviar(); }}>
        <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Escribe un mensaje…" aria-label="Mensaje de prueba" maxLength={1000} />
        <button type="submit" disabled={enviando || !texto.trim()} aria-label="Enviar">➤</button>
        <button type="button" className="mf-reiniciar" onClick={() => { setMsjs([]); setSesion({}); }} disabled={!msjs.length} aria-label="Reiniciar prueba">↺</button>
      </form>
    </>
  );
}
