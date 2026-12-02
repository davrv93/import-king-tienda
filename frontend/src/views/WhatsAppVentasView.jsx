// ═══════════════════════════════════════════════════════════════════════════
// TIENDA → WHATSAPP (Import King)
//
// El número del negocio conectado al sistema y lo que pasa en él:
//   · Prospectos: cada cliente que escribió, en la etapa en la que va (de
//     «Nuevo» a «Venta cerrada»), con su orden OV y quién lo atiende.
//   · Bot: el bot de ventas (interruptor, datos del negocio) y su simulador.
//   · Conectar: el QR o el código de 8 letras (la misma pieza de Avisos).
//   · Ajustes: qué hace el sistema solo y qué no.
//
// Nada aquí manda un mensaje por su cuenta. Responder es el clic de una
// persona, y exige el canal encendido (Ajustes). Las etapas avanzan solas con
// lo que escribe el cliente (backend: PagoWhatsApp + Prospectos) y se pueden
// mover a mano arrastrando la tarjeta o desde el chat.
// ═══════════════════════════════════════════════════════════════════════════

import '../styles/vistas/whatsapp-ventas.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, asArray, Button, Field, Modal, fetchApiBlob, useDialog, useToast } from '../core/shared.jsx';
import NavIcon from '../components/NavIcon.jsx';
import { AVISOS_CSS, VinculacionWhatsApp } from './AvisosWhatsAppView.jsx';
import TrazasLista from '../components/TrazasLista.jsx';
import MemoriaCliente from '../components/MemoriaCliente.jsx';
import BotKingTab, { Interruptor } from '../components/BotKingTab.jsx';

const ETAPAS = [
  { id: 'nuevo',      label: 'Nuevo',              ayuda: 'Primer mensaje' },
  { id: 'interesado', label: 'Interesado',         ayuda: 'Preguntó por perfumes o el catálogo' },
  { id: 'cotizando',  label: 'Cotizando',          ayuda: 'Pidió precio o cantidades' },
  { id: 'orden',      label: 'Orden creada',       ayuda: 'Tiene su número OV' },
  { id: 'pago',       label: 'Pago por confirmar', ayuda: 'Mandó su voucher' },
  { id: 'cerrada',    label: 'Venta cerrada',      ayuda: 'Su orden se pagó' },
  { id: 'perdido',    label: 'Perdido',            ayuda: 'Dejó de responder' },
];
const ETAPA = Object.fromEntries(ETAPAS.map((e) => [e.id, e]));
const ESTADO_ORDEN = {
  web: 'por confirmar', por_validar: 'por confirmar', pagado: 'pagada', por_recoger: 'por recoger',
  en_camino: 'en camino', entregado: 'entregada', rechazado: 'anulada', cancelado: 'anulada', vencido: 'vencida',
};
const TABS = [['prospectos', 'Prospectos'], ['bot', 'Bot'], ['conectar', 'Conectar'], ['ajustes', 'Ajustes']];
const soles = (v) => 'S/ ' + Number(v || 0).toFixed(2);

function hace(ts) {
  if (!ts) return '';
  const d = new Date(String(ts).replace(' ', 'T'));
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (s < 60) return 'ahora';
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) return `hace ${Math.floor(s / 86400)} d`;
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short' });
}
const telefono = (n) => { const d = String(n || '').replace(/\D/g, ''); return d.length === 11 && d.startsWith('51') ? d.slice(2).replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3') : d; };

export default function WhatsAppVentasView({ toast: toastProp, navigate }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [tab, setTab] = useState(() => { try { return sessionStorage.getItem('wv:tab') || 'prospectos'; } catch { return 'prospectos'; } });
  useEffect(() => { try { sessionStorage.setItem('wv:tab', tab); } catch { /* sin almacenamiento */ } }, [tab]);

  const [estado, setEstado] = useState(null);
  const [items, setItems] = useState(null);
  const [busca, setBusca] = useState('');
  const [filtro, setFiltro] = useState('');       // '' = todas · etapa · 'asesor'
  const [abierto, setAbierto] = useState(null);   // número del chat abierto
  const [arrastrando, setArrastrando] = useState(null);

  const cargarEstado = useCallback(async () => {
    try { setEstado(await apiFetch('/botica/whatsapp/estado')); } catch (e) { aviso(e.message || 'No se pudo leer el estado de WhatsApp.', 'danger'); }
  }, [aviso]);
  const cargar = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ dias: '60' });
      if (busca.trim()) qs.set('q', busca.trim());
      setItems(asArray((await apiFetch(`/botica/whatsapp/prospectos?${qs}`))?.items));
    } catch (e) { setItems([]); aviso(e.message || 'No se pudo cargar los prospectos.', 'danger'); }
  }, [busca, aviso]);

  useEffect(() => { cargarEstado(); }, [cargarEstado]);
  useEffect(() => { const t = setTimeout(cargar, busca ? 300 : 0); return () => clearTimeout(t); }, [cargar, busca]);
  // Refresco suave: un cliente nuevo aparece sin tocar nada.
  useEffect(() => { const t = setInterval(cargar, 30000); return () => clearInterval(t); }, [cargar]);

  const cuenta = useMemo(() => {
    const c = { asesor: 0 };
    for (const x of items || []) { c[x.etapa] = (c[x.etapa] || 0) + 1; if (x.tomada) c.asesor += 1; }
    return c;
  }, [items]);
  const visibles = useMemo(() => (items || []).filter((x) => (filtro === 'asesor' ? x.tomada : true)), [items, filtro]);

  const mover = async (numero, etapa) => {
    const antes = items;
    setItems((xs) => xs.map((x) => (x.numero === numero ? { ...x, etapa } : x)));
    try { await apiFetch(`/botica/whatsapp/prospectos/${numero}/etapa`, { method: 'PUT', body: { etapa } }); }
    catch (e) { setItems(antes); aviso(e.message || 'No se pudo mover.', 'danger'); }
  };

  const tarjeta = (x) => (
    <article key={x.numero} className={`wv-tarjeta${x.tomada ? ' tomada' : ''}`} draggable
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', x.numero); setArrastrando(x.numero); }}
      onDragEnd={() => setArrastrando(null)}
      onClick={() => setAbierto(x.numero)} tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter') setAbierto(x.numero); }}>
      <div className="wv-t-arriba">
        <b>{x.nombre || telefono(x.numero)}</b>
        <span className="muted">{hace(x.ultimo_mensaje_at)}</span>
      </div>
      {x.nombre && <span className="muted wv-t-num">{telefono(x.numero)}</span>}
      {x.ultimo_texto && <p className="wv-t-texto">{x.ultimo_texto}</p>}
      <div className="wv-t-pie">
        {x.pedido && <span className={`wv-orden ${['pagado', 'por_recoger', 'en_camino', 'entregado'].includes(x.pedido.estado) ? 'ok' : ''}`}>{x.pedido.codigo}{x.pedido.total != null ? ` · ${soles(x.pedido.total)}` : ''}</span>}
        {x.tomada && <span className="wv-persona" title={x.tomada_por ? `La atiende ${x.tomada_por}` : 'La atiende una persona'}><NavIcon name="users" size={12} /> {x.tomada_por || 'Persona'}</span>}
      </div>
    </article>
  );

  const canalApagado = estado && !estado.canal;

  return (
    <div className="wv">
      {dialogEl}
      <style>{AVISOS_CSS}</style>
      <header className="wv-cab">
        <div>
          <h1>WhatsApp</h1>
          <p className="muted">Los clientes que te escriben, en qué etapa va cada uno y su orden. El voucher que mandan por el chat llega solo a su orden.</p>
        </div>
        {estado && (
          <div className="wv-estado">
            <span className={`wv-punto ${estado.canal ? 'on' : 'off'}`} />
            {!estado.canal ? 'Solo recibe (no envía nada)'
              : asArray(estado.piloto).length ? `Piloto: lo automático solo a ${asArray(estado.piloto).length} número(s)` : 'El sistema puede enviar'}
          </div>
        )}
      </header>

      <nav className="wv-tabs" role="tablist">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>
        ))}
      </nav>

      {tab === 'prospectos' && (
        <>
          <div className="wv-barra">
            <div className="wv-chips">
              <button type="button" className={`wv-chip${filtro === '' ? ' on' : ''}`} onClick={() => setFiltro('')}>Todos <span>{(items || []).length}</span></button>
              {ETAPAS.map((e) => (
                <button key={e.id} type="button" className={`wv-chip solo-movil${filtro === e.id ? ' on' : ''}`} onClick={() => setFiltro(e.id)}>{e.label} <span>{cuenta[e.id] || 0}</span></button>
              ))}
              <button type="button" className={`wv-chip${filtro === 'asesor' ? ' on' : ''}`} onClick={() => setFiltro(filtro === 'asesor' ? '' : 'asesor')} title="Conversaciones que lleva una persona">Con asesor <span>{cuenta.asesor}</span></button>
            </div>
            <label className="wv-busca">
              <NavIcon name="search" size={15} />
              <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nombre, celular u orden OV…" aria-label="Buscar prospecto" />
            </label>
          </div>

          {items === null ? <p className="muted">Cargando…</p> : (items.length === 0 ? (
            <div className="wv-vacio">
              <b>Todavía no hay conversaciones</b>
              <span className="muted">{estado?.servidor === false ? 'Esta instalación aún no tiene servidor de WhatsApp.' : 'Cuando conectes el WhatsApp del negocio (pestaña Conectar), cada cliente que escriba aparecerá aquí.'}</span>
            </div>
          ) : (
            <>
              {/* Escritorio: tablero con una columna por etapa; se arrastra la tarjeta para moverla. */}
              <div className="wv-tablero">
                {ETAPAS.map((e) => {
                  const col = visibles.filter((x) => x.etapa === e.id);
                  return (
                    <section key={e.id} className={`wv-col wv-col-${e.id}${arrastrando ? ' soltable' : ''}`}
                      onDragOver={(ev) => ev.preventDefault()}
                      onDrop={(ev) => { ev.preventDefault(); const n = ev.dataTransfer.getData('text/plain'); if (n) mover(n, e.id); }}>
                      <header title={e.ayuda}><b>{e.label}</b><span>{col.length}</span></header>
                      <div className="wv-col-cuerpo">{col.length ? col.map(tarjeta) : <span className="wv-col-vacia">—</span>}</div>
                    </section>
                  );
                })}
              </div>
              {/* Teléfono: la etapa se elige con los chips; lista de una columna. */}
              <div className="wv-lista">
                {visibles.filter((x) => !filtro || filtro === 'asesor' || x.etapa === filtro).map((x) => (
                  <div key={x.numero} className="wv-lista-item">
                    <span className={`wv-etq wv-etq-${x.etapa}`}>{ETAPA[x.etapa]?.label || x.etapa}</span>
                    {tarjeta(x)}
                  </div>
                ))}
              </div>
            </>
          ))}
        </>
      )}

      {tab === 'bot' && <BotKingTab aviso={aviso} dialog={dialog} />}

      {tab === 'conectar' && (
        <div className="wv-panel">
          {estado?.servidor === false ? (
            <p className="muted">Esta instalación todavía no tiene servidor de WhatsApp. No es algo que se pueda resolver desde aquí: avisa a soporte.</p>
          ) : (
            <VinculacionWhatsApp dialog={dialog} toast={aviso} onCambio={cargarEstado} negocio="tienda" uso="mensajes" conMotor={false} />
          )}
          {canalApagado && (
            <p className="wv-nota">Mientras el canal esté apagado (Ajustes), el sistema solo <b>recibe</b>: guarda los chats, une los vouchers a sus órdenes y mueve las etapas, pero no le escribe a nadie.</p>
          )}
        </div>
      )}

      {tab === 'ajustes' && estado && <Ajustes estado={estado} onCambio={setEstado} aviso={aviso} dialog={dialog} />}

      {abierto && <Chat numero={abierto} onClose={() => { setAbierto(null); cargar(); }} aviso={aviso} navigate={navigate} canal={!!estado?.canal} />}
    </div>
  );
}

// ── Chat de un prospecto ────────────────────────────────────────────────────
function Chat({ numero, onClose, aviso, navigate, canal }) {
  const [d, setD] = useState(null);
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [imagenes, setImagenes] = useState({});
  const [vista, setVista] = useState('chat');     // chat · trazas · memoria
  const finRef = useRef(null);

  const cargar = useCallback(async () => {
    try { setD(await apiFetch(`/botica/whatsapp/prospectos/${numero}`)); } catch (e) { aviso(e.message || 'No se pudo abrir el chat.', 'danger'); onClose(); }
  }, [numero, aviso, onClose]);
  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => { finRef.current?.scrollIntoView({ block: 'end' }); }, [d?.mensajes?.length]);
  // Las fotos bajadas se sueltan al cerrar el chat, no antes: siguen en pantalla.
  const urlsRef = useRef([]);
  useEffect(() => () => urlsRef.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const accion = async (a) => {
    try { await apiFetch(`/botica/whatsapp/prospectos/${numero}/${a}`, { method: 'POST' }); await cargar(); }
    catch (e) { aviso(e.message || 'No se pudo.', 'danger'); }
  };
  const etapa = async (e) => {
    try { await apiFetch(`/botica/whatsapp/prospectos/${numero}/etapa`, { method: 'PUT', body: { etapa: e } }); setD((x) => ({ ...x, etapa: e })); }
    catch (er) { aviso(er.message || 'No se pudo mover.', 'danger'); }
  };
  const enviar = async () => {
    if (!texto.trim()) return;
    setEnviando(true);
    try {
      const r = await apiFetch(`/botica/whatsapp/prospectos/${numero}/responder`, { method: 'POST', body: { texto: texto.trim() } });
      aviso(r?.message || 'Enviado.', r?.ok ? 'success' : 'warning'); setTexto(''); await cargar();
    } catch (e) { aviso(e.message || 'No se pudo enviar.', 'danger'); }
    finally { setEnviando(false); }
  };
  const verImagen = async (inboxId) => {
    try {
      const { blob } = await fetchApiBlob(`/botica/whatsapp/adjunto/${inboxId}`);
      const url = URL.createObjectURL(blob); urlsRef.current.push(url);
      setImagenes((m) => ({ ...m, [inboxId]: url }));
    }
    catch (e) { aviso(e.message || 'No se pudo abrir el archivo.', 'warning'); }
  };
  const irAOrden = (codigo) => {
    try { sessionStorage.setItem('ordenes:buscar', codigo); } catch { /* sin almacenamiento */ }
    navigate?.('pf_orders');
  };

  return (
    <Modal open width="lg" title={d ? (d.nombre || `+${d.numero}`) : 'Chat'} onClose={onClose}
      footer={d && (
        <div className="wv-responder">
          {canal ? (
            <>
              <textarea rows={2} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Escribe tu respuesta…" aria-label="Respuesta"
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) enviar(); }} />
              <Button variant="primary" onClick={enviar} disabled={enviando || !texto.trim()}>{enviando ? 'Enviando…' : 'Enviar'}</Button>
            </>
          ) : (
            <p className="muted">El canal está apagado: responde desde el celular del negocio, o enciéndelo en Ajustes.</p>
          )}
        </div>
      )}>
      {!d ? <p className="muted">Cargando…</p> : (
        <div className="wv-chat">
          <div className="wv-chat-cab">
            <span className="muted">+{d.numero}</span>
            {d.tomada
              ? <Button size="sm" onClick={() => accion('devolver')}>Devolver al bot</Button>
              : <Button size="sm" variant="primary" onClick={() => accion('tomar')}>Tomar conversación</Button>}
          </div>
          <div className="wv-chat-etapas" role="radiogroup" aria-label="Etapa">
            {ETAPAS.map((e) => (
              <button key={e.id} type="button" role="radio" aria-checked={d.etapa === e.id} className={d.etapa === e.id ? 'on' : ''} onClick={() => etapa(e.id)}>{e.label}</button>
            ))}
          </div>
          {d.tomada && <p className="wv-nota">La atiende una persona: el bot no le responde mientras tanto.</p>}
          {asArray(d.ordenes).length > 0 && (
            <div className="wv-chat-ordenes">
              {d.ordenes.map((o) => (
                <button key={o.id} type="button" className={`wv-orden${o.id === d.pedido_id ? ' actual' : ''}`} onClick={() => irAOrden(o.codigo)} title="Abrir en Órdenes">
                  {o.codigo} · {soles(o.total)} · {ESTADO_ORDEN[o.estado] || o.estado}
                </button>
              ))}
            </div>
          )}
          <div className="wv-chat-vistas" role="tablist" aria-label="Ver">
            <button type="button" role="tab" aria-selected={vista === 'chat'} className={vista === 'chat' ? 'on' : ''} onClick={() => setVista('chat')}>Mensajes</button>
            <button type="button" role="tab" aria-selected={vista === 'trazas'} className={vista === 'trazas' ? 'on' : ''} onClick={() => setVista('trazas')}>Trazas</button>
            <button type="button" role="tab" aria-selected={vista === 'memoria'} className={vista === 'memoria' ? 'on' : ''} onClick={() => setVista('memoria')}>Memoria</button>
          </div>
          {vista === 'trazas' ? (
            <TrazasLista numero={d.numero} vacio="Todavía no hay trazas de esta conversación." />
          ) : vista === 'memoria' ? (
            <MemoriaCliente numero={d.numero} aviso={aviso} />
          ) : (
          <div className="wv-mensajes">
            {asArray(d.mensajes).length === 0 && <p className="muted">Sin mensajes guardados.</p>}
            {asArray(d.mensajes).map((m) => (
              <div key={m.id} className={`wv-msj ${m.sentido}`}>
                {m.texto ? <span className="wv-msj-texto">{m.texto}</span> : null}
                {m.sentido === 'entrante' && m.tipo && m.tipo !== 'texto' && (
                  imagenes[m.inbox_id]
                    ? <a href={imagenes[m.inbox_id]} target="_blank" rel="noreferrer"><img src={imagenes[m.inbox_id]} alt="Adjunto del cliente" /></a>
                    : <button type="button" className="wv-adjunto" onClick={() => verImagen(m.inbox_id)} disabled={!m.adjunto}>
                        {m.tipo === 'imagen' ? '📷 Ver foto' : m.tipo === 'audio' ? '🎤 Nota de voz' : `📎 ${m.tipo}`}
                      </button>
                )}
                <small>{hace(m.at)}{m.sentido === 'saliente' && m.estado && m.estado !== 'enviado' ? ` · ${m.estado}` : ''}</small>
              </div>
            ))}
            <div ref={finRef} />
          </div>
          )}
        </div>
      )}
    </Modal>
  );
}

// ── Ajustes ─────────────────────────────────────────────────────────────────
const VARIABLES_PIE = ['nombre', 'comprobante', 'total', 'fecha', 'orden', 'horario', 'tienda'];
const PIE_POR_DEFECTO = '{tienda}\nHola {nombre}, adjunto tu comprobante {comprobante} por {total} del {fecha}.';
// (el Interruptor vive en BotKingTab: lo comparten las dos pestañas)
function Ajustes({ estado, onCambio, aviso, dialog }) {
  const [validador, setValidador] = useState(estado.validador ? String(estado.validador).replace(/^51/, '') : '');
  const [dias, setDias] = useState(estado.perdido_dias || 7);
  const [piloto, setPiloto] = useState(asArray(estado.piloto).map((n) => String(n).replace(/^51/, '')).join(', '));
  const [pie, setPie] = useState(estado.pie_comprobante || '');
  // Vista previa con datos de ejemplo: lo mismo que arma ComprobanteWhatsApp::pie() en el servidor.
  const ejemplo = { nombre: 'Henrry', comprobante: 'NV01-000208', total: 'S/ 600.00', fecha: new Date().toLocaleDateString('es-PE'), orden: 'OV01-000211', horario: estado.horario || '', tienda: 'IMPORT KING' };
  const previa = (pie.trim() || PIE_POR_DEFECTO).replace(/\{(\w+)\}/g, (m, k) => (k in ejemplo ? ejemplo[k] : m)).replace(/ +([,.!?])/g, '$1');
  const guardar = async (cambios) => {
    try { onCambio(await apiFetch('/botica/whatsapp/ajustes', { method: 'PUT', body: cambios })); aviso('Guardado.', 'success'); }
    catch (e) {
      if (e?.status === 409 || /empieza a escribir/.test(e.message || '')) {
        const ok = await dialog.confirm({ title: '¿Encender el canal?', text: e.message, danger: true });
        if (ok) guardar({ ...cambios, confirmar: true });
        return;
      }
      aviso(e.message || 'No se pudo guardar.', 'danger');
    }
  };
  return (
    <div className="wv-panel wv-ajustes">
      <Interruptor on={estado.canal} titulo="El sistema puede enviar mensajes" onChange={(v) => guardar({ canal: v })}>
        Apagado, solo recibe. Encendido, salen tus respuestas desde aquí y, al confirmar una orden, el aviso de pago confirmado y su nota de venta.
      </Interruptor>
      <Interruptor on={estado.pagos?.vincular} titulo="Unir el voucher a su orden" onChange={(v) => guardar({ vincular: v })}>
        La captura que manda el cliente por el chat se une a su orden OV (o crea una si no tiene), sin duplicar.
      </Interruptor>
      <Interruptor on={estado.pagos?.acuse} disabled={!estado.canal} titulo="Responder «recibí tu pago» al cliente" onChange={(v) => guardar({ acuse: v })}>
        Le confirma que llegó su voucher y su número de orden. Nunca le dice «pago confirmado»: eso lo hace una persona.
      </Interruptor>
      <Interruptor on={estado.pagos?.avisar} disabled={!estado.canal} titulo="Avisar al validador" onChange={(v) => guardar({ avisar: v })}>
        Le escribe al número de abajo cuando llega un pago; puede confirmarlo respondiendo «ok OV01-…».
      </Interruptor>
      <div className="wv-ajuste-piloto">
        <Field label="Números de prueba (piloto)" hint="Con números aquí, los mensajes automáticos (recibí tu pago, pago confirmado, nota de venta, avisos) solo salen a ellos. Lo que una persona escribe desde el chat sale a cualquiera. Vacío = a todos los clientes.">
          <input value={piloto} onChange={(e) => setPiloto(e.target.value)} placeholder="925064242, 986149476" inputMode="numeric" />
        </Field>
        <Button onClick={() => guardar({ piloto })}>Guardar piloto</Button>
      </div>
      <div className="wv-ajuste-piloto">
        <Field label="Mensaje que acompaña al PDF de la nota de venta"
          hint={`Sale debajo del PDF, al confirmar el pago y al reenviarlo desde Ventas. Puedes usar: ${VARIABLES_PIE.map((v) => `{${v}}`).join(' ')}. {horario} es el de la tienda web («${estado.horario || 'sin horario'}»). Vacío = el mensaje de siempre.`}>
          <textarea rows={5} maxLength={1000} value={pie} onChange={(e) => setPie(e.target.value)} placeholder={PIE_POR_DEFECTO} />
        </Field>
        <Button onClick={() => guardar({ pie_comprobante: pie })}>Guardar mensaje</Button>
        <div className="wv-msj saliente" aria-label="Vista previa">
          <small>📄 NV01-000208.pdf · vista previa</small>
          <span className="wv-msj-texto">{previa}</span>
        </div>
      </div>
      <div className="wv-ajuste-campos">
        <Field label="Celular del validador">
          <input inputMode="numeric" maxLength={9} value={validador} onChange={(e) => setValidador(e.target.value.replace(/\D/g, ''))} placeholder="9 dígitos" />
        </Field>
        <Field label="Días sin responder para «Perdido»">
          <input type="number" min={1} max={90} value={dias} onChange={(e) => setDias(e.target.value)} />
        </Field>
        <Button onClick={() => guardar({ validador, perdido_dias: Number(dias) })}>Guardar</Button>
      </div>
    </div>
  );
}
