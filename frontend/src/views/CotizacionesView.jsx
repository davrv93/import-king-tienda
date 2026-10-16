/* eslint-disable no-unused-vars */
// ─────────────────────────────────────────────────────────────────────────────
// CotizacionesView — Cotizaciones + Ventas pendientes (vertical farmacia)
// Tabs estilo CreditosHubView: «Cotizaciones | Ventas pendientes»
// Una sola tabla quotes en el backend; el tipo las diferencia.
// ─────────────────────────────────────────────────────────────────────────────
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import * as Shared from '../core/shared.jsx';
import { buildQuoteTicketHTML, buildQuoteA4HTML, openPrintWindow, openA4PrintWindow, publicQuoteUrl } from '../core/impresion.js';
import { companyMascot } from '../components/Mascots.jsx';
import { getActiveVertical } from '../verticals/index.js';

const {
  apiFetch, useDialog, useToast, money, asArray, downloadApiFile,
  Badge, Button, DataTable, Field, Modal, SearchableSelect,
  getTicketCfg,
} = Shared;

// Voucher pendiente de revisar: llegó comprobante y el documento sigue vivo.
const conVoucherPendiente = (r) => !!r.voucher_at && (r.status === 'vigente' || r.status === 'vencida');

/* ─── Helpers ─────────────────────────────────────────────────────────────── */
const STATUS_COLORS = {
  vigente:   'success',
  vencida:   'warning',
  convertida:'info',
  anulada:   'danger',
};

function moneyFmt(v) { return `S/ ${Number(v || 0).toFixed(2)}`; }

function waLink(phone, text) {
  const digits = String(phone || '').replace(/\D/g, '');
  const num = digits.length === 9 && digits.startsWith('9') ? '51' + digits : digits;
  return `https://wa.me/${num}?text=${encodeURIComponent(text)}`;
}

/* ─── Componente principal ─────────────────────────────────────────────────── */
export function CotizacionesView({ toast: toastFn, products, activeCompany, currentUser, navigate, initialTab }) {
  const vertical = getActiveVertical(activeCompany);
  const bot = companyMascot(activeCompany, vertical.assistant || {});
  // useDialog devuelve { dialog, dialogEl } y dialogEl DEBE renderizarse —
  // destructurarlo mal deja dialog.confirm undefined y anular revienta.
  const { dialog, dialogEl } = useDialog();
  // El tab lo decide el acceso del sidebar (Cotizaciones / Ventas pendientes):
  // son dos entradas de menú distintas sobre la misma vista.
  const [tab, setTab] = useState(initialTab === 'pendientes' ? 'pendientes' : 'cotizaciones');
  useEffect(() => { setTab(initialTab === 'pendientes' ? 'pendientes' : 'cotizaciones'); }, [initialTab]);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);

  // Clientes registrados para enlazar la cotización a un cliente EXISTENTE
  // (customer_id): mismo límite que usa el POS para su caché.
  const [customers, setCustomers] = useState([]);
  useEffect(() => {
    apiFetch('/customers?status=activo&limit=1000')
      .then(r => setCustomers(Array.isArray(r) ? r : []))
      .catch(() => {});
  }, []);

  // Modal estados
  const [detail, setDetail] = useState(null);
  const [editQuote, setEditQuote] = useState(null);
  const [creating, setCreating] = useState(false);

  // Formulario crear/editar
  const emptyItem = () => ({ product_id: '', name: '', qty: 1, unit_price: 0, _key: Date.now() + Math.random() });
  const [form, setForm] = useState({
    tipo: 'cotizacion', customer_id: null,
    customer_name: '', customer_document: '', customer_phone: '',
    valid_until: '', notes: '',
  });
  const [formItems, setFormItems] = useState([emptyItem()]);

  const ticketCfg = useMemo(() => getTicketCfg(activeCompany), [activeCompany]);

  /* ─── Cargar datos ──────────────────────────────────────────────────────── */
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch('/quotes');
      setRows(Array.isArray(data) ? data : []);
    } catch (e) {
      toastFn(e?.message || 'No se pudieron cargar las cotizaciones', 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /* ─── Filtrar por tab + estado; vouchers primero ────────────────────────── */
  const [fEstado, setFEstado] = useState('todas'); // todas|voucher|vigente|vencida|convertida|anulada
  const filtered = useMemo(() => {
    const tipo = tab === 'cotizaciones' ? 'cotizacion' : 'pendiente';
    let out = rows.filter(r => r.tipo === tipo);
    if (fEstado === 'voucher') out = out.filter(conVoucherPendiente);
    else if (fEstado !== 'todas') out = out.filter(r => r.status === fEstado);
    // Prioridad: lo que ya tiene voucher de pago va PRIMERO — es lo que urge
    // convertir en venta; el resto conserva su orden (más recientes arriba).
    return [...out].sort((a, b) => (conVoucherPendiente(b) - conVoucherPendiente(a)) || (b.id - a.id));
  }, [rows, tab, fEstado]);

  // Cuenta SOLO el tipo del acceso actual: un voucher de una venta pendiente
  // no debe inflar el chip de Cotizaciones (mostraría «1» y la lista vacía).
  const nVoucherPend = useMemo(() => {
    const tipo = tab === 'cotizaciones' ? 'cotizacion' : 'pendiente';
    return rows.filter(r => r.tipo === tipo && conVoucherPendiente(r)).length;
  }, [rows, tab]);

  const kpis = useMemo(() => {
    const vigentes = filtered.filter(r => r.status === 'vigente').length;
    const vencidas = filtered.filter(r => r.status === 'vencida').length;
    const convertidas = filtered.filter(r => r.status === 'convertida').length;
    const total = filtered.reduce((s, r) => s + Number(r.total || 0), 0);
    return { vigentes, vencidas, convertidas, total };
  }, [filtered]);

  /* ─── Búsqueda por documento (flujo primario del form) ────────────────────
     1º en los clientes REGISTRADOS (rellena también el teléfono y enlaza
     customer_id); si no está, consulta RENIEC/SUNAT vía /lookup y rellena el
     nombre. El mismo API que usa el POS. */
  const [lookupBusy, setLookupBusy] = useState(false);
  const buscarDocumento = async () => {
    const doc = String(form.customer_document || '').replace(/\D+/g, '');
    const type = doc.length === 11 ? 'ruc' : doc.length === 8 ? 'dni' : null;
    if (!type) { toastFn('Escribe un DNI (8 dígitos) o un RUC (11).', 'info'); return; }
    const esMismo = (c) => String(c.customer_document || '').replace(/\D+/g, '') === doc;
    const aplicarRegistrado = (c) => {
      setForm(f => ({ ...f, customer_id: c.id, customer_name: c.customer_name || f.customer_name,
                      customer_phone: c.phone || f.customer_phone }));
      toastFn(`Cliente registrado: ${c.customer_name} ✓`, 'success');
    };
    const local = customers.find(esMismo);
    if (local) { aplicarRegistrado(local); return; }
    setLookupBusy(true);
    try {
      // La caché local está acotada: se confirma también contra el servidor.
      try {
        const rows = await apiFetch(`/customers?status=activo&search=${doc}&limit=5`);
        const hit = asArray(rows).find(esMismo);
        if (hit) { aplicarRegistrado(hit); return; }
      } catch { /* sin red al buscar clientes: se sigue con el lookup */ }
      const res = await apiFetch(`/lookup/${type}/${doc}`);
      const nombre = res?.customer_name || res?.razon_social || '';
      if (res && res.ok !== false && nombre) {
        setForm(f => ({ ...f, customer_id: null, customer_name: nombre }));
        toastFn(`${type === 'ruc' ? 'RUC (SUNAT)' : 'DNI (RENIEC)'} encontrado ✓`, 'success');
      } else {
        toastFn('No se encontró el documento. Escribe el nombre manualmente.', 'warning');
      }
    } catch (e) {
      toastFn(e?.message || 'No se pudo consultar el documento.', 'warning');
    } finally { setLookupBusy(false); }
  };

  /* ─── Crear / Editar ────────────────────────────────────────────────────── */
  const openCreate = (tipo) => {
    setForm({ tipo, customer_id: null, customer_name: '', customer_document: '', customer_phone: '', valid_until: '', notes: '' });
    setFormItems([emptyItem()]);
    setEditQuote(null);
    setCreating(true);
  };

  const openEdit = (quote) => {
    if (quote.status === 'anulada' || quote.status === 'convertida') return;
    setForm({
      tipo: quote.tipo,
      customer_id: quote.customer_id || null,
      customer_name: quote.customer_name || '',
      customer_document: quote.customer_document || '',
      customer_phone: quote.customer_phone || '',
      valid_until: quote.valid_until || '',
      notes: quote.notes || '',
    });
    setFormItems(asArray(quote.items).map(it => ({
      product_id: it.product_id || '',
      name: it.name || '',
      qty: it.qty || 1,
      unit_price: it.unit_price || 0,
      _key: Date.now() + Math.random(),
    })));
    setEditQuote(quote);
    setCreating(true);
  };

  const addItem = () => setFormItems(prev => [...prev, emptyItem()]);
  const removeItem = (key) => setFormItems(prev => prev.filter(i => i._key !== key));
  const updateItem = (key, field, val) => setFormItems(prev => prev.map(i => {
    if (i._key !== key) return i;
    const upd = { ...i, [field]: val };
    if (field === 'product_id') {
      const p = asArray(products).find(x => String(x.id) === String(val));
      if (p) { upd.name = p.name; upd.unit_price = Number(p.price || 0); }
    }
    return upd;
  }));

  const formTotals = useMemo(() => {
    let sub = 0;
    for (const it of formItems) {
      const base = Number(it.qty || 0) * (Number(it.unit_price || 0) / 1.18);
      sub += base;
    }
    const igv = sub * 0.18;
    return { subtotal: sub, igv, total: sub + igv };
  }, [formItems]);

  const saveForm = async () => {
    const validItems = formItems.filter(i => i.name.trim() && Number(i.qty) > 0);
    if (!validItems.length) { toastFn('Agrega al menos un producto', 'warning'); return; }

    const payload = {
      tipo: form.tipo,
      customer_id: form.customer_id || null,
      customer_name: form.customer_name || 'Cliente varios',
      customer_document: form.customer_document,
      customer_phone: form.customer_phone,
      valid_until: form.valid_until || null,
      notes: form.notes,
      items: validItems.map(i => ({
        product_id: i.product_id || null,
        name: i.name,
        qty: Number(i.qty),
        unit_price: Number(i.unit_price),
      })),
    };

    try {
      if (editQuote) {
        await apiFetch(`/quotes/${editQuote.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        toastFn('Actualizada correctamente ✓');
      } else {
        await apiFetch('/quotes', { method: 'POST', body: JSON.stringify(payload) });
        toastFn(`${form.tipo === 'cotizacion' ? 'Cotización' : 'Venta pendiente'} creada ✓`);
      }
      setCreating(false);
      load();
    } catch (e) {
      toastFn(e?.message || 'No se pudo guardar', 'error');
    }
  };

  /* ─── Anular ────────────────────────────────────────────────────────────── */
  const anular = async (quote) => {
    const seguro = await dialog.confirm({
      title: `¿Anular ${quote.code}?`,
      text: `Esta ${quote.tipo === 'cotizacion' ? 'cotización' : 'venta pendiente'} quedará como anulada. No se puede deshacer.`,
      danger: true,
    });
    if (!seguro) return;
    try {
      await apiFetch(`/quotes/${quote.id}/anular`, { method: 'POST' });
      toastFn('Anulada correctamente');
      load();
    } catch (e) {
      toastFn(e?.message || 'No se pudo anular', 'error');
    }
  };

  /* ─── Convertir a POS ─────────────────────────────────────────────────────
     El POS carga los productos REALES del catálogo (con su stock y gates de
     verdad — nada de stock inventado) vía un handoff en sessionStorage, y al
     emitirse la venta llama a /quotes/{id}/mark-converted con el sale_id. */
  const convertir = async (quote) => {
    try {
      const res = await apiFetch(`/quotes/${quote.id}/convertir`, { method: 'POST' });
      if (!res?.ok) { toastFn(res?.message || 'No se pudo convertir', 'error'); return; }
      sessionStorage.setItem('pjg_pos_cargar_quote', JSON.stringify({
        quote_id: res.quote_id, quote_code: res.quote_code,
        customer_id: res.customer_id, customer_name: res.customer_name,
        customer_document: res.customer_document,
        items: asArray(res.items),
      }));
      toastFn(`Cargando ${quote.code} en el punto de venta…`);
      navigate?.('pos');
    } catch (e) {
      toastFn(e?.message || 'Error al convertir', 'error');
    }
  };

  /* ─── Imprimir ──────────────────────────────────────────────────────────── */
  const printTicket = (quote) => {
    const html = buildQuoteTicketHTML(quote, ticketCfg);
    openPrintWindow(
      `${quote.tipo === 'cotizacion' ? 'Cotización' : 'Venta pendiente'} ${quote.code}`,
      html, ticketCfg,
    );
  };

  // A4 de verdad: @page A4 con logo, identidad de la empresa emisora y el
  // detalle completo — NO el ticket de 58mm reciclado.
  const printA4 = (quote) => {
    const ok = openA4PrintWindow(
      `${quote.tipo === 'cotizacion' ? 'Cotización' : 'Venta pendiente'} ${quote.code}`,
      buildQuoteA4HTML(quote, ticketCfg),
    );
    if (!ok) toastFn('El navegador bloqueó la ventana. Permite ventanas emergentes para esta página.', 'warning');
  };

  // PDF descargable con el mismo formato A4 (lo genera el backend con FPDF).
  const descargarPdf = async (quote) => {
    try {
      await downloadApiFile(`/quotes/${quote.id}/pdf`, `${quote.code}.pdf`);
    } catch (e) {
      toastFn(e?.message || 'No se pudo generar el PDF', 'error');
    }
  };

  /* ─── Enlace público de pago (voucher Yape/Plin) ────────────────────────── */
  const obtenerEnlace = async (quote) => {
    const r = await apiFetch(`/quotes/${quote.id}/public-link`, { method: 'POST' });
    if (!r?.token) throw new Error(r?.message || 'No se pudo generar el enlace');
    return publicQuoteUrl(r.token);
  };

  const copiarEnlace = async (quote) => {
    try {
      const url = await obtenerEnlace(quote);
      await navigator.clipboard.writeText(url);
      toastFn('Enlace de pago copiado ✓ Compártelo con el cliente.', 'success');
    } catch (e) {
      toastFn(e?.message || 'No se pudo copiar el enlace', 'error');
    }
  };

  /* ─── Vouchers recibidos (bandeja) ──────────────────────────────────────── */
  const [voucherView, setVoucherView] = useState(null); // { quote, rows: null (cargando) | [] }
  const verVouchers = async (quote) => {
    setVoucherView({ quote, rows: null });
    try {
      const r = await apiFetch(`/quotes/${quote.id}/vouchers`);
      setVoucherView({ quote, rows: asArray(r) });
    } catch (e) {
      toastFn(e?.message || 'No se pudieron cargar los vouchers', 'error');
      setVoucherView(null);
    }
  };
  // Chrome bloquea navegar a data:application/pdf — se abre vía blob.
  const abrirVoucherPdf = async (v) => {
    try {
      const blob = await (await fetch(v.file_data)).blob();
      window.open(URL.createObjectURL(blob), '_blank', 'noopener');
    } catch { toastFn('No se pudo abrir el PDF', 'error'); }
  };
  const METODO_PAGO = { yape: 'Yape', plin: 'Plin', transferencia: 'Transferencia', deposito: 'Depósito', otro: 'Otro' };

  /* ─── WhatsApp (incluye el enlace público de pago) ──────────────────────── */
  const sendWhatsApp = async (quote) => {
    const items = asArray(quote.items);
    let text = `*${quote.code}*\n`;
    text += `Cliente: ${quote.customer_name || 'Varios'}\n`;
    if (quote.valid_until) text += `Válido hasta: ${quote.valid_until}\n`;
    text += '\n';
    for (const it of items) {
      text += `• ${it.qty} x ${it.name} — ${moneyFmt(it.total)}\n`;
    }
    text += `\n*Total: ${moneyFmt(quote.total)}*\n`;
    if (quote.notes) text += `\nNota: ${quote.notes}`;
    if (quote.status === 'vigente' || quote.status === 'vencida') {
      try {
        const link = await obtenerEnlace(quote);
        text += `\n\nPaga con Yape/Plin o transferencia y adjunta tu voucher aquí:\n${link}`;
      } catch { /* sin enlace: el mensaje sale igual */ }
    }
    window.open(waLink(quote.customer_phone, text), '_blank', 'noopener,noreferrer');
  };

  /* ─── Columnas de la tabla ──────────────────────────────────────────────── */
  const columns = [
    { key: 'code', label: 'Código', render: r => <strong style={{ color: 'var(--primary)' }}>{r.code}</strong> },
    { key: 'customer_name', label: 'Cliente' },
    { key: 'total', label: 'Total', render: r => <strong>{moneyFmt(r.total)}</strong> },
    {
      key: 'status', label: 'Estado',
      render: r => (
        <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
          <Badge type={STATUS_COLORS[r.status] || 'neutral'}>{r.status}</Badge>
          {conVoucherPendiente(r) && (
            <button type="button" title="Voucher de pago recibido — haz clic para verlo"
              onClick={(e) => { e.stopPropagation(); verVouchers(r); }}
              style={{ border: 'none', cursor: 'pointer', background: '#7c3aed', color: '#fff', borderRadius: 10, padding: '2px 8px', fontSize: 11, fontWeight: 700 }}>
              💰 Pago enviado
            </button>
          )}
        </span>
      ),
    },
    { key: 'created_at', label: 'Fecha', render: r => new Date(r.created_at).toLocaleDateString('es-PE') },
    { key: 'valid_until', label: 'Vence', render: r => r.valid_until || '—' },
    {
      key: 'actions', label: '', width: '120px',
      render: r => (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
          {r.status !== 'anulada' && r.status !== 'convertida' && (
            <Button size="sm" title="Convertir en venta" variant="primary" onClick={(e) => { e.stopPropagation(); convertir(r); }}>▶</Button>
          )}
          <Button size="sm" title="Opciones" onClick={(e) => abrirMenuFila(e, r)}>⋮ Opciones</Button>
        </div>
      ),
    },
  ];

  /* ─── Menú de opciones por fila ──────────────────────────────────────────
     Con 7+ acciones los botones inline no caben: un solo «⋮ Opciones» que
     despliega el resto. Va con position:fixed anclado al botón para que el
     overflow de la tabla no lo recorte (misma lección que SearchableSelect),
     y abre hacia arriba si no hay espacio abajo. */
  const [rowMenu, setRowMenu] = useState(null); // { quote, left, top? , bottom? }
  const abrirMenuFila = (e, r) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const abreArriba = (window.innerHeight - rect.bottom) < 290;
    setRowMenu({
      quote: r,
      left: Math.max(8, Math.min(rect.right - 200, window.innerWidth - 208)),
      ...(abreArriba ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    });
  };
  useEffect(() => {
    if (!rowMenu) return;
    const cerrar = () => setRowMenu(null);
    window.addEventListener('scroll', cerrar, true);
    window.addEventListener('resize', cerrar);
    return () => { window.removeEventListener('scroll', cerrar, true); window.removeEventListener('resize', cerrar); };
  }, [rowMenu]);

  const menuFilaEl = rowMenu && (() => {
    const r = rowMenu.quote;
    const editable = r.status !== 'anulada' && r.status !== 'convertida';
    const items = [
      ...(conVoucherPendiente(r) ? [['💰 Ver voucher de pago', () => verVouchers(r)]] : []),
      ['🔍 Ver detalle', () => setDetail(r)],
      ['🖨 Imprimir ticket', () => printTicket(r)],
      ['📄 Imprimir A4', () => printA4(r)],
      ['📥 Descargar PDF', () => descargarPdf(r)],
      ['📲 Enviar por WhatsApp', () => sendWhatsApp(r)],
      ...(editable ? [
        ['🔗 Copiar enlace de pago', () => copiarEnlace(r)],
        ['✏️ Editar', () => openEdit(r)],
        ['🗑 Anular', () => anular(r), true],
      ] : []),
    ];
    return (
      <>
        {/* Overlay transparente: clic fuera cierra el menú */}
        <div style={{ position: 'fixed', inset: 0, zIndex: 4999 }} onClick={() => setRowMenu(null)} />
        <div className="panel" style={{
          position: 'fixed', left: rowMenu.left, zIndex: 5000, minWidth: 200,
          ...(rowMenu.top != null ? { top: rowMenu.top } : { bottom: rowMenu.bottom }),
          border: '1px solid var(--line)', boxShadow: '0 10px 26px rgba(0,0,0,.16)', padding: 4,
        }}>
          {items.map(([label, fn, danger]) => (
            <button key={label} type="button"
              onClick={() => { setRowMenu(null); fn(); }}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px',
                background: 'transparent', border: 'none', cursor: 'pointer', borderRadius: 6,
                fontSize: 12.5, color: danger ? 'var(--danger)' : 'var(--text)' }}>
              {label}
            </button>
          ))}
        </div>
      </>
    );
  })();

  /* ─── Render ────────────────────────────────────────────────────────────── */
  return (
    <>
      {/* Tabs + KPIs + Botón crear */}
      <section className="panel span-12" style={{ paddingTop: 10, paddingBottom: 10 }}>
        {/* El acceso del sidebar (Cotizaciones / Ventas pendientes) decide qué
            se muestra: son dos entradas de menú, no tabs internos. */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <h2 style={{ margin: 0, fontSize: 17 }}>{tab === 'cotizaciones' ? '📋 Cotizaciones' : '⏳ Ventas pendientes'}</h2>
          <Button variant="primary" onClick={() => openCreate(tab === 'cotizaciones' ? 'cotizacion' : 'pendiente')}>
            + {tab === 'cotizaciones' ? 'Nueva cotización' : 'Nueva venta pendiente'}
          </Button>
        </div>
        {/* Filtro de ESTADO de la bandeja; «Con voucher» = pagos por revisar. */}
        <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
          {[
            ['todas', 'Todas'],
            ['voucher', `💰 Con voucher${nVoucherPend ? ` (${nVoucherPend})` : ''}`],
            ['vigente', 'Vigentes'], ['vencida', 'Vencidas'],
            ['convertida', 'Convertidas'], ['anulada', 'Anuladas'],
          ].map(([k, l]) => (
            <button key={k} type="button" className={`pos-sale-chip ${fEstado === k ? 'active' : ''}`}
              style={k === 'voucher' && nVoucherPend && fEstado !== 'voucher' ? { borderColor: '#7c3aed', color: '#7c3aed', fontWeight: 700 } : undefined}
              onClick={() => setFEstado(k)}>{l}</button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 16, marginTop: 10, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Vigentes: <strong style={{ color: 'var(--success)' }}>{kpis.vigentes}</strong></div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Vencidas: <strong style={{ color: 'var(--warning)' }}>{kpis.vencidas}</strong></div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Convertidas: <strong style={{ color: 'var(--primary)' }}>{kpis.convertidas}</strong></div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Total: <strong>{moneyFmt(kpis.total)}</strong></div>
        </div>
      </section>

      {/* Tabla */}
      <section className="panel span-12">
        <DataTable
          movil={{ tituloCol: 'customer_name', subCol: 'code', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }}
          title={tab === 'cotizaciones' ? 'Cotizaciones' : 'Ventas pendientes'}
          rows={filtered}
          columns={columns}
          pageSize={15}
          searchable
          compact
          sizeInFooter
          loading={loading}
          onRowClick={(r) => setDetail(r)}
        />
      </section>

      {/* Modal detalle */}
      <Modal
        open={!!detail}
        title={detail ? `${detail.code} — ${detail.tipo === 'cotizacion' ? 'Cotización' : 'Venta pendiente'}` : ''}
        width="lg"
        onClose={() => setDetail(null)}
        footer={
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            {detail && detail.status !== 'anulada' && detail.status !== 'convertida' && (
              <>
                <Button variant="primary" onClick={() => { convertir(detail); setDetail(null); }}>▶ Convertir en venta</Button>
                <Button onClick={() => { openEdit(detail); setDetail(null); }}>✏️ Editar</Button>
              </>
            )}
            <Button onClick={() => setDetail(null)}>Cerrar</Button>
          </div>
        }
      >
        {detail && (
          <div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12, fontSize: 13 }}>
              <div><strong>Cliente:</strong> {detail.customer_name || 'Varios'}</div>
              <div><strong>Documento:</strong> {detail.customer_document || '—'}</div>
              <div><strong>Teléfono:</strong> {detail.customer_phone || '—'}</div>
              <div><strong>Estado:</strong> <Badge type={STATUS_COLORS[detail.status]}>{detail.status}</Badge></div>
              <div><strong>Creado:</strong> {new Date(detail.created_at).toLocaleString('es-PE')}</div>
              <div><strong>Válido hasta:</strong> {detail.valid_until || '—'}</div>
            </div>
            {detail.notes && (
              <div style={{ fontSize: 12, padding: 8, background: 'var(--panel-2, #f8f9fa)', borderRadius: 6, marginBottom: 12 }}>
                <strong>Notas:</strong> {detail.notes}
              </div>
            )}
            <table className="std-table" style={{ fontSize: 12 }}>
              <thead>
                <tr><th>#</th><th>Producto</th><th style={{ width: 60 }}>Cant.</th><th style={{ width: 80 }}>P.Unit</th><th style={{ width: 80 }}>Total</th></tr>
              </thead>
              <tbody>
                {asArray(detail.items).map((it, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>{it.name}</td>
                    <td>{it.qty}</td>
                    <td>{moneyFmt(it.unit_price)}</td>
                    <td><strong>{moneyFmt(it.total)}</strong></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><td colSpan="4" style={{ textAlign: 'right' }}>Subtotal</td><td>{moneyFmt(detail.subtotal)}</td></tr>
                <tr><td colSpan="4" style={{ textAlign: 'right' }}>IGV 18%</td><td>{moneyFmt(detail.igv)}</td></tr>
                <tr style={{ fontWeight: 700, borderTop: '2px solid var(--primary)' }}><td colSpan="4" style={{ textAlign: 'right' }}>TOTAL</td><td>{moneyFmt(detail.total)}</td></tr>
              </tfoot>
            </table>
          </div>
        )}
      </Modal>

      {/* Modal crear / editar */}
      <Modal
        open={creating}
        title={editQuote ? `Editar ${editQuote.code}` : (form.tipo === 'cotizacion' ? 'Nueva cotización' : 'Nueva venta pendiente')}
        width="xl"
        onClose={() => setCreating(false)}
        footer={
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            <Button onClick={() => setCreating(false)}>Cancelar</Button>
            <Button variant="primary" onClick={saveForm}>{editQuote ? 'Guardar cambios' : 'Crear'}</Button>
          </div>
        }
      >
        {/* Flujo primario: DOCUMENTO primero → buscar (clientes registrados o
            RENIEC/SUNAT) → los demás datos se rellenan solos. */}
        <div className="form-grid" style={{ marginBottom: 14 }}>
          <Field label="DNI / RUC" hint="Busca primero: si es cliente registrado trae también su teléfono.">
            <div style={{ display: 'flex', gap: 6 }}>
              <input value={form.customer_document} style={{ flex: 1 }}
                onChange={e => setForm(f => ({ ...f, customer_document: e.target.value.replace(/\D+/g, '') }))}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); buscarDocumento(); } }}
                placeholder="8 u 11 dígitos" maxLength={11} inputMode="numeric" />
              <Button size="sm" onClick={buscarDocumento} disabled={lookupBusy}>
                {lookupBusy ? 'Consultando…' : '🔍 Buscar'}
              </Button>
            </div>
          </Field>
          <Field label="Nombre del cliente *"
            hint={form.customer_id ? 'Cliente registrado enlazado ✓' : 'Se rellena al buscar; también puedes escribirlo.'}>
            <SearchableSelect
              freeText
              value={form.customer_name}
              options={customers}
              getValue={c => c.customer_name || ''}
              getLabel={c => c.customer_name || ''}
              getMeta={c => [c.customer_document ? `Doc. ${c.customer_document}` : '', c.phone || ''].filter(Boolean).join(' · ')}
              placeholder="Nombre o razón social…"
              emptyLabel="Sin coincidencias — se guardará tal cual"
              onChange={(v, entry) => setForm(f => entry
                ? { ...f, customer_id: entry.id, customer_name: entry.customer_name || v,
                    customer_document: entry.customer_document || f.customer_document,
                    customer_phone: entry.phone || f.customer_phone }
                : { ...f, customer_id: null, customer_name: v })}
            />
          </Field>
          <Field label="Teléfono">
            <input value={form.customer_phone} onChange={e => setForm(f => ({ ...f, customer_phone: e.target.value }))} placeholder="9 dígitos" maxLength={9} />
          </Field>
          <Field label="Válido hasta">
            <input type="date" value={form.valid_until} onChange={e => setForm(f => ({ ...f, valid_until: e.target.value }))} />
          </Field>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label="Notas">
              <textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} rows={2} placeholder="Observaciones internas o para el cliente" />
            </Field>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <h3 style={{ fontSize: 13, margin: 0 }}>Productos</h3>
          <Button size="sm" onClick={addItem}>+ Fila</Button>
        </div>
        {/* Grilla con cabecera: cada columna con su etiqueta. */}
        <div style={{ display: 'grid', gridTemplateColumns: '26px minmax(180px, 1.1fr) minmax(150px, 1fr) 74px 96px 88px 30px', gap: 6, alignItems: 'center' }}>
          {['#', 'Producto del catálogo', 'Descripción en el documento', 'Cant.', 'P. unit. S/', 'Importe', ''].map((h, i) => (
            <div key={`h${i}`} style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', color: 'var(--muted)', textAlign: i >= 3 && i <= 5 ? 'right' : 'left' }}>{h}</div>
          ))}
          {formItems.map((item, i) => (
            <React.Fragment key={item._key}>
              <span style={{ textAlign: 'center', fontSize: 12, color: 'var(--muted)' }}>{i + 1}</span>
              <select value={item.product_id} onChange={e => updateItem(item._key, 'product_id', e.target.value)}>
                <option value="">— Elegir producto —</option>
                {asArray(products).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <input placeholder="O escribe un nombre libre" value={item.name} onChange={e => updateItem(item._key, 'name', e.target.value)} />
              <input type="number" min="1" value={item.qty} onChange={e => updateItem(item._key, 'qty', +e.target.value)} style={{ textAlign: 'right' }} />
              <input type="number" min="0" step="0.01" value={item.unit_price} onChange={e => updateItem(item._key, 'unit_price', +e.target.value)} style={{ textAlign: 'right' }} />
              <span style={{ fontWeight: 700, color: 'var(--primary)', fontSize: 12, textAlign: 'right' }}>{moneyFmt(Number(item.qty || 0) * Number(item.unit_price || 0))}</span>
              <button className="remove-btn" onClick={() => removeItem(item._key)} disabled={formItems.length === 1}>✕</button>
            </React.Fragment>
          ))}
        </div>

        <div style={{ marginTop: 12, padding: '8px 12px', background: 'var(--panel-2, #f8f9fa)', borderRadius: 8, display: 'flex', gap: 20, justifyContent: 'flex-end', fontSize: 13 }}>
          <div>Subtotal: <strong>{moneyFmt(formTotals.subtotal)}</strong></div>
          <div>IGV 18%: <strong>{moneyFmt(formTotals.igv)}</strong></div>
          <div>Total: <strong style={{ color: 'var(--primary)' }}>{moneyFmt(formTotals.total)}</strong></div>
        </div>
      </Modal>

      {/* Modal de vouchers de pago recibidos por el enlace público */}
      <Modal
        open={!!voucherView}
        title={voucherView ? `💰 Vouchers de ${voucherView.quote.code}` : ''}
        width="lg"
        onClose={() => setVoucherView(null)}
        footer={
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            {voucherView && voucherView.quote.status !== 'anulada' && voucherView.quote.status !== 'convertida' && (
              <Button variant="primary" onClick={() => { const q = voucherView.quote; setVoucherView(null); convertir(q); }}>
                ▶ Convertir en venta
              </Button>
            )}
            <Button onClick={() => setVoucherView(null)}>Cerrar</Button>
          </div>
        }
      >
        {voucherView && (
          voucherView.rows === null ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 12 }}>
              <span className="ph-spinner" aria-hidden="true" style={{ width: 16, height: 16 }} />
              Cargando vouchers…
            </div>
          ) : !voucherView.rows.length ? (
            <div className="state-card info">Aún no llegan vouchers por el enlace de pago de este documento.</div>
          ) : (
            <div style={{ display: 'grid', gap: 12 }}>
              {voucherView.rows.map(v => (
                <div key={v.id} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 10 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5, marginBottom: 8 }}>
                    <Badge type="info">{METODO_PAGO[v.method] || v.method}</Badge>
                    {v.operation_number && <span>Op. <strong>{v.operation_number}</strong></span>}
                    {v.payer_name && <span>· {v.payer_name}</span>}
                    <span style={{ marginLeft: 'auto', color: 'var(--muted)' }}>{new Date(v.created_at).toLocaleString('es-PE')}</span>
                  </div>
                  {v.note && <div style={{ fontSize: 12, marginBottom: 8, color: 'var(--muted)' }}>“{v.note}”</div>}
                  {String(v.file_mime).startsWith('image/')
                    ? <a href={v.file_data} target="_blank" rel="noopener noreferrer" title="Ver en grande">
                        <img src={v.file_data} alt="Voucher de pago" style={{ maxWidth: '100%', maxHeight: 380, borderRadius: 8, border: '1px solid var(--line)', display: 'block' }} />
                      </a>
                    : <Button size="sm" onClick={() => abrirVoucherPdf(v)}>📄 Abrir voucher PDF</Button>}
                </div>
              ))}
            </div>
          )
        )}
      </Modal>

      {menuFilaEl}
      {dialogEl}
    </>
  );
}

export default CotizacionesView;
