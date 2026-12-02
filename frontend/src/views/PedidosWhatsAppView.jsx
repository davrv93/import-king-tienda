// ═══════════════════════════════════════════════════════════════════════════
// PEDIDOS WHATSAPP — venta por WhatsApp con pago Yape (boticas).
//
// El bot arma el pedido en el chat; aquí la caja VALIDA el pago mirando la
// captura (y lo que la lectura automática extrajo), y al aceptar se crea la
// venta por el flujo real del POS y el comprobante PDF sale al WhatsApp del
// cliente. Rechazar avisa al cliente con el motivo.
// ═══════════════════════════════════════════════════════════════════════════

import '../styles/vistas/ordenes.css';
import '../styles/vistas/campanas.css';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Button, Field, intFmt, Modal, SearchableSelect, useActiveMicroApps, useDialog, useToast } from '../core/shared.jsx';
import { agruparPorCampana, claseColor, etiquetaOpcion } from '../core/campanas.js';
import CampanaPill from '../components/campanas/CampanaPill.jsx';
import FaltantesOrden from '../components/pedidos/FaltantesOrden.jsx';
import EnviosShalom, { agenciaDe } from '../components/pedidos/EnviosShalom.jsx';
import CampanaSelector from '../components/campanas/CampanaSelector.jsx';
import { usePermission } from '../core/permissions.js';
import { getActiveVertical } from '../verticals/index.js';
import { buildOrdenTicketHTML, openPrintWindow } from '../core/impresion.js';
import NavIcon from '../components/NavIcon.jsx';
import TrazasLista from '../components/TrazasLista.jsx';
import { getTicketCfg, ticketCSS, ticketPageSizeScript, MEDIA_A4 } from '../core/shared.jsx';

const soles = (v) => 'S/ ' + Number(v || 0).toFixed(2);
const ENTREGA = { delivery: 'Delivery', recojo: 'Recojo', shalom: 'Shalom' };
// Sin repartidor de por medio: se marcan entregadas desde la lista.
const entregable = (x) => x.estado === 'pagado' && ['recojo', 'shalom'].includes(x.modalidad);

// Mismo cliente con varias órdenes sin despachar (la mañana y la tarde): cada grupo
// lleva un color fijo (por su primera orden) para verlas juntas al despachar.
const COLORES_JUNTO = ['info', 'yape', 'plin', 'warning', 'success', 'primary', 'danger'];
const colorJunto = (j) => claseColor(COLORES_JUNTO[(j?.primero || 0) % COLORES_JUNTO.length]);
function agruparPorCliente(items = []) {
  const grupos = [];
  const porClave = new Map();
  for (const x of items) {
    const clave = x?.junto?.clave || `solo-${x.id}`;
    let g = porClave.get(clave);
    if (!g) { g = { clave, junto: x?.junto || null, nombre: x?.nombre, numero: x?.numero, items: [], n: 0, total: 0 }; porClave.set(clave, g); grupos.push(g); }
    g.items.push(x); g.n += 1; g.total += Number(x?.total || 0);
  }
  return grupos;
}

// wa.me con el mensaje ya escrito: el operario lo revisa y lo envía desde su WhatsApp.
function enlaceWhatsApp(o) {
  let tel = String(o?.numero || '').replace(/\D/g, '');
  if (tel.length === 9) tel = '51' + tel;
  if (tel.length < 10) return '';
  const nombre = String(o.nombre || '').trim().split(/\s+/)[0] || '';
  const cuerpo = [
    `Hola${nombre ? ' ' + nombre : ''}, te escribimos de Import King por tu orden ${o.codigo || ''} (${soles(o.total)}).`,
    o.url_orden ? `Puedes verla aquí: ${o.url_orden}` : '',
  ].filter(Boolean).join('\n');
  return `https://wa.me/${tel}?text=${encodeURIComponent(cuerpo)}`;
}
const NAVY = '#0d2340';

const ESTADOS = {
  por_validar: { label: 'Por validar', color: '#c2780a' },
  pagado:      { label: 'Pagado',      color: '#00a651' },
  rechazado:   { label: 'Rechazado',   color: '#dc2626' },
  cancelado:   { label: 'Cancelado',   color: '#64748b' },
  entregado:   { label: 'Entregado',   color: '#00a651' },
  armando:     { label: 'Armando pedido', color: '#2b7fd4' },
  modalidad:   { label: 'Eligiendo entrega', color: '#2b7fd4' },
  ubicacion:   { label: 'Falta ubicación', color: '#2b7fd4' },
  comprobante: { label: 'Eligiendo comprobante', color: '#2b7fd4' },
  doc:         { label: 'Falta documento', color: '#2b7fd4' },
  pago:        { label: 'Esperando pago', color: '#6d34b8' },
  web:         { label: 'Tienda web (sin reclamar)', color: '#0369a1' },
  pago_opcion: { label: 'Eligiendo cómo pagar', color: '#6d34b8' },
  por_recoger: { label: 'Por recoger (paga en tienda)', color: '#0d9488' },
  en_camino:   { label: 'En camino', color: '#2b7fd4' },
  vencido:     { label: 'Vencido sin pago', color: '#64748b' },
};

// Rubro con tienda web propia (perfumería): los pedidos llegan de la tienda,
// no del bot. La lista arranca en «por confirmar pago» y se llama Pedidos web.
const ES_TIENDA = () => getActiveVertical()?.id === 'perfumeria';
const ESTADOS_TIENDA = { web: { label: 'Por confirmar pago', color: '#c2780a' }, entregado: { label: 'Entregado', color: 'var(--info)' } };
const FILTROS_TIENDA = [
  ['', 'Todos', null],
  ['g_pendiente', 'Por confirmar', 'amarillo'],
  ['g_pagado', 'Pagados', 'verde'],
  ['g_entregado', 'Entregados', 'azul'],
  ['g_rechazado', 'Rechazados', 'rojo'],
  ['g_archivado', 'Archivadas', 'gris'],
];
const GRUPO_ESTADOS = {
  g_pendiente: ['web', 'por_validar'],
  g_pagado: ['pagado', 'en_camino', 'por_recoger'],
  g_entregado: ['entregado'],
  g_rechazado: ['rechazado', 'cancelado', 'vencido'],
};
// Agrupar por cliente solo junta órdenes sin despachar: en estos filtros no hay ninguna.
const FILTROS_CERRADOS = ['g_entregado', 'g_rechazado', 'g_archivado', 'rechazado'];
const PAGO = { yape: 'Yape', plin: 'Plin', transferencia: 'Transferencia', efectivo: 'Efectivo' };
// Etapa de prospección de la conversación de WhatsApp (PagoWhatsApp::ETAPAS).
const ETAPA = { nuevo: 'Nuevo', interesado: 'Interesado', cotizando: 'Cotizando', orden: 'Orden creada', pago: 'Pago por confirmar', cerrada: 'Venta cerrada', perdido: 'Perdido' };
const sinProductos = (x) => !(x?.items || []).length;

// Los dos checks a la vez: secciones por campaña y, dentro de cada una, sus clientes.
function agruparPorCampanaYCliente(items = []) {
  return agruparPorCampana(items).flatMap((c) => agruparPorCliente(c.items).map((g, i) => ({
    ...g, clave: `${c.clave}-${g.clave}`, seccion: i === 0 ? c : null,
  })));
}
function PillJunto({ j, onClick }) {
  return (
    <button type="button" className={`ord-junto-pill ${colorJunto(j)}`} onClick={onClick}
      title={`Este cliente tiene ${j.n} órdenes sin despachar (${soles(j.total)}). Toca para ver solo las suyas.`}>
      Mismo cliente · {j.n}
    </button>
  );
}

function ChipEstado({ estado }) {
  const e = (ES_TIENDA() && ESTADOS_TIENDA[estado]) || ESTADOS[estado] || { label: estado, color: '#64748b' };
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: e.color, whiteSpace: 'nowrap' }}>
      <span style={{ width: 7, height: 7, borderRadius: 999, background: e.color }} />{e.label}
    </span>
  );
}

const FILTROS = [
  ['por_validar', 'Por validar'],
  ['por_recoger', 'Por recoger'],
  ['en_curso', 'En el chat'],
  ['pagado', 'Pagados'],
  ['rechazado', 'Rechazados'],
  ['', 'Todos'],
];

export default function PedidosWhatsAppView({ toast: toastProp, currentUser }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const esTienda = ES_TIENDA();
  const filtros = esTienda ? FILTROS_TIENDA : FILTROS;
  const [filtro, setFiltro] = useState(esTienda ? '' : 'por_validar');
  // Buscador: lo que se escribe y lo que de verdad se consulta (con pausa de 300 ms).
  // El chat de WhatsApp abre esta pantalla con la orden ya buscada (Tienda → WhatsApp).
  const [busca, setBusca] = useState(() => {
    try { const v = sessionStorage.getItem('ordenes:buscar') || ''; sessionStorage.removeItem('ordenes:buscar'); return v; } catch { return ''; }
  });
  const [buscaQ, setBuscaQ] = useState(busca);
  useEffect(() => { const t = setTimeout(() => setBuscaQ(busca.trim()), 300); return () => clearTimeout(t); }, [busca]);
  // Chips del buscador: Enter fija lo escrito y se puede seguir con otro cliente o DNI.
  const [terminos, setTerminos] = useState([]);
  const hayBusqueda = !!buscaQ || terminos.length > 0;
  const fijarTermino = () => {
    const t = busca.trim();
    if (t && !terminos.includes(t)) setTerminos((prev) => [...prev, t]);
    setBusca(''); setBuscaQ('');
  };
  const teclaBusca = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); fijarTermino(); }
    if (e.key === 'Backspace' && !busca) setTerminos((prev) => prev.slice(0, -1));
  };
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  // Cuántas órdenes por página; «todas» para verlas de corrido en la tabla de alto fijo (se recuerda en este navegador).
  const [porPagina, setPorPagina] = useState(() => { try { return localStorage.getItem('ordenes:porPagina') || '25'; } catch { return '25'; } });
  const cambiarPorPagina = (v) => { setPorPagina(v); try { localStorage.setItem('ordenes:porPagina', v); } catch { /* sin almacenamiento */ } };
  const [porValidar, setPorValidar] = useState(0);
  const [conteos, setConteos] = useState({});
  const [archivadas, setArchivadas] = useState(0);
  const [loading, setLoading] = useState(true);
  const [sinTabla, setSinTabla] = useState(false);

  const [detalle, setDetalle] = useState(null);   // pedido abierto en el modal
  const [cargandoDet, setCargandoDet] = useState(false);
  const [accionando, setAccionando] = useState(false);

  const [config, setConfig] = useState(null);
  // Tienda web: comprobantes habilitados (Tienda web → Cobro) y lo que el cajero
  // elige al confirmar: tipo + documento del cliente.
  const [compsTienda, setCompsTienda] = useState(['nota']);
  // Envío por Shalom encendido en la tienda: habilita «Envíos Shalom» (rótulos y Excel).
  const [shalomOn, setShalomOn] = useState(false);
  const [enviosAbierto, setEnviosAbierto] = useState(false);
  const [emitir, setEmitir] = useState({ tipo: 'nota', doc: '', nombre: '' });
  const [ticketVista, setTicketVista] = useState(null); // orden cuyo ticket se previsualiza
  // Tamaño del ticket de la orden: media hoja A4 (impresora normal) o el de la ticketera.
  const [tamTicket, setTamTicket] = useState(tamTicketGuardado);
  const cambiarTamTicket = (t) => { setTamTicket(t); try { localStorage.setItem(CLAVE_TAM_TICKET, t); } catch { /* vale para esta sesión */ } };
  const [trackId, setTrackId] = useState(null);    // pedido con el panel de seguimiento abierto
  const [tracking, setTracking] = useState(null);
  const [confAbierta, setConfAbierta] = useState(false);
  // Editor de productos de una orden por confirmar (la que llegó por WhatsApp solo con el pago).
  const [editor, setEditor] = useState(null);       // filas [{product_id, nombre, qty, precio}]
  const [catalogo, setCatalogo] = useState([]);
  const [guardandoItems, setGuardandoItems] = useState(false);
  const [confGuardando, setConfGuardando] = useState(false);

  // Campañas de marca (app «campanas» del Hub). Sin la app instalada nada de
  // esto se monta y la pantalla queda exactamente como antes.
  const conCampanas = useActiveMicroApps(!!currentUser).includes('campanas');
  const [campanas, setCampanas] = useState([]);
  const [sinCampanaN, setSinCampanaN] = useState(null);
  const [campanaFiltro, setCampanaFiltro] = useState([]);   // [] todas · 'sin' · ids
  const [agrupar, setAgrupar] = useState(() => { try { return localStorage.getItem('ordenes:agrupar') === '1'; } catch { return false; } });
  const cambiarAgrupar = (v) => { setAgrupar(v); try { localStorage.setItem('ordenes:agrupar', v ? '1' : '0'); } catch { /* sin almacenamiento */ } };
  const cargarCampanas = useCallback(async () => {
    try { const r = await apiFetch('/botica/campanas'); setCampanas(asArray(r?.items)); setSinCampanaN(r?.sin_campana ?? null); }
    catch { setCampanas([]); }
  }, []);
  useEffect(() => { if (conCampanas) cargarCampanas(); }, [conCampanas, cargarCampanas]);
  // Agrupar por cliente: solo los clientes con más de una orden sin despachar, juntas.
  const [juntos, setJuntos] = useState(() => { try { return localStorage.getItem('ordenes:porCliente') === '1'; } catch { return false; } });
  const cambiarJuntos = (v) => { setJuntos(v); try { localStorage.setItem('ordenes:porCliente', v ? '1' : '0'); } catch { /* sin almacenamiento */ } };
  const [juntosN, setJuntosN] = useState(0);
  // «Mismo cliente · N» abre solo a ese cliente; la casilla sigue mostrando a todos.
  const [clienteSel, setClienteSel] = useState(null);
  const agrupable = !FILTROS_CERRADOS.includes(filtro) || hayBusqueda;
  const verGrupos = !!clienteSel || (juntos && agrupable);
  // Órdenes del grupo que NO entran en «Entregar juntas»: de entrada entran todas.
  const [apartadas, setApartadas] = useState(() => new Set());
  const apartar = (id, marcada) => setApartadas((prev) => {
    const s = new Set(prev);
    if (marcada) s.delete(id); else s.add(id);
    return s;
  });
  const marcadas = (g) => g.items.filter((x) => entregable(x) && !apartadas.has(x.id));
  const porCampana = conCampanas && agrupar;
  const grupos = useMemo(() => {
    if (verGrupos) return porCampana ? agruparPorCampanaYCliente(items) : agruparPorCliente(items);
    return porCampana ? agruparPorCampana(items) : null;
  }, [verGrupos, porCampana, items]);
  const seccionDe = (g) => (verGrupos ? g.seccion : g);

  const cargar = useCallback(async (pagina = 1) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(pagina), per_page: porPagina === 'todas' ? '2000' : porPagina });
      if (verGrupos) qs.set('juntos', '1');
      if (clienteSel) qs.set('cliente', clienteSel);
      else if (filtro && !hayBusqueda) qs.set('estado', filtro);
      if (buscaQ) qs.set('q', buscaQ);
      terminos.forEach((t) => qs.append('terminos[]', t));
      if (conCampanas) {
        if (campanaFiltro.includes('sin')) qs.set('sin_campana', '1');
        const ids = campanaFiltro.filter((c) => c !== 'sin');
        if (ids.length) qs.set('campana_ids', ids.join(','));
        if (agrupar) qs.set('agrupar', 'campana');
      }
      const r = await apiFetch(`/botica/wa-pedidos?${qs}`);
      setItems(asArray(r?.items)); setTotal(r?.total || 0);
      setPage(r?.page || 1); setLastPage(r?.last_page || 1);
      setPorValidar(r?.por_validar || 0);
      setConteos(r?.conteos || {});
      setArchivadas(Number(r?.archivados || 0));
      setJuntosN(Number(r?.juntos || 0));
      setSinTabla(!!r?.sin_tabla);
    } catch (e) { aviso(e.message || 'No se pudo cargar los pedidos.', 'danger'); }
    finally { setLoading(false); }
  }, [filtro, buscaQ, terminos, hayBusqueda, aviso, conCampanas, campanaFiltro, agrupar, porPagina, verGrupos, clienteSel]);

  useEffect(() => { cargar(1); }, [cargar]);

  // El «timbre» del módulo: refresco suave para que un pedido nuevo aparezca
  // sin que nadie tenga que estar dándole a Actualizar.
  useEffect(() => {
    const t = setInterval(() => { cargar(page); }, 60000);
    return () => clearInterval(t);
  }, [cargar, page]);

  useEffect(() => {
    apiFetch('/botica/wa-pedidos/config').then(setConfig).catch(() => {});
    if (ES_TIENDA()) apiFetch('/botica/vitrina/config').then((r) => {
      setCompsTienda(r?.config?.comprobantes?.length ? r.config.comprobantes : ['nota']);
      setShalomOn(!!r?.config?.shalom);
    }).catch(() => {});
  }, []);

  const abrirDetalle = async (id) => {
    setCargandoDet(true); setDetalle({ id });
    try {
      const d = await apiFetch(`/botica/wa-pedidos/${id}`);
      setDetalle(d);
      setEmitir({ tipo: d.comprobante_tipo && compsTienda.includes(d.comprobante_tipo) ? d.comprobante_tipo : compsTienda[0], doc: d.doc_cliente || '', nombre: d.nombre || '' });
    }
    catch (e) { aviso(e.message || 'No se pudo abrir el pedido.', 'danger'); setDetalle(null); }
    finally { setCargandoDet(false); }
  };

  const waCan = usePermission(currentUser).can;
  const aceptar = async () => {
    if (! waCan('wa:validar')) { aviso('Tu rol no puede aceptar pedidos (wa:validar).', 'warning'); return; }
    const p = detalle;
    if (sinProductos(p)) { aviso('Carga los productos de la orden antes de confirmar el pago.', 'warning'); abrirEditor(); return; }
    if (p.estado === 'web') {
      const doc = String(emitir.doc || '').replace(/\D/g, '');
      if (emitir.tipo === 'factura' && doc.length !== 11) { aviso('La factura necesita el RUC del cliente (11 dígitos).', 'warning'); return; }
      if (emitir.tipo === 'boleta' && Number(p.total) >= 700 && ![8, 11].includes(doc.length)) { aviso('Boleta desde S/ 700: SUNAT pide el DNI del cliente.', 'warning'); return; }
    }
    const cuadra = p.yape_monto != null && Math.abs(p.yape_monto - p.total) < 0.1;
    const ok = await dialog.confirm({
      title: '¿Confirmar el pago y registrar la venta?',
      text: p.estado === 'web'
        ? `Se emitirá ${etiquetaComprobante(emitir.tipo)}${emitir.doc ? ` (${emitir.tipo === 'factura' ? 'RUC' : 'DNI'} ${emitir.doc})` : ''} por ${soles(p.total)} con pago ${PAGO[p.pago_metodo] || 'Yape'}. Confírmalo solo si ya ves el dinero en tu cuenta o en caja.`
        : `Se creará la venta (${etiquetaComprobante(p.comprobante_tipo)}) por ${soles(p.total)} con pago Yape y el comprobante saldrá al WhatsApp del cliente.${cuadra ? '' : ' Ojo: el monto de la captura no cuadra con el pedido.'}`,
    });
    if (!ok) return;
    setAccionando(true);
    try {
      const r = await apiFetch(`/botica/wa-pedidos/${p.id}/validar`, { method: 'POST', body: p.estado === 'web'
        ? { accion: 'aceptar', comprobante_tipo: emitir.tipo, doc_cliente: emitir.doc, cliente_nombre: emitir.nombre }
        : { accion: 'aceptar' } });
      const comp = r?.comprobante;
      const desp = r?.despacho;
      let msj = comp?.ok ? `Venta registrada y comprobante enviado al +${p.numero}.`
        : `Venta registrada. ${comp?.message || 'El comprobante no se pudo enviar; reenvíalo desde Ventas.'}`;
      if (desp?.auto) msj += ` Repartidor asignado solo: ${desp.repartidor}.`;
      else if (desp && !desp.auto) msj += ` ${desp.motivo}`;
      aviso(msj, comp?.ok ? 'success' : 'warning');
      setDetalle(null); cargar(page);
      if (desp?.auto) setTrackId(p.id);
    } catch (e) { aviso(e.message || 'No se pudo aceptar el pedido.', 'danger'); }
    finally { setAccionando(false); }
  };

  const abrirEditor = async () => {
    const p = detalle;
    setEditor((p.items || []).length
      ? p.items.map((it) => ({ product_id: it.product_id, nombre: it.nombre, qty: it.qty, precio: it.precio }))
      : [{ product_id: null, nombre: '', qty: 1, precio: '' }]);
    if (!catalogo.length) {
      try { setCatalogo(asArray(await apiFetch('/products')).filter((x) => x.is_active !== false)); }
      catch (e) { aviso(e.message || 'No se pudo cargar el catálogo.', 'danger'); }
    }
  };
  const filaEditor = (i, cambios) => setEditor((f) => f.map((r, j) => (j === i ? { ...r, ...cambios } : r)));
  const totalEditor = (editor || []).reduce((t, r) => t + (Number(r.qty) || 0) * (Number(r.precio) || 0), 0);
  const guardarItems = async () => {
    const filas = (editor || []).filter((r) => r.product_id && Number(r.qty) > 0);
    if (!filas.length) { aviso('Elige al menos un producto con su cantidad.', 'warning'); return; }
    setGuardandoItems(true);
    try {
      const r = await apiFetch(`/botica/wa-pedidos/${detalle.id}/items`, { method: 'POST', body: {
        items: filas.map((f) => ({ product_id: f.product_id, qty: Number(f.qty), precio: f.precio === '' ? undefined : Number(f.precio) })),
      } });
      // La respuesta trae la orden sin la captura ni los pagos: se conservan los del detalle.
      setDetalle((d) => ({ ...d, ...r, captura: d.captura, pagos: d.pagos, conversacion: d.conversacion }));
      setEditor(null);
      aviso(`Productos de la orden ${detalle.codigo} guardados: total ${soles(r.total)}.`, 'success');
      cargar(page);
    } catch (e) { aviso(e.message || 'No se pudieron guardar los productos.', 'danger'); }
    finally { setGuardandoItems(false); }
  };

  const rechazar = async () => {
    if (! waCan('wa:rechazar')) { aviso('Tu rol no puede rechazar pedidos (wa:rechazar).', 'warning'); return; }
    const motivo = await dialog.prompt({
      title: esTienda ? `Anular la orden ${detalle?.codigo || ''}` : 'Rechazar el pedido',
      label: esTienda ? 'Motivo (queda en la orden; el cliente lo ve en su página de seguimiento)' : 'Motivo (el cliente lo verá en su WhatsApp)',
      placeholder: 'No se encontró el pago con ese monto…',
    });
    if (motivo === null) return;
    setAccionando(true);
    try {
      await apiFetch(`/botica/wa-pedidos/${detalle.id}/validar`, { method: 'POST', body: { accion: 'rechazar', motivo } });
      aviso('Pedido rechazado; el cliente fue avisado.', 'success');
      setDetalle(null); cargar(page);
    } catch (e) { aviso(e.message || 'No se pudo rechazar.', 'danger'); }
    finally { setAccionando(false); }
  };

  // Archivar: saca de la lista una orden CERRADA (no cambia su estado, su venta ni lo que ve
  // el cliente). Se ven en «Archivadas» y se restauran desde ahí.
  // Solo lo que ya no es venta (una archivada nunca cuenta en ventas): rechazadas, anuladas, vencidas.
  const archivable = (x) => ['rechazado', 'cancelado', 'vencido'].includes(x.estado);
  const archivarOrden = async (x, archivar = true) => {
    if (! waCan('wa:validar')) { aviso('Tu rol no puede archivar órdenes (wa:validar).', 'warning'); return; }
    try {
      await apiFetch(`/botica/wa-pedidos/${x.id}/archivar`, { method: 'POST', body: { archivar } });
      aviso(archivar ? `Orden ${x.codigo} archivada.` : `Orden ${x.codigo} restaurada a la lista.`, 'success');
      if (detalle?.id === x.id) setDetalle(null);
      cargar(page);
    } catch (e) { aviso(e.message || 'No se pudo archivar.', 'danger'); }
  };

  // Anular desde la lista: por confirmar = rechazar; pagada = anula también su nota de venta.
  const anulable = (x) => ['web', 'por_validar', 'pagado', 'por_recoger', 'en_camino', 'entregado'].includes(x.estado);
  const anularOrden = async (x) => {
    if (! waCan('wa:rechazar')) { aviso('Tu rol no puede anular órdenes (wa:rechazar).', 'warning'); return; }
    const conVenta = !!x.comprobante_numero;
    const motivo = await dialog.prompt({
      title: `Anular la orden ${x.codigo || ''}`,
      text: conVenta
        ? `También se anula la ${x.comprobante_numero} y los perfumes vuelven al stock. No se puede deshacer.`
        : 'La orden pasa a anulada y el cliente ve el motivo en su página de seguimiento.',
      label: 'Motivo',
      placeholder: conVenta ? 'El cliente desistió de la compra…' : 'No se encontró el pago con ese monto…',
      confirmText: 'Anular', danger: true,
    });
    if (motivo === null) return;
    try {
      const r = await apiFetch(`/botica/wa-pedidos/${x.id}/anular`, { method: 'POST', body: { motivo } });
      aviso(r?.venta_anulada ? `Orden ${x.codigo} anulada junto con la ${r.venta_anulada}.` : `Orden ${x.codigo} anulada.`, 'success');
      if (detalle?.id === x.id) setDetalle(null);
      cargar(page);
    } catch (e) { aviso(e.message || 'No se pudo anular.', 'danger'); }
  };

  // Orden sin venta (pendiente, anulada, vencida o de prueba): se borra del todo.
  // Con comprobante emitido el backend se niega: primero se anula la venta.
  const eliminar = async () => {
    if (! waCan('wa:validar')) { aviso('Tu rol no puede eliminar órdenes (wa:validar).', 'warning'); return; }
    const ok = await dialog.confirm({
      title: `¿Eliminar la orden ${detalle?.codigo || ''}?`,
      text: 'Se borra la orden y su voucher. El cliente ya no podrá verla y no se puede deshacer.',
      danger: true, confirmText: 'Eliminar',
    });
    if (! ok) return;
    setAccionando(true);
    try {
      await apiFetch(`/botica/wa-pedidos/${detalle.id}`, { method: 'DELETE' });
      aviso(`Orden ${detalle.codigo || ''} eliminada.`, 'success');
      setDetalle(null); cargar(page);
    } catch (e) { aviso(e.message || 'No se pudo eliminar.', 'danger'); }
    finally { setAccionando(false); }
  };

  // ── Fase 2: despacho y seguimiento ──
  const despachar = async (pedido) => {
    if (! waCan('wa:despachar')) { aviso('Tu rol no puede despachar (wa:despachar).', 'warning'); return; }
    const numero = await dialog.prompt({
      title: `Enviar delivery — ${pedido.codigo || `WA-${pedido.id}`}`,
      label: 'WhatsApp del repartidor (9 dígitos o con 51)',
      placeholder: '999888777',
    });
    if (numero === null || !numero.trim()) return;
    try {
      await apiFetch(`/botica/wa-pedidos/${pedido.id}/despachar`, { method: 'POST', body: { numero } });
      aviso('Delivery en camino: el repartidor recibió la entrega y la petición de ubicación.', 'success');
      setDetalle(null); cargar(page); setTrackId(pedido.id);
    } catch (e) { aviso(e.message || 'No se pudo despachar.', 'danger'); }
  };

  const cobrar = async (pedido) => {
    if (! waCan('wa:cobrar')) { aviso('Tu rol no puede cobrar pedidos (wa:cobrar).', 'warning'); return; }
    const metodo = await dialog.prompt({
      title: `Cobrar y entregar — ${pedido.codigo || `WA-${pedido.id}`} · ${soles(pedido.total)}`,
      label: 'Método de pago: efectivo, yape, plin, tarjeta o transferencia',
      placeholder: 'efectivo',
    });
    if (metodo === null) return;
    try {
      const r = await apiFetch(`/botica/wa-pedidos/${pedido.id}/cobrar`, { method: 'POST', body: { metodo: metodo.trim() || 'efectivo' } });
      aviso(r?.comprobante?.ok
        ? 'Cobrado y entregado; el comprobante salió al WhatsApp del cliente.'
        : `Cobrado y entregado. ${r?.comprobante?.message || ''}`, 'success');
      setDetalle(null); cargar(page);
    } catch (e) { aviso(e.message || 'No se pudo cobrar.', 'danger'); }
  };

  const marcarEntregado = async (id) => {
    const ok = await dialog.confirm({ title: '¿Marcar como entregado?', text: 'El cliente recibirá la confirmación por WhatsApp.' });
    if (!ok) return;
    try {
      await apiFetch(`/botica/wa-pedidos/${id}/entregado`, { method: 'POST', body: {} });
      aviso('Pedido entregado.', 'success');
      setTrackId(null); setDetalle(null); cargar(page);
    } catch (e) { aviso(e.message || 'No se pudo marcar.', 'danger'); }
  };

  // Deshace «entregado» (se marcó por error o el paquete no salió): vuelve a «Pagado», sin WhatsApp.
  const marcarNoEntregado = async (id) => {
    const ok = await dialog.confirm({ title: '¿Marcar como no entregado?', text: 'La orden vuelve a «Pagado» y a la lista por despachar. No se le avisa al cliente.' });
    if (!ok) return;
    try {
      await apiFetch(`/botica/wa-pedidos/${id}/no-entregado`, { method: 'POST', body: {} });
      aviso('La orden volvió a «Pagado».', 'success');
      setDetalle(null); cargar(page);
    } catch (e) { aviso(e.message || 'No se pudo deshacer la entrega.', 'danger'); }
  };

  const entregarJuntas = async (g) => {
    const lista = marcadas(g);
    const ok = await dialog.confirm({
      title: `¿Entregar ${lista.length} ${lista.length === 1 ? 'orden' : 'órdenes'} de ${g.nombre || 'este cliente'}?`,
      text: 'El cliente recibirá una confirmación por WhatsApp por cada orden.',
    });
    if (!ok) return;
    let hechas = 0;
    for (const x of lista) {
      try {
        await apiFetch(`/botica/wa-pedidos/${x.id}/entregado`, { method: 'POST', body: {} });
        hechas += 1;
      } catch { /* la que falla se queda en la lista */ }
    }
    aviso(hechas === lista.length ? `${intFmt(hechas)} entregadas.` : `Se entregaron ${intFmt(hechas)} de ${intFmt(lista.length)}. Revisa las que siguen en la lista.`, hechas === lista.length ? 'success' : 'warning');
    cargar(page);
  };

  const avisarEta = async (id) => {
    try {
      const r = await apiFetch(`/botica/wa-pedidos/${id}/avisar-eta`, { method: 'POST', body: {} });
      aviso(`Cliente avisado: ~${r?.eta?.min} min.`, 'success');
    } catch (e) { aviso(e.message || 'No se pudo avisar.', 'danger'); }
  };

  // El monitoreo: el panel refresca posiciones, ruta y ETA cada 12 segundos.
  useEffect(() => {
    if (!trackId) { setTracking(null); return undefined; }
    let vivo = true;
    const tirar = () => apiFetch(`/botica/wa-pedidos/${trackId}/tracking`)
      .then((r) => { if (vivo) setTracking(r); })
      .catch(() => {});
    tirar();
    const t = setInterval(tirar, 12000);
    return () => { vivo = false; clearInterval(t); };
  }, [trackId]);

  // Cambiar la campaña de UNA orden desde el detalle (la masiva vive en Campañas).
  const cambiarCampana = async (valor) => {
    if (! waCan('wa:validar')) { aviso('Tu rol no puede cambiar la campaña (wa:validar).', 'warning'); return; }
    try {
      const r = await apiFetch(`/botica/wa-pedidos/${detalle.id}/campana`, { method: 'POST', body: { campana_id: valor === '' ? null : Number(valor) } });
      setDetalle((d) => ({ ...d, campana: r?.campana || null }));
      aviso(r?.campana ? `Orden ${detalle.codigo} pasada a «${r.campana.nombre}».` : `Orden ${detalle.codigo} sin campaña.`, 'success');
      cargar(page); cargarCampanas();
    } catch (e) { aviso(e.message || 'No se pudo cambiar la campaña.', 'danger'); }
  };

  const guardarConfig = async (cambios) => {
    setConfGuardando(true);
    try {
      setConfig(await apiFetch('/botica/wa-pedidos/config', { method: 'POST', body: cambios }));
      aviso('Configuración guardada.', 'success');
    } catch (e) { aviso(e.message || 'No se pudo guardar.', 'danger'); }
    finally { setConfGuardando(false); }
  };

  const p = detalle;
  const cuadra = p && p.yape_monto != null && p.total != null ? Math.abs(p.yape_monto - p.total) < 0.1 : null;

  // Semáforo de la orden: amarillo = falta validar, verde = pagada (por entregar),
  // azul = entregada (cerrada), rojo = rechazada/anulada/vencida.
  const semaforo = (x) => (['rechazado', 'cancelado', 'vencido'].includes(x.estado) ? 'rojo'
    : x.estado === 'entregado' ? 'azul'
    : ['pagado', 'en_camino', 'por_recoger'].includes(x.estado) ? 'verde' : 'amarillo');
  const tituloSemaforo = { rojo: 'Rechazada o anulada', amarillo: 'Falta validar el pago', verde: 'Pagada, falta entregar', azul: 'Entregada' };
  const punto = (x) => { const c = semaforo(x); return <span className={`ord-punto ${c}`} title={tituloSemaforo[c]} aria-label={tituloSemaforo[c]} />; };
  const esPendiente = (x) => x.estado === 'por_validar' || (esTienda && x.estado === 'web');
  const comprobanteDe = (x) => (x.comprobante_numero
    ? <strong className="ord-mono">{x.comprobante_numero}</strong>
    : refTumisoft(x.nota)
      ? <span className="ord-mono">{refTumisoft(x.nota)} <span className="muted">(Tumisoft)</span></span>
      : <span className="muted">{['cancelado', 'rechazado', 'vencido'].includes(x.estado) ? '—' : etiquetaComprobante(x.comprobante_tipo) ? `${etiquetaComprobante(x.comprobante_tipo)} · pendiente` : '—'}</span>);
  // Tabla: botones de solo ícono con su tooltip (title + aria-label).
  const icono = (name, label, onClick, primario = false, peligro = false) => (
    <button type="button" className={`ord-ico${primario ? ' primario' : ''}${peligro ? ' peligro' : ''}`} onClick={onClick} title={label} aria-label={label}>
      <NavIcon name={name} size={17} />
    </button>
  );
  const accionesIcono = (x) => (
    <>
      {esTienda && icono('printer', 'Ver ticket de la orden', () => setTicketVista(x))}
      {esPendiente(x)
        ? icono('wallet', 'Confirmar pago y emitir comprobante', () => abrirDetalle(x.id), true)
        : icono('search', 'Ver detalle', () => abrirDetalle(x.id))}
      {x.estado === 'pagado' && x.modalidad === 'delivery' && icono('bike', 'Enviar delivery', () => despachar(x), true)}
      {entregable(x) && icono('check', x.modalidad === 'shalom' ? 'Marcar como entregado' : 'Marcar como recogido', () => marcarEntregado(x.id), true)}
      {x.estado === 'por_recoger' && icono('banknote', 'Cobrar y entregar', () => cobrar(x), true)}
      {x.estado === 'en_camino' && icono('route', 'Ver seguimiento', () => setTrackId(x.id), true)}
      {esTienda && anulable(x) && icono('ban', 'Anular orden', () => anularOrden(x), false, true)}
      {esTienda && !x.archivado && archivable(x) && icono('archive', 'Archivar (sale de la lista)', () => archivarOrden(x))}
      {esTienda && x.archivado && icono('restore', 'Restaurar a la lista', () => archivarOrden(x, false))}
      {x.estado === 'entregado' && !x.archivado && icono('undo', 'Marcar como no entregado (vuelve a «Pagado»)', () => marcarNoEntregado(x.id))}
    </>
  );
  const acciones = (x) => (
    <>
      {esTienda && <Button size="sm" onClick={() => setTicketVista(x)} title="Ver el ticket de la orden">Ticket</Button>}
      <Button size="sm" variant={esPendiente(x) ? 'primary' : undefined} onClick={() => abrirDetalle(x.id)}>
        {esPendiente(x) ? 'Confirmar pago' : 'Ver'}
      </Button>
      {x.estado === 'pagado' && x.modalidad === 'delivery' && <Button size="sm" variant="primary" onClick={() => despachar(x)}>Enviar delivery</Button>}
      {entregable(x) && <Button size="sm" variant="primary" onClick={() => marcarEntregado(x.id)}>{x.modalidad === 'shalom' ? 'Entregado' : 'Recogido'}</Button>}
      {x.estado === 'entregado' && !x.archivado && <Button size="sm" onClick={() => marcarNoEntregado(x.id)} title="Vuelve a «Pagado»"><NavIcon name="undo" size={15} /> No entregado</Button>}
      {x.estado === 'por_recoger' && <Button size="sm" variant="primary" onClick={() => cobrar(x)}>Cobrar y entregar</Button>}
      {x.estado === 'en_camino' && <Button size="sm" variant="primary" onClick={() => setTrackId(x.id)}>Seguimiento</Button>}
      {esTienda && anulable(x) && <Button size="sm" variant="danger" onClick={() => anularOrden(x)} title="Anular orden" aria-label="Anular orden"><NavIcon name="ban" size={15} /></Button>}
      {esTienda && !x.archivado && archivable(x) && <Button size="sm" onClick={() => archivarOrden(x)} title="Archivar (sale de la lista)" aria-label="Archivar"><NavIcon name="archive" size={15} /> Archivar</Button>}
      {esTienda && x.archivado && <Button size="sm" onClick={() => archivarOrden(x, false)} title="Restaurar a la lista" aria-label="Restaurar"><NavIcon name="restore" size={15} /> Restaurar</Button>}
    </>
  );

  return (
    <section className="panel span-12">
      {dialogEl}
      {esTienda && <EnviosShalom open={enviosAbierto} onClose={() => setEnviosAbierto(false)} aviso={aviso} dialog={dialog} onCambio={() => cargar(page)} />}
      <Modal open={!!ticketVista} width="sm" title={ticketVista ? `Ticket ${ticketVista.codigo || ''}` : ''}
        onClose={() => setTicketVista(null)}
        footer={<div className="ord-ticket-pie">
          <label className="ord-ticket-tam">Tamaño
            <select value={tamTicket} onChange={(e) => cambiarTamTicket(e.target.value)} aria-label="Tamaño del ticket">
              <option value={MEDIA_A4}>Media hoja A4</option>
              <option value="ticketera">Ticketera</option>
            </select>
          </label>
          <Button onClick={() => setTicketVista(null)}>Cerrar</Button>
          <Button variant="primary" onClick={() => ticketVista && imprimirOrden(ticketVista, tamTicket)}><NavIcon name="printer" size={16} /> Imprimir</Button>
        </div>}>
        {ticketVista && (
          <iframe className="ord-ticket-vista" title={`Ticket ${ticketVista.codigo || ''}`} srcDoc={documentoVistaPrevia(ticketVista, tamTicket)}
            key={tamTicket} style={tamTicket === MEDIA_A4 ? { width: 794, maxWidth: 'none', maxHeight: 'none', transformOrigin: '0 0' } : undefined}
            onLoad={(e) => {
              const f = e.currentTarget;
              try {
                const alto = f.contentDocument.documentElement.scrollHeight + 4;
                f.style.height = `${alto}px`;
                if (tamTicket === MEDIA_A4) {
                  // 794 px = 210 mm: se encoge la hoja al ancho del modal sin tocar su maqueta.
                  const k = Math.min(1, (f.parentElement?.clientWidth || 794) / 794);
                  f.style.transform = `scale(${k})`;
                  f.style.marginBottom = `${-alto * (1 - k)}px`;
                }
              } catch { /* sin acceso */ }
            }} />
        )}
      </Modal>

      {/* ── Cabecera ── */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <h2 style={{ borderLeft: `4px solid ${NAVY}`, paddingLeft: 9, margin: 0, fontSize: 18 }}>{esTienda ? 'Órdenes' : 'Pedidos WhatsApp'}</h2>
          <p className="muted" style={{ margin: '3px 0 0 13px', fontSize: 12.5 }}>
            {esTienda
              ? 'Cada compra de la tienda llega con su número de orden. Confirma el pago y se emite la nota de venta, boleta o factura que pidió el cliente.'
              : 'El bot arma el pedido y recibe el Yape; aquí confirmas que el dinero llegó y sale el comprobante.'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {!esTienda && <Button size="sm" onClick={() => setConfAbierta(true)}>Configuración</Button>}
          {esTienda && shalomOn && (
            <Button size="sm" onClick={() => setEnviosAbierto(true)} title="Rótulos y Excel de las órdenes pagadas que salen por Shalom">
              <NavIcon name="printer" size={15} /> Envíos Shalom
            </Button>
          )}
          <Button size="sm" onClick={() => cargar(page)} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
        </div>
      </div>

      {config && !config.enabled && !esTienda && (
        <div style={{ border: '1.5px solid #c2780a', background: 'rgba(224,161,9,.07)', borderRadius: 10, padding: '10px 14px', marginBottom: 12, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12.5 }}><strong>El canal está apagado:</strong> los clientes aún no reciben el menú de pedidos.</span>
          <span style={{ flex: 1 }} />
          <Button size="sm" variant="primary" onClick={() => guardarConfig({ enabled: true })} disabled={confGuardando || !config.yape}>
            {config.yape ? 'Encender' : 'Configura el Yape primero'}
          </Button>
        </div>
      )}
      {sinTabla && (
        <div style={{ border: '1.5px solid #dc2626', background: 'rgba(220,38,38,.06)', borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontSize: 12.5 }}>
          El módulo aún no está instalado en esta instancia (falta la migración de la tabla de pedidos).
        </div>
      )}

      {/* ── Filtros: una fila compacta (se desliza en el teléfono) + buscador ── */}
      <div className={`ord-barra${esTienda ? ' seg' : ''}`}>
        <div className="ord-chips" role="tablist" aria-label="Filtrar por estado">
          {filtros.map(([k, label, color]) => {
            const suma = (estados) => estados.reduce((a, e) => a + Number(conteos[e] || 0), 0);
            const n = !k ? Object.values(conteos).reduce((a, v) => a + Number(v || 0), 0)
              : k === 'g_archivado' ? archivadas
              : GRUPO_ESTADOS[k] ? suma(GRUPO_ESTADOS[k]) : Number(conteos[k] || 0);
            return (
              <button key={k || 'todos'} type="button" role="tab" aria-selected={filtro === k && !hayBusqueda}
                className={`ord-chip ${filtro === k && !hayBusqueda ? 'on' : ''}`} onClick={() => { setFiltro(k); setBusca(''); setTerminos([]); setClienteSel(null); }}>
                {color && <span className={`ord-punto ${color}`} aria-hidden="true" />}
                {label}<span className="ord-n">{intFmt(n)}</span>
              </button>
            );
          })}
        </div>
        <div className="ord-busca">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8"/><path d="M15.5 15.5 21 21" stroke="currentColor" strokeWidth="1.8"/></svg>
          <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} onKeyDown={teclaBusca}
            placeholder="Cliente, DNI, orden… Enter para agregar otro" aria-label="Buscar órdenes" />
          <span className="ord-cuenta">{intFmt(total)}{hayBusqueda ? ' · todos los estados' : ''}</span>
        </div>
        {terminos.length > 0 && (
          <div className="ord-terminos" role="group" aria-label="Búsquedas activas">
            {terminos.map((t) => (
              <span key={t} className="ord-termino">
                {t}
                <button type="button" aria-label={`Quitar ${t}`} onClick={() => setTerminos((prev) => prev.filter((x) => x !== t))}>×</button>
              </span>
            ))}
            {terminos.length > 1 && <button type="button" className="ord-terminos-limpiar" onClick={() => setTerminos([])}>Quitar todos</button>}
          </div>
        )}
      </div>
      {conCampanas && (
        <CampanaSelector campanas={campanas} value={campanaFiltro} onChange={setCampanaFiltro}
          agrupar={agrupar} onAgrupar={cambiarAgrupar} sinCampana={sinCampanaN} />
      )}
      <div className="ord-agrupar-cliente">
        <label className="cmp-agrupar" title="Clientes con más de una orden sin despachar (mismo DNI): se ven juntas, con un color por cliente, para despacharlas en un solo paquete">
          <input type="checkbox" checked={juntos && agrupable} disabled={!agrupable} onChange={(e) => cambiarJuntos(e.target.checked)} />
          Agrupar por cliente
        </label>
        {clienteSel && <Button size="sm" onClick={() => setClienteSel(null)}>‹ Ver todos los clientes</Button>}
        <span className="muted">{!agrupable ? 'Solo aplica a órdenes sin despachar' : juntosN === 0 ? 'Ningún cliente con varias órdenes por despachar' : `${intFmt(juntosN)} ${juntosN === 1 ? 'cliente' : 'clientes'} con varias órdenes por despachar`}</span>
      </div>

      {/* ── Lista ── */}
      {loading ? (
        <p className="muted" style={{ padding: 18 }}>Cargando pedidos…</p>
      ) : items.length === 0 ? (
        <div style={{ border: '1px dashed var(--line,#dde4ec)', borderRadius: 12, padding: '26px 20px', textAlign: 'center' }}>
          <strong style={{ fontSize: 13.5 }}>{filtro === 'por_validar' || filtro === 'web' ? 'Nada por confirmar' : 'Sin pedidos en este filtro'}</strong>
          <p className="muted" style={{ margin: '6px 0 0', fontSize: 12.5 }}>
            {esTienda ? 'Cuando un cliente confirme una compra en la tienda web, aparece aquí con su número de orden.' : config?.enabled
              ? 'Cuando un cliente mande la captura de su Yape, el pedido aparecerá aquí y te llegará el aviso por WhatsApp.'
              : 'Enciende el canal en Configuración para que los clientes puedan pedir por WhatsApp.'}
          </p>
        </div>
      ) : (
        <>
        <div className="ord-tabla">
          <table className="std-table" style={{ minWidth: 780 }}>
            <thead>
              <tr>
                <th>Pedido</th><th>Cliente</th><th>Productos</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th>Entrega</th>{esTienda && <th>Pago</th>}<th>Comprobante</th><th>Estado</th><th style={{ width: 120 }}><span className="sr-only">Acciones</span></th>
              </tr>
            </thead>
            <tbody>
              {(grupos || [{ items }]).map((g, gi) => (
                <React.Fragment key={g.clave || gi}>
              {grupos && seccionDe(g) && (
                <tr className="cmp-grupo">
                  <td colSpan={esTienda ? 9 : 8}>
                    <div className="cmp-grupo-cab">
                      {seccionDe(g).campana ? <CampanaPill campana={seccionDe(g).campana} grande /> : <strong>Sin campaña</strong>}
                      <span className="muted">{intFmt(seccionDe(g).n)} {seccionDe(g).n === 1 ? 'orden' : 'órdenes'} en esta página</span>
                      <span className="cmp-sub">{soles(seccionDe(g).total)}</span>
                    </div>
                  </td>
                </tr>
              )}
              {grupos && verGrupos && (
                <tr className={`cmp-grupo ord-junto-cab ${colorJunto(g.junto)}`}>
                  <td colSpan={esTienda ? 9 : 8}>
                    <div className="cmp-grupo-cab">
                      <span className="ord-junto-muestra" aria-hidden="true" />
                      <strong>{g.nombre || 'Sin nombre'}</strong><span className="muted">{g.junto?.dni ? `DNI ${g.junto.dni}` : `+${g.numero}`}</span>
                      <span className="muted">{intFmt(g.n)} órdenes sin despachar · un solo paquete</span>
                      <span className="cmp-sub">{soles(g.total)}</span>
                      {marcadas(g).length > 0 && <Button size="sm" variant="primary" onClick={() => entregarJuntas(g)}>Entregar {intFmt(marcadas(g).length)} juntas</Button>}
                    </div>
                  </td>
                </tr>
              )}
              {g.items.map((x) => (
                <tr key={x.id} className={x.junto ? `ord-junto ${colorJunto(x.junto)}` : undefined}
                  style={x.estado === 'por_validar' || (esTienda && x.estado === 'web') ? { background: 'var(--warning-bg)' } : undefined}>
                  <td>
                    <strong style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 8 }}>{esTienda && punto(x)}{x.codigo}</strong>
                    <div className="muted" style={{ fontSize: 11 }}>{(x.creado_at || '').slice(0, 16).replace('T', ' ')}{x.origen === 'whatsapp' && <span className="ord-origen-wa" title="Llegó por WhatsApp">WhatsApp</span>}</div>
                    {conCampanas && !porCampana && x.campana && <div style={{ marginTop: 3 }}><CampanaPill campana={x.campana} /></div>}
                  </td>
                  <td>
                    {x.nombre || <span className="muted">Sin nombre</span>}
                    <div className="muted" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>+{x.numero}</div>
                    {x.junto && !verGrupos && <PillJunto j={x.junto} onClick={() => setClienteSel(x.junto.clave)} />}
                    <FaltantesOrden faltantes={x.faltantes} />
                    {verGrupos && entregable(x) && (
                      <label className="cmp-agrupar"><input type="checkbox" checked={!apartadas.has(x.id)} onChange={(e) => apartar(x.id, e.target.checked)} /> Entregar junto</label>
                    )}
                  </td>
                  <td style={{ fontVariantNumeric: 'tabular-nums' }}>{sinProductos(x) && esPendiente(x) ? <span className="ord-faltan">Faltan</span> : intFmt((x.items || []).length)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{x.total != null ? soles(x.total) : '—'}</td>
                  <td>{ENTREGA[x.modalidad] || <span className="muted">—</span>}
                    {x.modalidad === 'shalom' && agenciaDe(x).nombre && <div className="muted" title={x.direccion_texto}>{agenciaDe(x).nombre}</div>}
                  </td>
                  {esTienda && <td>{PAGO[x.pago_metodo] || <span className="muted">—</span>}</td>}
                  <td>{comprobanteDe(x)}</td>
                  <td><ChipEstado estado={x.estado} /></td>
                  <td><div className="ord-icos">{accionesIcono(x)}</div></td>
                </tr>
              ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>

        {/* Teléfono: cada orden es una tarjeta. */}
        <ul className="ord-cards">
          {(grupos || [{ items }]).map((g, gi) => (
            <React.Fragment key={g.clave || gi}>
          {grupos && seccionDe(g) && (
            <li className="cmp-grupo-card">
              <div className="cmp-grupo-cab">
                {seccionDe(g).campana ? <CampanaPill campana={seccionDe(g).campana} grande /> : <strong>Sin campaña</strong>}
                <span className="muted">{intFmt(seccionDe(g).n)} {seccionDe(g).n === 1 ? 'orden' : 'órdenes'}</span>
                <span className="cmp-sub">{soles(seccionDe(g).total)}</span>
              </div>
            </li>
          )}
          {grupos && verGrupos && (
            <li className={`cmp-grupo-card ord-junto-cab ${colorJunto(g.junto)}`}>
              <div className="cmp-grupo-cab">
                <span className="ord-junto-muestra" aria-hidden="true" />
                <strong>{g.nombre || 'Sin nombre'}</strong>
                <span className="muted">{g.junto?.dni ? `DNI ${g.junto.dni} · ` : ''}{intFmt(g.n)} órdenes · un solo paquete</span>
                <span className="cmp-sub">{soles(g.total)}</span>
                {marcadas(g).length > 0 && <Button size="sm" variant="primary" onClick={() => entregarJuntas(g)}>Entregar {intFmt(marcadas(g).length)} juntas</Button>}
              </div>
            </li>
          )}
          {g.items.map((x) => (
            <li key={x.id} className={`ord-card${esPendiente(x) ? ' pendiente' : ''}${x.junto ? ` ord-junto ${colorJunto(x.junto)}` : ''}`}>
              <div className="ord-card-top">
                <div>
                  <strong className="ord-mono ord-codigo">{punto(x)}{x.codigo}</strong>
                  <span className="muted ord-fecha">{(x.creado_at || '').slice(0, 16).replace('T', ' ')}{x.origen === 'whatsapp' && <span className="ord-origen-wa">WhatsApp</span>}</span>
                </div>
                <ChipEstado estado={x.estado} />
              </div>
              <div className="ord-card-mid">
                <div className="ord-cliente">
                  <b>{x.nombre || 'Sin nombre'}</b>
                  <span className="muted">+{x.numero}</span>
                  {x.junto && !verGrupos && <PillJunto j={x.junto} onClick={() => setClienteSel(x.junto.clave)} />}
                  {verGrupos && entregable(x) && (
                    <label className="cmp-agrupar"><input type="checkbox" checked={!apartadas.has(x.id)} onChange={(e) => apartar(x.id, e.target.checked)} /> Entregar junto</label>
                  )}
                </div>
                <div className="ord-total">{x.total != null ? soles(x.total) : '—'}</div>
              </div>
              <div className="ord-meta">
                <span>{sinProductos(x) && esPendiente(x) ? <span className="ord-faltan">Faltan productos</span> : `${intFmt((x.items || []).length)} ${(x.items || []).length === 1 ? 'producto' : 'productos'}`}</span>
                <span>{ENTREGA[x.modalidad] || 'Recojo'}</span>
                {esTienda && x.pago_metodo && <span>{PAGO[x.pago_metodo]}</span>}
                <span>{comprobanteDe(x)}</span>
                {conCampanas && !porCampana && x.campana && <span><CampanaPill campana={x.campana} /></span>}
              </div>
              <FaltantesOrden faltantes={x.faltantes} />
              <div className="ord-acciones">{acciones(x)}</div>
            </li>
          ))}
            </React.Fragment>
          ))}
        </ul>
        </>
      )}

      {!sinTabla && (items.length > 0 || lastPage > 1) && (
        <div className="ord-pie-lista">
          <label className="ord-por-pagina" htmlFor="ord-por-pagina">Mostrar
            <select id="ord-por-pagina" value={porPagina} onChange={(e) => cambiarPorPagina(e.target.value)}>
              <option value="25">25</option><option value="50">50</option><option value="100">100</option><option value="todas">Todas</option>
            </select>
          </label>
          <span className="muted" style={{ fontSize: 12 }}>{intFmt(total)} {total === 1 ? 'orden' : 'órdenes'}</span>
          {lastPage > 1 && (<>
            <Button size="sm" onClick={() => cargar(page - 1)} disabled={page <= 1}>‹ Anterior</Button>
            <span style={{ fontSize: 12, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{page} / {lastPage}</span>
            <Button size="sm" onClick={() => cargar(page + 1)} disabled={page >= lastPage}>Siguiente ›</Button>
          </>)}
        </div>
      )}

      {/* ── Detalle / validación ── */}
      <Modal open={!!p} width="lg" title={p ? `Pedido ${p.codigo || `WA-${p.id}`}` : ''} onClose={accionando ? undefined : () => setDetalle(null)}
        footerClassName="ord-modal-pie"
        footer={p && (p.estado === 'por_validar' || (esTienda && p.estado === 'web')) ? (
          <>
            <div className="ord-pie">
            <Button onClick={() => setDetalle(null)} disabled={accionando}>Cerrar</Button>
            {esTienda && <Button onClick={() => setTicketVista(p)} title="Ver el ticket de la orden" aria-label="Ver el ticket de la orden"><NavIcon name="printer" size={16} /><span className="ord-txt-pc"> Ticket</span></Button>}
            <Button variant={esTienda ? 'danger' : undefined} onClick={rechazar} disabled={accionando}>{esTienda ? 'Anular orden' : 'Rechazar'}</Button>
            <Button variant="primary" onClick={aceptar} disabled={accionando}>
              {accionando ? 'Procesando…' : esTienda && p.estado === 'web' ? `Confirmar pago y emitir ${etiquetaComprobante(emitir.tipo).toLowerCase()}` : 'Aceptar: el dinero llegó'}
            </Button>
            </div>
          </>
        ) : p && p.estado === 'pagado' && p.modalidad === 'delivery' ? (
          <Button variant="primary" onClick={() => despachar(p)}>Enviar delivery</Button>
        ) : p && entregable(p) ? (
          <Button variant="primary" onClick={() => marcarEntregado(p.id)}>{p.modalidad === 'shalom' ? 'Marcar como entregado' : 'Recogido: entregar en tienda'}</Button>
        ) : p && p.estado === 'por_recoger' ? (
          <Button variant="primary" onClick={() => cobrar(p)}>Cobrar y entregar</Button>
        ) : p && p.estado === 'en_camino' ? (
          <Button variant="primary" onClick={() => { setDetalle(null); setTrackId(p.id); }}>Ver seguimiento</Button>
        ) : p && p.estado === 'entregado' ? (
          <Button onClick={() => marcarNoEntregado(p.id)} title="Se marcó por error o no salió: vuelve a «Pagado»">
            <NavIcon name="undo" size={15} /> Marcar como no entregado
          </Button>
        ) : null}>
        {cargandoDet || !p?.estado ? <p className="muted">Cargando…</p> : (
          <div className="ord-detalle">
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
                <ChipEstado estado={p.estado} />
                <span className="muted" style={{ fontSize: 12 }}>+{p.numero}{p.nombre ? ` · ${p.nombre}` : ''}{p.email ? ` · ${p.email}` : ''}</span>
                {enlaceWhatsApp(p) && (
                  <a className="ord-wa" href={enlaceWhatsApp(p)} target="_blank" rel="noreferrer" title="Abrir WhatsApp con un mensaje para el cliente">
                    <NavIcon name="message" size={15} /> WhatsApp
                  </a>
                )}
              </div>
              {p.conversacion?.es_de_esta_orden && (
                <div className="ord-conv">
                  <NavIcon name="message" size={14} />
                  <span>Conversación de WhatsApp · <b>{ETAPA[p.conversacion.etapa] || p.conversacion.etapa}</b>{p.conversacion.estado === 'humano' ? ' · la atiende una persona' : ''}</span>
                  {p.conversacion.ultimo_texto && <span className="muted ord-conv-ultimo">«{p.conversacion.ultimo_texto}»</span>}
                </div>
              )}
              {sinProductos(p) && (p.estado === 'web' || p.estado === 'por_validar') && (
                <div className="ord-aviso-items">
                  <div><b>Llegó solo el pago</b><span className="muted">El cliente mandó la captura por WhatsApp. Carga los productos de la conversación para poder confirmar.</span></div>
                  <Button variant="primary" size="sm" onClick={abrirEditor}>Cargar productos</Button>
                </div>
              )}

              <table className="std-table" style={{ minWidth: 0, width: '100%', tableLayout: 'fixed' }}>
                <thead><tr><th>Producto</th><th style={{ textAlign: 'right', width: 60 }}>Cant.</th><th style={{ textAlign: 'right', width: 110 }}>Subtotal</th></tr></thead>
                <tbody>
                  {(p.items || []).map((it, i) => (
                    <tr key={i}>
                      <td>{it.nombre}{it.sin_stock ? <span style={{ color: '#c2780a', fontSize: 11, fontWeight: 700 }}> · confirmar stock</span> : null}</td>
                      <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{it.qty}</td>
                      <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{soles(it.subtotal)}</td>
                    </tr>
                  ))}
                  <tr style={{ fontWeight: 800 }}>
                    <td colSpan={2}>Total</td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{soles(p.total)}</td>
                  </tr>
                </tbody>
              </table>
              {!sinProductos(p) && !p.sale_id && (p.estado === 'web' || p.estado === 'por_validar') && waCan('wa:validar') && (
                <button type="button" className="ord-editar-items" onClick={abrirEditor}><NavIcon name="pencil" size={13} /> Editar productos</button>
              )}
              {(p.no_encontrados || []).length > 0 && (
                <p className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>El cliente también pidió (sin match en el catálogo): {p.no_encontrados.join(' · ')}</p>
              )}

              <div style={{ display: 'grid', gap: 5, marginTop: 12, fontSize: 12.5 }}>
                <div><strong>Entrega:</strong> {p.modalidad === 'delivery' ? 'Delivery' : p.modalidad === 'shalom' ? 'Envío por Shalom' : 'Recojo en tienda'}
                  {p.lat != null && (
                    <> · <a href={`https://maps.google.com/?q=${p.lat},${p.lng}`} target="_blank" rel="noreferrer">ver ubicación en el mapa</a></>
                  )}
                  {p.direccion_texto && <span className="muted"> · {p.direccion_texto}</span>}
                </div>
                <div><strong>Comprobante:</strong> {etiquetaComprobante(p.comprobante_tipo)}{p.doc_cliente ? ` · ${p.comprobante_tipo === 'factura' ? 'RUC' : 'DNI'} ${p.doc_cliente}` : ''}</div>
                {p.sale_id && <div><strong>Comprobante:</strong> {p.comprobante_numero || `venta #${p.sale_id}`} (emitido)</div>}
                {conCampanas && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong>Campaña:</strong>
                    {p.campana ? <CampanaPill campana={p.campana} /> : <span className="muted">sin campaña</span>}
                    {waCan('wa:validar') && (
                      <select aria-label="Cambiar la campaña de la orden" value={p.campana?.id ? String(p.campana.id) : ''} onChange={(e) => cambiarCampana(e.target.value)} style={{ width: 'auto', maxWidth: 260, height: 30, fontSize: 12 }}>
                        <option value="">Sin campaña</option>
                        {campanas.map((c) => <option key={c.id} value={String(c.id)}>{etiquetaOpcion(c)}</option>)}
                      </select>
                    )}
                  </div>
                )}
                {p.nota && <div className="muted" style={{ fontSize: 12 }}>{p.nota}</div>}
                {p.rechazo_motivo && <div style={{ color: 'var(--danger)' }}><strong>Rechazo:</strong> {p.rechazo_motivo}</div>}
                {/* «Convertir en» solo cuando hay algo que elegir o datos que pedir: con nota de venta
                    como único comprobante era un botón que no hacía nada (el pie ya dice qué se emite). */}
                {esTienda && p.estado === 'web' && (compsTienda.length > 1 || emitir.tipo !== 'nota') && (
                  <div style={{ marginTop: 10, border: '1.5px solid var(--primary-border)', background: 'var(--primary-bg)', borderRadius: 10, padding: '10px 12px', display: 'grid', gap: 8 }}>
                    <strong style={{ fontSize: 12.5 }}>Convertir en</strong>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {compsTienda.map((t) => (
                        <button key={t} type="button" className={`pos-sale-chip ${emitir.tipo === t ? 'active' : ''}`} onClick={() => setEmitir({ ...emitir, tipo: t })}>
                          {etiquetaComprobante(t)}
                        </button>
                      ))}
                    </div>
                    {emitir.tipo !== 'nota' && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <Field label={emitir.tipo === 'factura' ? 'RUC del cliente *' : `DNI del cliente${Number(p.total) >= 700 ? ' *' : ' (opcional)'}`}>
                          <input inputMode="numeric" maxLength={11} value={emitir.doc} onChange={(e) => setEmitir({ ...emitir, doc: e.target.value.replace(/\D/g, '') })} />
                        </Field>
                        <Field label={emitir.tipo === 'factura' ? 'Razón social' : 'Nombre del cliente'}>
                          <input value={emitir.nombre} onChange={(e) => setEmitir({ ...emitir, nombre: e.target.value })} />
                        </Field>
                      </div>
                    )}
                    {compsTienda.length === 1 && <span className="muted" style={{ fontSize: 11.5 }}>Solo {etiquetaComprobante(compsTienda[0]).toLowerCase()} está habilitada. Boleta y factura se activan en Tienda web → Cobro.</span>}
                  </div>
                )}
              </div>

              {/* Por qué la orden está como está: qué voucher llegó, con qué regla se unió, quién la confirmó. */}
              {esTienda && (
                <details className="ord-trazas">
                  <summary>Cómo llegó esta orden</summary>
                  <TrazasLista pedidoId={p.id} vacio="Esta orden no tiene trazas: llegó antes de que existieran o no pasó por WhatsApp." />
                </details>
              )}

              {esTienda && !p.sale_id && (
                <button type="button" className="ord-eliminar" onClick={eliminar} disabled={accionando}>
                  <NavIcon name="trash" size={14} /> Eliminar orden
                </button>
              )}
            </div>

            {/* Captura del Yape + lo que leyó la visión */}
            <div>
              <strong style={{ fontSize: 12.5 }}>{p.origen === 'web' ? (p.captura ? `Voucher · ${PAGO[p.pago_metodo] || ''}` : 'Pago declarado') : 'Captura del pago'}</strong>
              {p.origen === 'web' && !p.captura ? (
                <div style={{ marginTop: 6, border: '1.5px solid var(--warning-border)', background: 'var(--warning-bg)', borderRadius: 10, padding: '9px 11px', fontSize: 12.5 }}>
                  <strong>{PAGO[p.pago_metodo] || 'Sin elegir'}</strong> por {soles(p.total)}
                  <div className="muted" style={{ marginTop: 4 }}>El cliente lo eligió en la tienda web; no hay captura. Revisa tu app o la caja antes de confirmar.</div>
                </div>
              ) : p.captura && p.captura.startsWith('data:application/pdf') ? (
                <a href={p.captura} download={`voucher-${p.codigo}.pdf`} className="btn" style={{ display: 'inline-block', marginTop: 6 }}>Descargar voucher (PDF)</a>
              ) : p.captura ? (
                <a href={p.captura} target="_blank" rel="noreferrer" title="Abrir en grande">
                  <img src={p.captura} alt="Captura del Yape" style={{ width: '100%', borderRadius: 10, border: '1px solid var(--line,#dde4ec)', marginTop: 6 }} />
                </a>
              ) : (
                <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>{p.captura_error || 'Aún no hay captura.'}</p>
              )}
              {p.migrado && (
                <div style={{ marginTop: 8, border: '1.5px solid var(--line)', background: 'var(--panel-2)', borderRadius: 10, padding: '7px 11px', fontSize: 12, fontWeight: 700 }}>
                  Migrado del sistema anterior (Tumisoft)
                </div>
              )}
              {p.voucher_valido === false && (
                <div style={{ marginTop: 8, border: '1.5px solid var(--danger-border)', background: 'var(--danger-bg)', borderRadius: 10, padding: '8px 11px', fontSize: 12 }}>
                  <div style={{ fontWeight: 800, color: 'var(--danger)' }}>La IA no reconoce un pago en esta foto</div>
                  {p.voucher_nota && <div className="muted" style={{ marginTop: 3 }}>{p.voucher_nota}</div>}
                  <div className="muted" style={{ marginTop: 4 }}>Es solo una ayuda y puede equivocarse: mira la foto y tu app o banco. Puedes confirmar igual.</div>
                </div>
              )}
              {p.captura && p.voucher_valido == null && p.yape_monto == null && (
                <div className="muted" style={{ marginTop: 8, border: '1px dashed var(--line)', borderRadius: 10, padding: '7px 11px', fontSize: 12 }}>
                  Sin lectura automática de este comprobante. Revisa la foto y tu app o banco antes de confirmar.
                </div>
              )}
              {p.yape_monto != null && p.voucher_valido !== false && (
                <div style={{ marginTop: 8, border: `1.5px solid ${cuadra ? 'rgba(0,166,81,.5)' : 'rgba(220,38,38,.5)'}`, borderRadius: 10, padding: '8px 11px', fontSize: 12 }}>
                  <div style={{ fontWeight: 800, color: cuadra ? '#00a651' : '#dc2626' }}>
                    Lectura: {soles(p.yape_monto)} {cuadra ? '· cuadra con el pedido' : `· NO cuadra (pedido ${soles(p.total)})`}
                  </div>
                  {p.yape_nombre && <div className="muted">A nombre de: {p.yape_nombre}</div>}
                  {p.yape_operacion && <div className="muted">Operación: {p.yape_operacion}</div>}
                  {p.yape_fecha && <div className="muted">Fecha: {p.yape_fecha}</div>}
                  <div className="muted" style={{ marginTop: 4 }}>La lectura es automática: confirma contra tu app de Yape antes de aceptar.</div>
                </div>
              )}
              {(p.pagos || []).filter((g) => !g.principal).length > 0 && (
                <div className="ord-pagos">
                  <strong>Más capturas por WhatsApp</strong>
                  {(p.pagos || []).filter((g) => !g.principal).map((g) => (
                    <div key={g.id} className={`ord-pago${g.duplicado ? ' dup' : ''}`}>
                      {g.archivo && !g.archivo.startsWith('data:application/pdf')
                        ? <a href={g.archivo} target="_blank" rel="noreferrer" title="Abrir en grande"><img src={g.archivo} alt="Captura" /></a>
                        : <span className="ord-pago-pdf">{g.archivo ? 'PDF' : '—'}</span>}
                      <div>
                        <b>{g.monto != null ? soles(g.monto) : g.es_pago === false ? 'No parece un pago' : 'Sin monto legible'}</b>
                        {g.operacion && <span className="muted">Operación {g.operacion}</span>}
                        <span className="muted">{(g.recibido_at || '').slice(0, 16).replace('T', ' ')}</span>
                        {g.duplicado && <span className="ord-pago-dup">Misma operación que otra captura: no suma</span>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* ── Productos de la orden ── */}
      <Modal open={!!editor} width="lg" title={`Productos de la orden ${p?.codigo || ''}`} onClose={guardandoItems ? undefined : () => setEditor(null)}
        footer={(
          <div className="ord-pie">
            <Button onClick={() => setEditor(null)} disabled={guardandoItems}>Cerrar</Button>
            <Button variant="primary" onClick={guardarItems} disabled={guardandoItems}>{guardandoItems ? 'Guardando…' : `Guardar · ${soles(totalEditor)}`}</Button>
          </div>
        )}>
        {editor && (
          <div className="ord-editor">
            {p?.yape_monto != null && <p className="muted" style={{ margin: 0 }}>La captura dice {soles(p.yape_monto)}. El precio sale de la ficha; cámbialo si en el chat se pactó otro.</p>}
            {editor.map((r, i) => (
              <div key={i} className="ord-editor-fila">
                <Field label={i === 0 ? 'Perfume' : undefined}>
                  <SearchableSelect value={r.product_id} options={catalogo} placeholder="Busca el perfume…"
                    getMeta={(x) => `${soles(x.price)} · stock ${intFmt(x.stock)}`}
                    onChange={(v, x) => filaEditor(i, { product_id: x?.id ?? (v || null), nombre: x?.name || '', precio: x ? Number(x.price) : r.precio })} />
                </Field>
                <Field label={i === 0 ? 'Cant.' : undefined}>
                  <input type="number" min="1" max="9999" inputMode="numeric" value={r.qty} onChange={(e) => filaEditor(i, { qty: e.target.value })} />
                </Field>
                <Field label={i === 0 ? 'Precio S/' : undefined}>
                  <input type="number" min="0" step="0.01" inputMode="decimal" value={r.precio} onChange={(e) => filaEditor(i, { precio: e.target.value })} />
                </Field>
                <button type="button" className="ord-ico peligro" title="Quitar" aria-label="Quitar este producto"
                  onClick={() => setEditor((f) => (f.length > 1 ? f.filter((_, j) => j !== i) : [{ product_id: null, nombre: '', qty: 1, precio: '' }]))}>
                  <NavIcon name="trash" size={16} />
                </button>
              </div>
            ))}
            <button type="button" className="ord-editar-items" onClick={() => setEditor((f) => [...f, { product_id: null, nombre: '', qty: 1, precio: '' }])}>+ Otro perfume</button>
          </div>
        )}
      </Modal>

      {/* ── Seguimiento del delivery ── */}
      <Modal open={!!trackId} width="lg" title={trackId ? `Seguimiento — ${items.find((x) => x.id === trackId)?.codigo || `WA-${trackId}`}` : ''} onClose={() => setTrackId(null)}
        footer={<>
          <Button onClick={() => avisarEta(trackId)} disabled={!tracking?.eta}>Avisar tiempo al cliente</Button>
          <Button variant="primary" onClick={() => marcarEntregado(trackId)}>Marcar entregado</Button>
        </>}>
        {!tracking ? <p className="muted">Cargando seguimiento…</p> : (
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {tracking.eta ? (
                <span style={{ fontSize: 15, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                  ~{tracking.eta.min} min <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>· {tracking.eta.km} km por recorrer</span>
                </span>
              ) : (
                <span className="muted" style={{ fontSize: 12.5 }}>
                  {tracking.delivery?.lat == null
                    ? 'Esperando que el repartidor comparta su ubicación…'
                    : 'Falta la ubicación del cliente para calcular el tiempo.'}
                </span>
              )}
              <span style={{ flex: 1 }} />
              {tracking.delivery?.hace_seg != null && (
                <span style={{ fontSize: 11.5, fontWeight: 700, color: tracking.delivery.hace_seg > 180 ? '#c2780a' : '#00a651' }}>
                  Repartidor actualizado hace {tracking.delivery.hace_seg < 60 ? `${tracking.delivery.hace_seg} s` : `${Math.round(tracking.delivery.hace_seg / 60)} min`}
                </span>
              )}
            </div>
            {tracking.mapa_b64 ? (
              <img src={`data:image/png;base64,${tracking.mapa_b64}`} alt="Mapa del delivery"
                style={{ width: '100%', borderRadius: 10, border: '1px solid var(--line,#dde4ec)' }} />
            ) : (
              <div style={{ border: '1px dashed var(--line,#dde4ec)', borderRadius: 10, padding: '26px 16px', textAlign: 'center', fontSize: 12.5 }} className="muted">
                El mapa aparecerá cuando haya al menos una ubicación (cliente o repartidor).
              </div>
            )}
            {tracking.link_publico && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', border: '1px solid var(--line,#dde4ec)', borderRadius: 10, padding: '8px 11px' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--muted,#64748b)' }}>Enlace de seguimiento del cliente</div>
                  <div style={{ fontSize: 11.5, fontFamily: 'ui-monospace, Menlo, monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tracking.link_publico}</div>
                </div>
                <Button size="sm" onClick={() => {
                  try { navigator.clipboard.writeText(tracking.link_publico); aviso('Enlace copiado.', 'success'); }
                  catch (e) { aviso('No se pudo copiar; selecciónalo a mano.', 'warning'); }
                }}>Copiar</Button>
              </div>
            )}
            <p className="muted" style={{ margin: 0, fontSize: 11.5 }}>
              Azul = cliente · Rojo = repartidor · la ruta y el tiempo se recalculan cada 12 segundos.
              El cliente recibe este mismo mapa en su enlace (se le envía solo al despachar) y el
              tiempo estimado cuando tocas «Avisar tiempo».
            </p>
          </div>
        )}
      </Modal>

      {/* ── Configuración: todo el canal en una sola pantalla ── */}
      <Modal open={confAbierta} width="lg" title="Venta por WhatsApp — configuración" onClose={confGuardando ? undefined : () => setConfAbierta(false)}
        footer={<Button onClick={() => setConfAbierta(false)} disabled={confGuardando}>Cerrar</Button>}>
        {!config ? <p className="muted">Cargando…</p> : (
          <div style={{ display: 'grid', gap: 14 }}>
            {/* Semáforo del canal: qué está listo y qué falta, de un vistazo */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <EstadoChip ok={config.enabled} okTxt="Canal encendido" malTxt="Canal apagado" />
              <EstadoChip ok={config.whatsapp_ok} okTxt="WhatsApp vinculado" malTxt="WhatsApp sin vincular" />
              <EstadoChip ok={!!config.yape} okTxt="Yape configurado" malTxt="Falta el Yape" />
              <EstadoChip ok={config.maps_ok} okTxt="Mapa y tiempo estimado activos" malTxt="Mapa sin configurar" />
            </div>

            {/* 1 · Canal */}
            <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '12px 14px', display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <strong style={{ fontSize: 13 }}>1 · Canal de pedidos</strong>
                <span style={{ flex: 1 }} />
                <Button size="sm" variant={config.enabled ? undefined : 'primary'}
                  onClick={() => guardarConfig({ enabled: !config.enabled })} disabled={confGuardando || (!config.enabled && !config.yape)}>
                  {config.enabled ? 'Apagar' : 'Encender'}
                </Button>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                Encendido, cualquier cliente que escriba al WhatsApp de la tienda recibe el menú de
                pedidos. El titular conserva su asistente de gerencia aparte, y apagar el canal no
                borra los pedidos ya registrados.
              </p>
              {!config.whatsapp_ok && (
                <p style={{ margin: 0, fontSize: 12, color: '#c2780a', fontWeight: 600 }}>
                  El WhatsApp de la tienda no está vinculado: el bot no podrá responder. Vincúlalo en
                  Tienda → WhatsApp → Conectar (código QR) y vuelve aquí.
                </p>
              )}
            </div>

            {/* 2 · Cobro */}
            <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '12px 14px', display: 'grid', gap: 10 }}>
              <strong style={{ fontSize: 13 }}>2 · Cobro con Yape</strong>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                <ConfigCampo label="Número de Yape (donde paga el cliente)" valor={config.yape} placeholder="999888777"
                  onGuardar={(v) => guardarConfig({ yape: v })} guardando={confGuardando} />
                <ConfigCampo label="Titular (aparece en el mensaje de pago)" valor={config.yape_nombre} placeholder="Mi Empresa S.A.C."
                  onGuardar={(v) => guardarConfig({ yape_nombre: v })} guardando={confGuardando} />
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                La captura que manda el cliente se lee sola (monto, titular, operación) y se compara
                contra el pedido; la validación final siempre la hace tu equipo en esta pantalla.
              </p>
            </div>

            {/* 3 · Delivery y seguimiento */}
            <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '12px 14px', display: 'grid', gap: 8 }}>
              <strong style={{ fontSize: 13 }}>3 · Delivery y seguimiento</strong>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--text-2,#475569)', display: 'grid', gap: 5 }}>
                <li>Al despachar, el repartidor recibe el punto de entrega y la petición de compartir su ubicación; con «entregado» cierra el pedido él mismo.</li>
                <li>El cliente recibe automáticamente su <b>enlace de seguimiento en vivo</b> (mapa + tiempo estimado, se actualiza solo). No requiere configuración.</li>
                <li>«Avisar tiempo al cliente» le manda el estimado del momento con el mismo enlace.</li>
              </ul>
              {!config.maps_ok && (
                <p style={{ margin: 0, fontSize: 12, color: '#c2780a', fontWeight: 600 }}>
                  Falta la llave de Google Maps en el servidor: el seguimiento funcionará sin mapa ni
                  tiempo estimado hasta configurarla.
                </p>
              )}
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}

function EstadoChip({ ok, okTxt, malTxt }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, borderRadius: 999, padding: '3px 11px',
      color: ok ? '#00a651' : '#c2780a', background: ok ? 'rgba(0,166,81,.09)' : 'rgba(224,161,9,.1)' }}>
      <span style={{ width: 7, height: 7, borderRadius: 999, background: ok ? '#00a651' : '#c2780a' }} />
      {ok ? okTxt : malTxt}
    </span>
  );
}

// Tamaño del ticket de orden, recordado por navegador. Por defecto media hoja A4:
// Import King imprime en impresora normal y el ticket de 80 mm llenaba la hoja.
const CLAVE_TAM_TICKET = 'ik_orden_ticket_tamano';
function tamTicketGuardado() {
  try { return localStorage.getItem(CLAVE_TAM_TICKET) === 'ticketera' ? 'ticketera' : MEDIA_A4; } catch { return MEDIA_A4; }
}

// Ticket de la orden: mismo formato que el ticket de venta, con el logo de la empresa.
function ticketDeOrden(o, tam) {
  const base = getTicketCfg();
  const cfg = tam === MEDIA_A4 ? { ...base, anchoMM: MEDIA_A4 } : base;
  return { cfg, html: buildOrdenTicketHTML(o, cfg, {
    comprobante: o.comprobante_numero || refTumisoft(o.nota),
    urlOrden: o.url_orden || '',
  }) };
}
// Imprimir de verdad (desde la vista previa): ventana del ticket con impresión inmediata.
function imprimirOrden(o, tam) {
  const { cfg, html } = ticketDeOrden(o, tam);
  return openPrintWindow(`Orden ${o.codigo}`, html, { ...cfg, autoPrint: true });
}
// Vista previa dentro del sistema: el mismo HTML y estilos, sin los botones de la ventana.
function documentoVistaPrevia(o, tam) {
  const { cfg, html } = ticketDeOrden(o, tam);
  if (tam === MEDIA_A4) {
    // La media hoja entera (210 mm) con su línea de corte; el iframe la reduce al ancho del modal.
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><style>${ticketCSS(cfg)}
      .no-print{display:none}body{width:210mm;min-height:${148.5 + 4}mm;background:#fff}.ticket{max-width:none}
      </style></head><body>${html}<script>${ticketPageSizeScript(cfg)}<\/script></body></html>`;
  }
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><style>${ticketCSS(cfg)}
    .no-print{display:none}body{padding:12px 0;background:#fff}</style></head><body>${html}</body></html>`;
}

// Órdenes migradas de Tumisoft: el comprobante se emitió allá («convertido allí en NV01-32»).
function refTumisoft(nota) {
  const m = /convertido allí en ([A-Z0-9]+-\d+)/.exec(String(nota || ''));
  return m ? m[1] : '';
}

function etiquetaComprobante(t) {
  return t === 'boleta' ? 'Boleta' : t === 'factura' ? 'Factura' : t === 'nota' ? 'Nota de venta' : t || '';
}

function ConfigCampo({ label, valor, placeholder, onGuardar, guardando }) {
  const [v, setV] = useState(valor || '');
  useEffect(() => { setV(valor || ''); }, [valor]);
  return (
    <Field label={label}>
      <div style={{ display: 'flex', gap: 8 }}>
        <input value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} style={{ flex: 1 }} />
        <Button size="sm" onClick={() => onGuardar(v)} disabled={guardando || v === (valor || '')}>Guardar</Button>
      </div>
    </Field>
  );
}
