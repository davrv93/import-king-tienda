// ═══════════════════════════════════════════════════════════════════════════
// LAVANDERÍA POR LOTES (app del hub «lavanderia»)
// Recepción → código LAV-N + etiqueta QR por prenda → Kanban/tabla → escaneo
// con la CÁMARA DEL CELULAR (jsQR) o pistola → avisos de WhatsApp.
// ═══════════════════════════════════════════════════════════════════════════
import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import JsBarcode from 'jsbarcode';
import { apiFetch, Button, Field, Modal, useToast, useDialog, htmlEscape } from '../core/shared.jsx';
import { usePermission } from '../core/permissions.js';
import { useRouteTab } from '../core/routeState.js';

const NAVY = '#0d2340';
const CSS_LAV = `
@keyframes lavSube { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
@keyframes lavLate { 50% { box-shadow: 0 0 0 9px rgba(14,116,144,.10); } }
.lav-anim { animation: lavSube .35s ease both; }
.lav-card { transition: transform .18s ease, box-shadow .18s ease; }
.lav-card:hover { transform: translateY(-2px); box-shadow: 0 8px 20px rgba(15,23,42,.10); }
@media (prefers-reduced-motion: reduce) { .lav-anim, .lav-card, .lav-bola { animation: none !important; transition: none !important; } }
`;
const soles = (v) => 'S/ ' + Number(v || 0).toFixed(2);
const ESTADOS = [
  { id: 'recibido', icono: '📥', label: 'Recibido', color: '#64748b' },
  { id: 'proceso', icono: '🫧', label: 'En proceso', color: '#0369a1' },
  { id: 'listo', icono: '✅', label: 'Listo', color: '#00a651' },
  { id: 'entregado', icono: '📦', label: 'Entregado', color: '#7c3aed' },
];
const SIGUIENTE = { recibido: 'proceso', proceso: 'listo', listo: 'entregado' };

const semaforo = (l) => {
  if (! l.promesa_at || ['entregado', 'cancelado'].includes(l.estado)) return null;
  const h = (new Date(l.promesa_at) - Date.now()) / 36e5;
  if (h < 0) return { t: '¡vencido!', c: '#dc2626' };
  if (h < 8) return { t: '¡HOY!', c: '#dc2626' };
  if (h < 30) return { t: 'vence pronto', c: '#c2780a' };
  return null;
};

export default function LavanderiaView({ toast: toastProp, currentUser, navigate, routeParams }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();
  const lavCan = usePermission(currentUser).can;
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'lavanderia', defaultTab: 'hoy' }); // pestaña en la ruta: 'lavanderia/<tab>'
  const [hoy, setHoy] = useState(null);
  const [chips, setChips] = useState([]);
  const [reconocido, setReconocido] = useState(null);   // cliente hallado por teléfono
  const [adelanto, setAdelanto] = useState('');
  const [lotes, setLotes] = useState(null);
  const [busca, setBusca] = useState('');
  const [servicios, setServicios] = useState([]);
  const [detalle, setDetalle] = useState(null);          // {lote, prendas, eventos}
  const [scanAbierto, setScanAbierto] = useState(false);
  const [scanCodigo, setScanCodigo] = useState('');
  const [scanCamara, setScanCamara] = useState(false);
  const [formatoEtiqueta, setFormatoEtiqueta] = useState('qr'); // qr | barras
  const [loteGuardado, setLoteGuardado] = useState(null); // respuesta del POST, para el panel derecho
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  // ── datos ──
  const cargarLotes = useCallback(async (q = '') => {
    try {
      const r = await apiFetch('/botica/lav/lotes' + (q ? `?q=${encodeURIComponent(q)}` : ''));
      setLotes(r.lotes || []);
    } catch (e) { aviso(e.message || 'No se pudo cargar.', 'danger'); setLotes([]); }
  }, [aviso]);
  const cargarServicios = useCallback(async () => {
    try { const r = await apiFetch('/botica/lav/servicios'); setServicios(r.servicios || []); } catch {}
  }, []);
  const cargarHoy = useCallback(async () => {
    try { setHoy(await apiFetch('/botica/lav/hoy')); } catch {}
  }, []);
  useEffect(() => { cargarLotes(); cargarServicios(); cargarHoy(); }, [cargarLotes, cargarServicios, cargarHoy]);
  useEffect(() => { apiFetch('/botica/lav/frecuentes').then((r) => setChips(r.prendas || [])).catch(() => {}); }, []);


  // ── recepción ──
  const [cliente, setCliente] = useState('');
  const [telefono, setTelefono] = useState('');
  const [promesa, setPromesa] = useState('');
  const [items, setItems] = useState([{ prenda: '', servicio: '', qty: 1, precio: '', observacion: '' }]);

  // Reconocer al cliente mientras teclea el teléfono (con debounce). Vive
  // DESPUÉS de declarar `telefono`: arriba explotaba por el TDZ de const y el
  // error boundary mostraba «no se pudo abrir esta sección».
  useEffect(() => {
    const tel = telefono.replace(/\D/g, '');
    if (tel.length < 6) { setReconocido(null); return; }
    const t = setTimeout(async () => {
      try { const r = await apiFetch('/botica/lav/reconocer?telefono=' + tel); setReconocido(r.cliente); } catch {}
    }, 400);
    return () => clearTimeout(t);
  }, [telefono]);
  const totalForm = items.reduce((a, i) => a + (Number(i.precio) || 0) * (Number(i.qty) || 1), 0);

  const setItem = (idx, campo, valor) => setItems((v) => {
    const n = [...v]; n[idx] = { ...n[idx], [campo]: valor };
    if (campo === 'servicio') {
      const s = servicios.find((x) => x.nombre === valor);
      if (s && (n[idx].precio === '' || n[idx].precio === undefined)) n[idx].precio = Number(s.precio);
    }
    return n;
  });

  const guardarLote = async () => {
    try {
      const r = await apiFetch('/botica/lav/lotes', { method: 'POST', body: {
        cliente, telefono, promesa_at: promesa || null, adelanto: Number(adelanto) || 0,
        items: items.filter((i) => i.prenda.trim()).map((i) => ({ ...i, precio: Number(i.precio) || 0 })),
      } });
      aviso(`Lote ${r.lote.codigo} creado.`, 'success');
      setLoteGuardado(r); cargarLotes();
    } catch (e) { aviso(e.message || 'No se pudo crear el lote.', 'danger'); }
  };

  // ── estados ──
  const avanzar = async (l) => {
    const destino = SIGUIENTE[l.estado];
    if (! destino) return;
    if (! lavCan(destino === 'entregado' ? 'lav:entregar' : 'lav:estado')) {
      aviso('Tu rol no puede ' + (destino === 'entregado' ? 'entregar lotes (lav:entregar).' : 'cambiar estados (lav:estado).'), 'warning'); return;
    }
    let metodo = null;
    if (destino === 'entregado') {
      metodo = await dialog.prompt({ title: `Entregar ${l.codigo}`, label: 'Método de cobro (efectivo, yape, tarjeta, crédito)', text: `Total ${soles(l.total)} · ${l.cliente}` });
      if (metodo === null) return;
    }
    try {
      const r = await apiFetch(`/botica/lav/lotes/${l.id}/estado`, { method: 'POST', body: { estado: destino, metodo } });
      aviso(destino === 'listo' ? 'Lote listo — aviso de WhatsApp en cola. 🎽' : destino === 'entregado' ? 'Entregado y cerrado. ✅' : 'Lote en proceso.', 'success');
      cargarLotes(busca); if (detalle?.lote?.id === l.id) setDetalle(r);
    } catch (e) { aviso(e.message, 'danger'); }
  };

  const avisar = async (l, plantilla) => {
    if (! lavCan('lav:avisar')) { aviso('Tu rol no puede enviar avisos al cliente (lav:avisar).', 'warning'); return; }
    try {
      let extra = {};
      if (plantilla === 'retraso') {
        const f = await dialog.prompt({ title: 'Nueva fecha de entrega', label: 'Ej: viernes 5, 6 pm' });
        if (f === null) return; extra = { fecha: f };
      }
      if (plantilla === 'libre') {
        const t = await dialog.prompt({ title: `Mensaje a ${l.cliente}`, label: 'Texto del WhatsApp' });
        if (t === null || ! t.trim()) return; extra = { texto: t };
      }
      const r = await apiFetch(`/botica/lav/lotes/${l.id}/avisar`, { method: 'POST', body: { plantilla, ...extra } });
      aviso(r.message || 'Aviso en cola.', 'success');
    } catch (e) { aviso(e.message, 'danger'); }
  };

  const menuWa = async (l) => {
    if (! l.telefono) { aviso('Este lote no tiene WhatsApp del cliente.', 'warning'); return; }
    const op = await dialog.prompt({
      title: `💬 WhatsApp a ${l.cliente}`,
      label: '1 Lista para recoger · 2 Recordar recojo · 3 Avisar retraso · 4 Mensaje libre',
    });
    const mapa = { 1: 'listo', 2: 'recojo', 3: 'retraso', 4: 'libre' };
    if (op !== null && mapa[op.trim()]) avisar(l, mapa[op.trim()]);
  };

  // ── escáner ──
  const procesarCodigo = useCallback(async (codigo) => {
    try {
      const r = await apiFetch('/botica/lav/scan', { method: 'POST', body: { codigo } });
      setDetalle(r); setScanAbierto(false); setScanCodigo('');
      aviso(r.tipo === 'prenda' ? `Prenda encontrada: ${r.prenda.prenda} #${r.prenda.num} · ${r.lote.codigo}` : `Lote ${r.lote.codigo}`, 'success');
    } catch (e) { aviso(e.message || 'Código no reconocido.', 'warning'); }
  }, [aviso]);

  const apagarCamara = useCallback(() => {
    streamRef.current?.getTracks?.().forEach((t) => t.stop());
    streamRef.current = null; setScanCamara(false);
  }, []);

  const prenderCamara = async () => {
    if (! navigator.mediaDevices?.getUserMedia) {
      aviso('Este navegador no permite usar la cámara aquí; usa la pistola lectora o escribe el código.', 'warning');
      return;
    }
    try {
      // La trasera si existe; si el equipo no puede con esa restricción
      // (laptop, webview raro), se reintenta con cualquier cámara.
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true });
      }
      streamRef.current = stream;
      setScanCamara(true); // el effect de abajo adjunta el stream cuando el <video> ya existe
    } catch (e) { aviso('No se pudo abrir la cámara: ' + (e.message || 'permiso denegado.'), 'warning'); }
  };

  // Adjuntar el stream y leer QR: en un effect (no en un rAF suelto — el
  // <video> recién existe tras el re-render, y esa carrera dejaba la cámara
  // en negro). Lee frames desde que hay metadata (readyState >= 2).
  useEffect(() => {
    if (! scanCamara || ! streamRef.current || ! videoRef.current) return;
    const v = videoRef.current;
    v.srcObject = streamRef.current;
    v.play().catch(() => {});
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let vivo = true;
    const tick = () => {
      if (! vivo || ! streamRef.current) return;
      try {
        if (v.readyState >= 2 && v.videoWidth > 0) {
          canvas.width = v.videoWidth; canvas.height = v.videoHeight;
          ctx.drawImage(v, 0, 0);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const qr = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (qr?.data) { apagarCamara(); procesarCodigo(qr.data); return; }
        }
      } catch { /* un frame malo no tumba el escáner */ }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return () => { vivo = false; };
  }, [scanCamara, apagarCamara, procesarCodigo]);
  useEffect(() => () => apagarCamara(), [apagarCamara]);

  // ── etiquetas ──
  const imprimirEtiquetas = async (loteId, formato = formatoEtiqueta) => {
    try {
      const r = await apiFetch(`/botica/lav/lotes/${loteId}/etiquetas`);
      const w = window.open('', '_blank');
      if (! w) { aviso('El navegador bloqueó la ventana de impresión.', 'warning'); return; }
      // Code128 se dibuja AQUÍ (JsBarcode → dataURL): la pistola lee el texto
      // LAV-1-01, que el escáner del sistema también entiende tipeado.
      const barra = (texto) => {
        const c = document.createElement('canvas');
        JsBarcode(c, texto, { format: 'CODE128', width: 2, height: 44, fontSize: 12, margin: 4 });
        return c.toDataURL('image/png');
      };
      const cuerpo = r.prendas.map((p) => {
        const codigoBarra = p.etiqueta.replace('·', '-');
        const visual = formato === 'barras'
          ? `<img style="width:100%;height:52px;object-fit:contain" src="${barra(codigoBarra)}">`
          : (p.qr_b64 ? `<img style="width:56px;height:56px" src="data:image/png;base64,${p.qr_b64}">` : '');
        // Escapado: etiqueta, prenda, cliente y servicio los teclea el mostrador
        // y esta ventana corre en el origen de la app (auditoría · C-06).
        return `<div class="e"><div class="f">${formato === 'barras' ? '' : visual}` +
          `<div><div class="c">${htmlEscape(p.etiqueta)}</div><div class="d">${htmlEscape(p.prenda)} · ${htmlEscape(r.lote.cliente)}</div>` +
          `<div class="d">${htmlEscape(p.servicio || '')}</div></div></div>${formato === 'barras' ? visual : ''}</div>`;
      }).join('');
      w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Etiquetas ${htmlEscape(r.lote.codigo)}</title>
        <style>body{font-family:system-ui,sans-serif;margin:10px;display:flex;flex-wrap:wrap;gap:8px}
        .e{border:1.5px dashed #94a3b8;border-radius:8px;padding:8px 10px;width:210px;page-break-inside:avoid}
        .f{display:flex;gap:8px;align-items:center}.c{font-size:13px;font-weight:800}.d{font-size:10.5px;color:#555}
        </style></head><body>${cuerpo}<script>window.print()<\/script></body></html>`);
      w.document.close();
    } catch (e) { aviso(e.message || 'No se pudieron generar las etiquetas.', 'danger'); }
  };

  const compartirWa = (lote, link) => {
    const tel = String(lote.telefono || '').replace(/\D/g, '');
    const texto = `¡Recibimos tu ropa! 🧺 Lote *${lote.codigo}* · Total S/ ${Number(lote.total).toFixed(2)}` + (link ? `\nSigue tu ropa aquí: ${link}` : '');
    const destino = tel ? (tel.length === 9 ? '51' + tel : tel) : '';
    window.open(`https://wa.me/${destino}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
  };

  const cobrar = async (l) => {
    if (! lavCan('lav:entregar')) { aviso('Tu rol no puede cobrar (lav:entregar).', 'warning'); return; }
    const saldo = Number(l.total) - Number(l.pagado || 0);
    if (saldo <= 0) { aviso('Este lote ya está pagado por completo. ✔', 'info'); return; }
    const monto = await dialog.prompt({ title: `Cobrar ${l.codigo}`, label: `Saldo: ${soles(saldo)} · monto a cobrar`, type: 'number' });
    if (monto === null) return;
    const metodo = await dialog.prompt({ title: 'Método', label: 'efectivo · yape · tarjeta · transferencia' });
    if (metodo === null) return;
    try {
      const r = await apiFetch(`/botica/lav/lotes/${l.id}/pagar`, { method: 'POST', body: { monto: Number(monto), metodo: metodo || 'efectivo' } });
      aviso('Pago registrado. ✔', 'success'); cargarLotes(busca); cargarHoy(); setDetalle(r);
    } catch (e) { aviso(e.message, 'danger'); }
  };

  const copiarLink = async (link) => {
    try { await navigator.clipboard.writeText(link); aviso('Link de seguimiento copiado — pégalo donde quieras.', 'success'); }
    catch { aviso(link, 'info'); }
  };

  // ── render helpers ──
  const tarjeta = (l) => {
    const sem = semaforo(l);
    return (
      <div key={l.id} className="lav-card lav-anim" style={{ background: 'var(--panel,#fff)', border: '1px solid var(--line,#dde4ec)', borderRadius: 10, padding: '9px 11px', borderLeft: sem ? `4px solid ${sem.c}` : (l.estado === 'listo' ? '4px solid #00a651' : '1px solid var(--line,#dde4ec)'), cursor: 'pointer' }}
        data-accion-abrir="lav:entregar lav:estado lav:avisar"
        onClick={async () => { try { setDetalle(await apiFetch(`/botica/lav/lotes/${l.id}`)); } catch {} }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <b style={{ fontSize: 12.5 }}>{l.codigo}</b>
          {sem && <span style={{ fontSize: 9.5, fontWeight: 800, color: sem.c }}>{sem.t}</span>}
          <span style={{ flex: 1 }} />
          <button type="button" onClick={(e) => { e.stopPropagation(); menuWa(l); }} title="WhatsApp al cliente"
            style={{ border: 0, background: 'none', cursor: 'pointer', fontSize: 13 }}>💬</button>
        </div>
        <div className="muted" style={{ fontSize: 11.5 }}>{l.cliente}</div>
        <div className="muted" style={{ fontSize: 10.5 }}>{l.detalle} · {l.prendas_listas}/{l.prendas_n} listas · {soles(l.total)}</div>
        {SIGUIENTE[l.estado] && (
          <button type="button" onClick={(e) => { e.stopPropagation(); avanzar(l); }}
            style={{ marginTop: 6, width: '100%', border: '1.5px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)', borderRadius: 7, padding: '4px 8px', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
            → {ESTADOS.find((x) => x.id === SIGUIENTE[l.estado])?.icono} {ESTADOS.find((x) => x.id === SIGUIENTE[l.estado])?.label}
          </button>
        )}
      </div>
    );
  };

  return (
    <section className="panel span-12">
      <style>{CSS_LAV}</style>
      {dialogEl}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ flex: '1 1 260px' }}>
          <h2 style={{ borderLeft: `4px solid ${NAVY}`, paddingLeft: 9, margin: 0, fontSize: 18 }}>Lavandería 🧺</h2>
          <p className="muted" style={{ margin: '3px 0 0 13px', fontSize: 12.5 }}>
            Lotes con código, etiqueta QR por prenda y avisos de WhatsApp que salen solos.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button size="sm" variant={tab === 'hoy' ? 'primary' : 'ghost'} onClick={() => { setTab('hoy'); cargarHoy(); }}>🏠 Hoy</Button>
          <Button size="sm" variant={tab === 'tablero' ? 'primary' : 'ghost'} onClick={() => setTab('tablero')}>🗂️ Tablero</Button>
          <Button size="sm" variant={tab === 'tabla' ? 'primary' : 'ghost'} onClick={() => setTab('tabla')}>☰ Tabla</Button>
          <Button size="sm" variant={tab === 'servicios' ? 'primary' : 'ghost'} onClick={() => setTab('servicios')}>⚙️ Servicios</Button>
          {lavCan('lav:escanear') && <Button size="sm" data-accion="lav:escanear" onClick={() => setScanAbierto(true)}>📷 Escanear</Button>}
          {lavCan('lav:recepcion') && <Button size="sm" variant="primary" data-accion="lav:recepcion" onClick={() => setTab('recepcion')}>＋ Nuevo lote</Button>}
        </div>
      </div>

      {tab === 'hoy' && (
        hoy === null ? <p className="muted">Cargando…</p> : (
        <div className="lav-anim" style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10 }}>
            {[
              ['📥', 'Recibidos', hoy.contadores.recibidos, 'tablero'],
              ['🫧', 'En proceso', hoy.contadores.proceso, 'tablero'],
              ['✅', 'Listos', hoy.contadores.listos, 'tablero'],
              ['🔴', 'Atrasados', hoy.contadores.atrasados, 'tabla'],
              ['💰', 'Por cobrar', soles(hoy.contadores.por_cobrar), 'tabla'],
              ['📦', 'Entregados hoy', hoy.contadores.entregados_hoy, 'tabla'],
            ].map(([ic, lbl, val, destino]) => (
              <button key={lbl} type="button" onClick={() => setTab(destino)} className="lav-card"
                style={{ background: 'var(--panel,#fff)', border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '10px 14px', textAlign: 'left', cursor: 'pointer' }}>
                <div className="muted" style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.05em', textTransform: 'uppercase' }}>{ic} {lbl}</div>
                <div style={{ fontSize: 20, fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: lbl === 'Atrasados' && val > 0 ? '#dc2626' : 'inherit' }}>{val}</div>
              </button>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)', gap: 12 }}>
            <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: 12 }}>
              <strong style={{ fontSize: 13 }}>🕒 Próximas entregas (hoy y mañana)</strong>
              {! hoy.entregas.length ? <p className="muted" style={{ fontSize: 12.5 }}>Sin entregas prometidas en las próximas horas.</p>
                : hoy.entregas.map((e) => (
                <div key={e.id} style={{ display: 'flex', gap: 8, alignItems: 'center', borderTop: '1px solid var(--line,#eef2f6)', padding: '7px 0', fontSize: 13 }}>
                  <b style={{ fontVariantNumeric: 'tabular-nums' }}>{String(e.promesa_at).slice(11, 16)}</b>
                  <span style={{ fontWeight: 700 }}>{e.codigo}</span>
                  <span className="muted" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.cliente}</span>
                  {Number(e.pagado) < Number(e.total) && <span style={{ fontSize: 10, fontWeight: 800, color: '#c2780a' }}>debe {soles(Number(e.total) - Number(e.pagado))}</span>}
                  <Button size="sm" variant="ghost" onClick={async () => { try { setDetalle(await apiFetch(`/botica/lav/lotes/${e.id}`)); } catch {} }}>Ver</Button>
                </div>
              ))}
            </div>
            <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: 12, display: 'grid', gap: 8, alignContent: 'start' }}>
              <strong style={{ fontSize: 13 }}>⚠️ Alertas</strong>
              {hoy.contadores.atrasados > 0 && <div style={{ fontSize: 12.5 }}>🔴 <b>{hoy.contadores.atrasados}</b> pedido(s) atrasados vs promesa</div>}
              {hoy.alertas.listos_3dias > 0 && <div style={{ fontSize: 12.5 }}>🎽 <b>{hoy.alertas.listos_3dias}</b> listos hace 3+ días sin recoger</div>}
              {hoy.alertas.con_saldo > 0 && <div style={{ fontSize: 12.5 }}>💰 <b>{hoy.alertas.con_saldo}</b> pedido(s) con saldo pendiente</div>}
              {hoy.contadores.atrasados === 0 && hoy.alertas.listos_3dias === 0 && hoy.alertas.con_saldo === 0 &&
                <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>Todo en orden. 💚</p>}
              {lavCan('lav:recepcion') && <Button size="sm" variant="primary" onClick={() => setTab('recepcion')}>＋ Nueva recepción</Button>}
            </div>
          </div>
        </div>
      ))}

      {(tab === 'tablero' || tab === 'tabla') && (
        <input value={busca} onChange={(e) => { setBusca(e.target.value); cargarLotes(e.target.value); }}
          placeholder="Buscar por código o cliente…" style={{ marginBottom: 10, maxWidth: 340 }} />
      )}

      {tab === 'tablero' && (
        lotes === null ? <p className="muted">Cargando…</p> : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
          {ESTADOS.map((e) => (
            <div key={e.id} style={{ background: 'var(--panel-2,#eef2f6)', borderRadius: 12, padding: 8, display: 'grid', gap: 7, alignContent: 'start', minHeight: 180 }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, fontWeight: 800, padding: '2px 4px' }}>
                {e.icono} {e.label}
                <span className="muted" style={{ fontSize: 10.5, background: 'var(--panel,#fff)', borderRadius: 999, padding: '1px 7px' }}>
                  {lotes.filter((l) => l.estado === e.id).length}
                </span>
              </div>
              {lotes.filter((l) => l.estado === e.id).map(tarjeta)}
            </div>
          ))}
        </div>
      ))}

      {tab === 'tabla' && lotes !== null && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr style={{ textAlign: 'left', color: 'var(--muted)', fontSize: 10.5 }}>
              <th style={{ padding: '6px 8px' }}>CÓDIGO</th><th style={{ padding: '6px 8px' }}>CLIENTE</th>
              <th style={{ padding: '6px 8px' }}>DETALLE</th><th style={{ padding: '6px 8px' }}>PROMESA</th>
              <th style={{ padding: '6px 8px' }}>ESTADO</th><th style={{ padding: '6px 8px', textAlign: 'right' }}>TOTAL</th><th></th>
            </tr></thead>
            <tbody>
              {lotes.map((l) => {
                const est = ESTADOS.find((x) => x.id === l.estado);
                const sem = semaforo(l);
                return (
                  <tr key={l.id} style={{ borderTop: '1px solid var(--line,#eef2f6)' }}>
                    <td style={{ padding: '7px 8px', fontWeight: 700 }}>{l.codigo}</td>
                    <td style={{ padding: '7px 8px' }}>{l.cliente}</td>
                    <td style={{ padding: '7px 8px', color: 'var(--muted)' }}>{l.detalle}</td>
                    <td style={{ padding: '7px 8px', color: sem?.c || 'var(--muted)', fontWeight: sem ? 800 : 400 }}>
                      {l.promesa_at ? String(l.promesa_at).slice(5, 16) : '—'} {sem?.t || ''}
                    </td>
                    <td style={{ padding: '7px 8px' }}><span style={{ fontSize: 11, fontWeight: 800, color: est?.color }}>{est?.icono} {est?.label}</span></td>
                    <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 700 }}>{soles(l.total)}</td>
                    <td style={{ padding: '7px 8px', whiteSpace: 'nowrap' }}>
                      <Button size="sm" variant="ghost" onClick={async () => { try { setDetalle(await apiFetch(`/botica/lav/lotes/${l.id}`)); } catch {} }}>Ver</Button>{' '}
                      {SIGUIENTE[l.estado] && <Button size="sm" variant="ghost" onClick={() => avanzar(l)}>→ {ESTADOS.find((x) => x.id === SIGUIENTE[l.estado])?.label}</Button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'recepcion' && (
        <div className="lav-anim" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 320px', gap: 14, alignItems: 'start' }}>
          {/* ── Izquierda: el formulario ── */}
          <div style={{ display: 'grid', gap: 12, opacity: loteGuardado ? 0.55 : 1, pointerEvents: loteGuardado ? 'none' : 'auto', transition: 'opacity .3s ease' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
              <Field label="WhatsApp (reconoce al cliente)"><input value={telefono} onChange={(e) => setTelefono(e.target.value)} placeholder="986555123" /></Field>
              <Field label="Cliente *"><input value={cliente} onChange={(e) => setCliente(e.target.value)} placeholder="María Torres" /></Field>
              <Field label="Entrega prometida"><input type="datetime-local" value={promesa} onChange={(e) => setPromesa(e.target.value)} /></Field>
            </div>
            {reconocido && (
              <div className="lav-anim" style={{ display: 'flex', gap: 8, alignItems: 'center', border: '1px solid #bae6fd', background: '#f0f9ff', borderRadius: 10, padding: '7px 12px', fontSize: 12.5 }}>
                <span>👋</span>
                <span style={{ flex: 1 }}><b>{reconocido.nombre}</b> · {reconocido.pedidos} pedido(s) · último {reconocido.ultimo.codigo} ({soles(reconocido.ultimo.total)})</span>
                <Button size="sm" variant="ghost" onClick={() => setCliente(reconocido.nombre)}>Usar nombre</Button>
                <Button size="sm" onClick={() => {
                  setCliente(reconocido.nombre);
                  setItems(reconocido.ultimo.items.map((i) => ({ prenda: i.prenda, servicio: i.servicio || '', qty: i.qty, precio: i.precio, observacion: '' })));
                  aviso('Pedido anterior duplicado — ajusta y guarda.', 'success');
                }}>🔁 Repetir último pedido</Button>
              </div>
            )}
            {!! chips.length && (
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="muted" style={{ fontSize: 11, fontWeight: 700 }}>Frecuentes:</span>
                {chips.map((c) => (
                  <button key={c} type="button" onClick={() => {
                    setItems((v) => {
                      const idx = v.findIndex((x) => x.prenda === c);
                      if (idx >= 0) { const n = [...v]; n[idx] = { ...n[idx], qty: (Number(n[idx].qty) || 1) + 1 }; return n; }
                      const vacia = v.findIndex((x) => ! x.prenda.trim());
                      const fila = { prenda: c, servicio: '', qty: 1, precio: '', observacion: '' };
                      if (vacia >= 0) { const n = [...v]; n[vacia] = fila; return n; }
                      return [...v, fila];
                    });
                  }}
                    style={{ cursor: 'pointer', border: '1.5px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)', borderRadius: 999, padding: '3px 11px', fontSize: 12, fontWeight: 700 }}>
                    {c} ＋
                  </button>
                ))}
              </div>
            )}
            <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: 12, display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center' }}>
                <strong style={{ fontSize: 13, flex: 1 }}>Detalle del lote (cada unidad = una etiqueta)</strong>
                <Button size="sm" variant="ghost" onClick={() => setItems([...items, { prenda: '', servicio: '', qty: 1, precio: '', observacion: '' }])}>＋ Prenda</Button>
              </div>
              {items.map((i, idx) => (
                <div key={idx} style={{ display: 'grid', gridTemplateColumns: '58px 1fr 160px 92px 1fr 26px', gap: 8, alignItems: 'center' }}>
                  <input type="number" min="1" value={i.qty} onChange={(e) => setItem(idx, 'qty', e.target.value)} />
                  <input value={i.prenda} onChange={(e) => setItem(idx, 'prenda', e.target.value)} placeholder="Saco, corbata, edredón…" />
                  <select value={i.servicio} onChange={(e) => setItem(idx, 'servicio', e.target.value)}>
                    <option value="">— servicio —</option>
                    {servicios.filter((sv) => sv.activo).map((sv) => <option key={sv.id} value={sv.nombre}>{sv.nombre} · {soles(sv.precio)}</option>)}
                  </select>
                  <input type="number" step="0.5" value={i.precio} onChange={(e) => setItem(idx, 'precio', e.target.value)} placeholder="S/ c/u" />
                  <input value={i.observacion} onChange={(e) => setItem(idx, 'observacion', e.target.value)} placeholder="Observación (mancha, botón flojo…)" />
                  <button type="button" onClick={() => setItems(items.filter((_, k) => k !== idx))}
                    style={{ border: 0, background: 'none', color: '#dc2626', fontWeight: 800, cursor: 'pointer' }}>✕</button>
                </div>
              ))}
            </div>
          </div>

          {/* ── Derecha: el código del lote, SIEMPRE presente ── */}
          <div className="lav-anim" style={{ display: 'grid', gap: 10, position: 'sticky', top: 12 }}>
            <div style={{ background: NAVY, color: '#fff', borderRadius: 14, padding: '16px 16px 14px', textAlign: 'center' }}>
              <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.1em', color: '#8fb0d8' }}>CÓDIGO DEL LOTE</div>
              <div style={{ fontSize: 24, fontWeight: 800, letterSpacing: '.04em', margin: '3px 0 8px' }}>
                {loteGuardado ? loteGuardado.lote.codigo : 'LAV-· · · · · ·'}
              </div>
              {loteGuardado?.qr_lote_b64 ? (
                <img alt="QR" className="lav-anim" src={`data:image/png;base64,${loteGuardado.qr_lote_b64}`}
                  style={{ width: 128, height: 128, borderRadius: 10, background: '#fff', padding: 6 }} />
              ) : (
                <div style={{ width: 128, height: 128, margin: '0 auto', borderRadius: 10, border: '2px dashed rgba(255,255,255,.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 34, opacity: .55 }}>▦</div>
              )}
              <div style={{ fontSize: 11, color: '#8fb0d8', marginTop: 8 }}>
                {cliente.trim() || 'Cliente'} · {items.reduce((a, i) => a + (Number(i.qty) || 0), 0) || 0} prenda(s)
                {promesa ? ` · entrega ${promesa.slice(5, 10)}` : ''}
              </div>
              <div style={{ fontSize: 17, fontWeight: 800, marginTop: 2 }}>{soles(loteGuardado ? loteGuardado.lote.total : totalForm)}</div>
            </div>

            {! loteGuardado ? (
              <>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: 11.5, fontWeight: 700 }}>Adelanto S/</span>
                  <input type="number" step="0.5" min="0" value={adelanto} onChange={(e) => setAdelanto(e.target.value)} placeholder="0.00" style={{ flex: 1, minHeight: 32 }} />
                </div>
                {Number(adelanto) > 0 && (
                  <p className="muted" style={{ margin: 0, fontSize: 11, textAlign: 'center' }}>
                    Saldo al recoger: <b>{soles(Math.max(totalForm - Number(adelanto), 0))}</b>
                  </p>
                )}
                <Button variant="primary" onClick={guardarLote} disabled={! cliente.trim() || ! items.some((i) => i.prenda.trim())}>💾 Guardar lote</Button>
                <p className="muted" style={{ margin: 0, fontSize: 11, textAlign: 'center' }}>
                  Al guardar se genera el código y se habilitan imprimir y compartir.
                </p>
              </>
            ) : (
              <div className="lav-anim" style={{ display: 'grid', gap: 7 }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span style={{ display: 'inline-flex', border: '1.5px solid var(--line,#dde4ec)', borderRadius: 999, overflow: 'hidden', fontSize: 10.5, fontWeight: 800 }}>
                    {['qr', 'barras'].map((f) => (
                      <button key={f} type="button" onClick={() => setFormatoEtiqueta(f)}
                        style={{ border: 0, cursor: 'pointer', padding: '4px 10px', background: formatoEtiqueta === f ? NAVY : 'var(--panel,#fff)', color: formatoEtiqueta === f ? '#fff' : 'var(--muted,#64748b)' }}>
                        {f === 'qr' ? '▦ QR' : '||| Barras'}
                      </button>
                    ))}
                  </span>
                  <Button size="sm" variant="primary" onClick={() => imprimirEtiquetas(loteGuardado.lote.id)} style={{ flex: 1 }}>🏷️ Imprimir etiquetas</Button>
                </div>
                <Button size="sm" onClick={() => compartirWa(loteGuardado.lote, loteGuardado.link_publico)}>💬 Compartir por WhatsApp</Button>
                {loteGuardado.link_publico && (
                  <Button size="sm" variant="ghost" onClick={() => copiarLink(loteGuardado.link_publico)}>🔗 Copiar link de seguimiento</Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => {
                  setLoteGuardado(null);
                  setCliente(''); setTelefono(''); setPromesa(''); setItems([{ prenda: '', servicio: '', qty: 1, precio: '', observacion: '' }]);
                  setAdelanto(''); setReconocido(null);
                  setTab('hoy'); cargarHoy();
                }}>← Regresar</Button>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'servicios' && (
        <div style={{ maxWidth: 620, display: 'grid', gap: 8 }}>
          {servicios.map((s, idx) => (
            <div key={s.id ?? 'n' + idx} style={{ display: 'grid', gridTemplateColumns: '1fr 110px 44px 70px', gap: 8, alignItems: 'center' }}>
              <input value={s.nombre} onChange={(e) => setServicios(servicios.map((x, k) => k === idx ? { ...x, nombre: e.target.value } : x))} />
              <input type="number" step="0.5" value={s.precio} onChange={(e) => setServicios(servicios.map((x, k) => k === idx ? { ...x, precio: e.target.value } : x))} />
              <input type="color" value={s.color || '#0369a1'} onChange={(e) => setServicios(servicios.map((x, k) => k === idx ? { ...x, color: e.target.value } : x))} style={{ minHeight: 30, padding: 0 }} />
              <label style={{ fontSize: 11.5, display: 'flex', gap: 4, alignItems: 'center' }}>
                <input type="checkbox" checked={!! s.activo} onChange={(e) => setServicios(servicios.map((x, k) => k === idx ? { ...x, activo: e.target.checked } : x))} style={{ width: 15, height: 15, minHeight: 0 }} /> activo
              </label>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="sm" variant="ghost" onClick={() => setServicios([...servicios, { nombre: '', precio: 0, color: '#0369a1', activo: true }])}>＋ Tipo de servicio</Button>
            <span style={{ flex: 1 }} />
            <Button size="sm" variant="primary" onClick={async () => {
              try { const r = await apiFetch('/botica/lav/servicios', { method: 'POST', body: { servicios } }); setServicios(r.servicios || []); aviso('Servicios guardados.', 'success'); }
              catch (e) { aviso(e.message, 'danger'); }
            }}>Guardar</Button>
          </div>
        </div>
      )}

      {/* ── Escáner ── */}
      {scanAbierto && (
        <Modal open title="📷 Escanear etiqueta" onClose={() => { apagarCamara(); setScanAbierto(false); }}>
          <div style={{ display: 'grid', gap: 10, minWidth: 300 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input autoFocus value={scanCodigo} onChange={(e) => setScanCodigo(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && scanCodigo.trim()) procesarCodigo(scanCodigo.trim()); }}
                placeholder="Pistola o a mano: LAV-214·02" style={{ flex: 1 }} />
              <Button size="sm" onClick={() => scanCodigo.trim() && procesarCodigo(scanCodigo.trim())}>Buscar</Button>
            </div>
            {scanCamara ? (
              <video ref={videoRef} playsInline muted style={{ width: '100%', borderRadius: 10, background: '#000' }} />
            ) : (
              <Button onClick={prenderCamara}>📷 Usar la cámara del celular</Button>
            )}
            <p className="muted" style={{ margin: 0, fontSize: 11.5 }}>
              Apunta al QR de la etiqueta: la prenda aparece al instante con su historial. También sirve la pistola lectora (escribe y da Enter sola).
            </p>
          </div>
        </Modal>
      )}

      {/* ── Detalle del lote: el momento del registro, con flujo ── */}
      {detalle && (
        <Modal open title={detalle.creado ? '🎉 Lote registrado' : `${detalle.lote.codigo} · ${detalle.lote.cliente}`} onClose={() => setDetalle(null)}>
          <div className="lav-anim" style={{ display: 'grid', gap: 12, maxWidth: 600 }}>

            {/* Cabecera: QR del lote + datos + stepper */}
            <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
              {detalle.qr_lote_b64 && (
                <div style={{ textAlign: 'center' }}>
                  <img alt="QR del lote" src={`data:image/png;base64,${detalle.qr_lote_b64}`}
                    style={{ width: 108, height: 108, borderRadius: 10, border: '1px solid var(--line,#dde4ec)', padding: 5, background: '#fff' }} />
                  <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '.04em', marginTop: 3 }}>{detalle.lote.codigo}</div>
                </div>
              )}
              <div style={{ flex: 1, minWidth: 220, display: 'grid', gap: 8 }}>
                {detalle.creado && (
                  <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                    Código generado, etiquetas listas y el WhatsApp de recepción {detalle.lote.telefono ? 'ya está en cola con el link de seguimiento' : 'no salió (el lote no tiene número)'}.
                  </p>
                )}
                {/* Stepper del estado */}
                <div style={{ display: 'flex' }}>
                  {ESTADOS.map((e, i) => {
                    const idx = ESTADOS.findIndex((x) => x.id === detalle.lote.estado);
                    const on = i <= idx; const actual = i === idx;
                    return (
                      <div key={e.id} style={{ flex: 1, textAlign: 'center', position: 'relative' }}>
                        {i > 0 && <span style={{ position: 'absolute', top: 14, left: '-50%', width: '100%', height: 3, background: on ? e.color : 'var(--line,#e2e8f0)', transition: 'background .4s ease' }} />}
                        <span className="lav-bola" style={{ position: 'relative', zIndex: 1, display: 'inline-flex', width: 30, height: 30, borderRadius: 999,
                          alignItems: 'center', justifyContent: 'center', fontSize: 13, transition: 'transform .3s ease',
                          background: on ? e.color : 'var(--line,#e2e8f0)', transform: actual ? 'scale(1.18)' : 'none',
                          animation: actual ? 'lavLate 1.8s ease-in-out infinite' : 'none' }}>{e.icono}</span>
                        <div style={{ fontSize: 9.5, fontWeight: 700, color: on ? 'var(--text,#0f172a)' : 'var(--muted,#94a3b8)', marginTop: 3 }}>{e.label}</div>
                      </div>
                    );
                  })}
                </div>
                <div style={{ display: 'flex', gap: 12, fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>
                  <span>Total <b>{soles(detalle.lote.total)}</b></span>
                  <span style={{ color: '#0f766e' }}>Pagado <b>{soles(detalle.lote.pagado || 0)}</b></span>
                  <span style={{ color: Number(detalle.lote.total) - Number(detalle.lote.pagado || 0) > 0 ? '#c2780a' : '#0f766e' }}>
                    Saldo <b>{soles(Math.max(Number(detalle.lote.total) - Number(detalle.lote.pagado || 0), 0))}</b>
                  </span>
                  {detalle.lote.promesa_at && <span className="muted">entrega {String(detalle.lote.promesa_at).slice(5, 16)}</span>}
                </div>
              </div>
            </div>

            {/* Link público de seguimiento */}
            {detalle.link_publico && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', border: '1px solid var(--line,#dde4ec)', borderRadius: 10, padding: '8px 12px', background: 'var(--panel-2,#fbfcfe)' }}>
                <span style={{ fontSize: 13 }}>🔗</span>
                <span className="muted" style={{ flex: 1, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{detalle.link_publico}</span>
                <Button size="sm" variant="ghost" onClick={() => copiarLink(detalle.link_publico)}>Copiar</Button>
                <Button size="sm" variant="ghost" onClick={() => window.open(detalle.link_publico, '_blank', 'noopener')}>Ver como cliente ↗</Button>
              </div>
            )}

            {/* Prendas */}
            <div style={{ display: 'grid', gap: 5 }}>
              {detalle.prendas.map((p, i) => (
                <div key={p.id} className="lav-anim" style={{ animationDelay: `${Math.min(i * 45, 300)}ms`, display: 'flex', gap: 8, alignItems: 'center', border: '1px solid var(--line,#dde4ec)', borderRadius: 8, padding: '6px 10px', fontSize: 12.5 }}>
                  <b>#{String(p.num).padStart(2, '0')}</b>
                  <span style={{ flex: 1 }}>{p.prenda}{p.servicio ? ` · ${p.servicio}` : ''}{p.observacion ? ` · «${p.observacion}»` : ''}</span>
                  <span style={{ fontSize: 10.5, fontWeight: 800, color: ESTADOS.find((x) => x.id === p.estado)?.color }}>
                    {ESTADOS.find((x) => x.id === p.estado)?.icono} {p.estado}
                  </span>
                  {SIGUIENTE[p.estado] && (
                    <button type="button" title={`Pasar a ${SIGUIENTE[p.estado]}`}
                      onClick={async () => { try { setDetalle(await apiFetch(`/botica/lav/prendas/${p.id}/estado`, { method: 'POST', body: { estado: SIGUIENTE[p.estado] } })); cargarLotes(busca); } catch (e) { aviso(e.message, 'danger'); } }}
                      style={{ border: '1.5px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)', borderRadius: 6, padding: '2px 8px', fontSize: 10.5, fontWeight: 700, cursor: 'pointer' }}>→</button>
                  )}
                </div>
              ))}
            </div>

            {!! detalle.eventos?.length && ! detalle.creado && (
              <div style={{ background: 'var(--panel-2,#f8fafc)', borderRadius: 8, padding: '8px 12px', fontSize: 11.5 }}>
                <b style={{ fontSize: 11 }}>Historial</b>
                {detalle.eventos.slice(-6).map((ev) => (
                  <div key={ev.id} className="muted">{String(ev.created_at).slice(5, 16)} — {ev.estado}{ev.usuario ? ` (${ev.usuario})` : ''}{ev.nota ? ` · ${ev.nota}` : ''}</div>
                ))}
              </div>
            )}

            {/* Acciones: etiquetas con formato elegible */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', borderTop: '1px solid var(--line,#eef2f6)', paddingTop: 10 }}>
              <span style={{ display: 'inline-flex', border: '1.5px solid var(--line,#dde4ec)', borderRadius: 999, overflow: 'hidden', fontSize: 11, fontWeight: 800 }}>
                {['qr', 'barras'].map((f) => (
                  <button key={f} type="button" onClick={() => setFormatoEtiqueta(f)}
                    style={{ border: 0, cursor: 'pointer', padding: '4px 11px', background: formatoEtiqueta === f ? NAVY : 'var(--panel,#fff)', color: formatoEtiqueta === f ? '#fff' : 'var(--muted,#64748b)' }}>
                    {f === 'qr' ? '▦ QR' : '||| Barras'}
                  </button>
                ))}
              </span>
              <Button size="sm" onClick={() => imprimirEtiquetas(detalle.lote.id)}>🏷️ Imprimir etiquetas</Button>
              <Button size="sm" onClick={() => menuWa(detalle.lote)}>💬 WhatsApp</Button>
              {Number(detalle.lote.total) - Number(detalle.lote.pagado || 0) > 0 && lavCan('lav:entregar') && (
                <Button size="sm" data-accion="lav:entregar" onClick={() => cobrar(detalle.lote)}>💵 Cobrar</Button>
              )}
              <span style={{ flex: 1 }} />
              {SIGUIENTE[detalle.lote.estado] && (
                <Button size="sm" variant="primary" onClick={() => avanzar(detalle.lote)}>
                  → {ESTADOS.find((x) => x.id === SIGUIENTE[detalle.lote.estado])?.label}
                </Button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
