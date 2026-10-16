import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { apiFetch, asArray, Badge, Button, DataTable, downloadApiFile, Field, money, useToast, useActiveMicroApps } from '../core/shared.jsx';
import { openPrintWindow } from '../core/impresion.js';
import { Kpi, Modal, useDialog } from '../components/ui.jsx';
import { SpreadsheetImportModal } from '../components/imports/SpreadsheetImportModal.jsx';
import { companyMascot } from '../components/Mascots.jsx';
import { getActiveVertical } from '../verticals/index.js';
import { MICRO_MODE } from '../core/microMode.js';
import { PayablesCalendar } from './PayablesCalendar.jsx';

/**
 * Compras — vertical MARKET. Reabastecer la tienda de forma simple:
 *  · Nueva compra: proveedor + productos (cantidad y costo) → actualiza stock
 *    y lotes automáticamente; al crédito genera cuenta por pagar.
 *  · Historial: compras registradas.
 *  · Cuentas por pagar: lo que le debes a tus proveedores, con abonos.
 * Reutiliza POST /purchases (con auto_update_stock), GET /purchases,
 * GET/POST /purchases/payables. NO borra ni resetea datos.
 */
export function MarketPurchasesView({ toast: toastProp, products = [], setProducts, activeCompany, initialTab}) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  // Mascota/asistente de la empresa (la que eligió en Configuración): Kipu
  // solo si la empresa/vertical la usa — en boticalima es FarmaBot.
  const bot = companyMascot(activeCompany, getActiveVertical(activeCompany).assistant || {});
  const BotMascot = bot.Component;
  // Historial y Cuentas por pagar son VISTAS; Nueva compra es una ACCIÓN y
  // vive en un modal XL — ya no se mezclan en la misma botonera.
  const [tab, setTab] = useState(initialTab === 'payables' ? 'payables' : 'historial');
  const [nuevaCompra, setNuevaCompra] = useState(false);
  // «Compra con foto/PDF» pasó a ser la microapp «compras-ia» (14-09-2026):
  // antes se veía aquí sin depender de ninguna instalación, solo de llegar a
  // esta pantalla por «Cuentas por pagar». El backend ya la exige; se oculta
  // el botón para no ofrecer algo que /vision/invoice va a rechazar con 403.
  const activeMicroApps = useActiveMicroApps(true);
  const compraIaInstalada = activeMicroApps.includes('compras-ia');
  const [exportMenu, setExportMenu] = useState(false);
  const [estadoModal, setEstadoModal] = useState(null); // { order, status }

  const [providers, setProviders] = useState([]);
  const [history, setHistory] = useState([]);
  const [guiaEdit, setGuiaEdit] = useState({ id: null, value: '' }); // edición inline de guía de remisión
  const [payables, setPayables] = useState([]);
  const [payTotals, setPayTotals] = useState({ pending: 0, count: 0 });
  const [loading, setLoading] = useState(false);

  // Formulario de compra
  const [providerId, setProviderId] = useState('');
  const [invoice, setInvoice] = useState('');
  const [paymentMode, setPaymentMode] = useState('contado');
  const [dueDate, setDueDate] = useState('');
  const [lines, setLines] = useState([]);        // { product_id, name, qty, cost, expiry }
  const [pickerQuery, setPickerQuery] = useState('');
  const [saving, setSaving] = useState(false);
  // Alta rápida de proveedor (lo mínimo para Perú: razón social + RUC)
  const [provModal, setProvModal] = useState(null); // { name, ruc, phone }
  const [provSaving, setProvSaving] = useState(false);
  const { dialog, dialogEl } = useDialog();
  const [payModal, setPayModal] = useState(null);   // { ap, amount }
  const [detalle, setDetalle] = useState(null);     // 'loading' | { order, pay? }
  const [payingAp, setPayingAp] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [scanning, setScanning] = useState(false);
  const invoiceFileRef = useRef(null);
  const [scanReview, setScanReview] = useState(null); // { provider, ruc, document, items, imageUrl }
  const [creatingProds, setCreatingProds] = useState(false);
  const [scanPreview, setScanPreview] = useState('');   // object URL de la foto en curso

  const loadProviders = useCallback(() => {
    apiFetch('/providers').then(r => setProviders(asArray(r))).catch(() => {});
  }, []);
  const loadHistory = useCallback(() => {
    setLoading(true);
    apiFetch('/purchases').then(r => setHistory(asArray(r))).catch(() => {}).finally(() => setLoading(false));
  }, []);
  const loadPayables = useCallback(() => {
    apiFetch('/purchases/payables').then(r => { setPayables(asArray(r?.rows)); setPayTotals(r?.totals || { pending: 0, count: 0 }); }).catch(() => {});
  }, []);
  useEffect(() => { loadProviders(); loadHistory(); loadPayables(); }, [loadProviders, loadHistory, loadPayables]);

  /* ── Armar la compra ─────────────────────────────────────────────────── */
  const pickerResults = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return [];
    const chosen = new Set(lines.map(l => l.product_id));
    return asArray(products)
      .filter(p => !p.is_service && !chosen.has(p.id) && `${p.name} ${p.barcode || ''} ${p.code || ''}`.toLowerCase().includes(q))
      .slice(0, 8);
  }, [pickerQuery, products, lines]);

  const [lotsByProduct, setLotsByProduct] = useState({}); // { productId: [{lot, expiry, stock}] }
  const addLine = async (p) => {
    setLines(ls => [...ls, { product_id: p.id, name: p.name, qty: 1, cost: Number(p.cost || 0), expiry: '', lot: '__new__', newLot: '' }]);
    setPickerQuery('');
    if (!lotsByProduct[p.id]) {
      try {
        const res = await apiFetch(`/products/${p.id}/lots`);
        const list = asArray(res?.rows || res).map(l => ({
          lot: l.lot || l.lot_number || l.batch_code || '',
          expiry: l.expiry_date || l.expiry || '',
          stock: l.qty_available ?? l.stock ?? l.qty ?? 0,
        })).filter(l => l.lot);
        setLotsByProduct(m => ({ ...m, [p.id]: list }));
      } catch { setLotsByProduct(m => ({ ...m, [p.id]: [] })); }
    }
  };
  const setLine = (i, key, val) => setLines(ls => ls.map((l, idx) => idx === i ? { ...l, [key]: val } : l));
  const removeLine = (i) => setLines(ls => ls.filter((_, idx) => idx !== i));

  const subtotal = useMemo(() => lines.reduce((a, l) => a + Number(l.qty || 0) * Number(l.cost || 0), 0), [lines]);
  const igv = useMemo(() => Math.round(subtotal * 0.18 * 100) / 100, [subtotal]);
  const total = useMemo(() => Math.round((subtotal + igv) * 100) / 100, [subtotal, igv]);
  const isCredit = paymentMode === 'credito';

  const savePurchase = async () => {
    if (!lines.length) { toast('Agrega al menos un producto a la compra.', 'warning'); return; }
    if (lines.some(l => Number(l.qty || 0) <= 0)) { toast('Cada producto necesita una cantidad mayor a cero.', 'warning'); return; }
    if (isCredit && !dueDate) { toast('Una compra al crédito necesita fecha de vencimiento.', 'warning'); return; }
    setSaving(true);
    try {
      const res = await apiFetch('/purchases', {
        method: 'POST',
        body: JSON.stringify({
          provider_id: providerId || undefined,
          invoice: invoice || undefined,
          payment_mode: paymentMode,
          due_date: isCredit ? dueDate : undefined,
          auto_update_stock: true,
          items: lines.map(l => {
            const lot = l.lot === '__new__' ? (l.newLot || '').trim() : l.lot;
            return { product_id: l.product_id, qty: Number(l.qty), cost: Number(l.cost || 0), expiry: l.expiry || undefined, lot: lot || undefined };
          }),
        }),
      });
      toast(`✓ Compra ${res.code || ''} registrada correctamente${isCredit ? ' · cuenta por pagar creada' : ''}.`, 'success');
      setNuevaCompra(false);
      setLines([]); setInvoice(''); setDueDate(''); setProviderId(''); setPaymentMode('contado');
      loadHistory(); loadPayables();
      setTab('historial');
    } catch (err) { toast(err.message || 'No se pudo registrar la compra.', 'error'); }
    finally { setSaving(false); }
  };

  const createProvider = async () => {
    const name = (provModal?.name || '').trim();
    if (!name) { toast('La razón social del proveedor es obligatoria.', 'warning'); return; }
    const ruc = (provModal?.ruc || '').replace(/\D/g, '');
    if (ruc && ruc.length !== 11) { toast('El RUC debe tener 11 dígitos.', 'warning'); return; }
    setProvSaving(true);
    try {
      const created = await apiFetch('/providers', {
        method: 'POST',
        body: JSON.stringify({ name, ruc: ruc || undefined, phone: (provModal.phone || '').trim() || undefined }),
      });
      toast(`Proveedor "${name}" creado.`, 'success');
      await new Promise(r => apiFetch('/providers').then(rows => { setProviders(asArray(rows)); r(); }).catch(r));
      if (created?.id) setProviderId(String(created.id));
      setProvModal(null);
    } catch (err) { toast(err.message || 'No se pudo crear el proveedor.', 'error'); }
    finally { setProvSaving(false); }
  };

  // Confirmar el escaneo: crea los productos marcados y carga la compra.
  const confirmScan = async () => {
    const rv = scanReview;
    const toCreate = rv.items.filter(i => i.create && !i.product_id && (i.name || '').trim());
    setCreatingProds(true);
    try {
      // 1) Crear los productos faltantes
      const created = {};
      for (const it of toCreate) {
        const prod = await apiFetch('/products', {
          method: 'POST',
          body: JSON.stringify({
            name: it.name.trim(),
            cost: Number(it.cost) || 0,
            price: Number(it.price) || Number(it.cost) || 0,
            stock: 0,
            igv_condition: 'gravado',
          }),
        });
        if (prod?.id) created[it.name] = prod.id;
      }
      // 2) Proveedor y documento sugeridos
      if (rv.document) setInvoice(rv.document);
      if (rv.ruc) {
        const prov = providers.find(p => String(p.ruc || '').replace(/\D/g, '') === rv.ruc);
        if (prov) setProviderId(String(prov.id));
        else {
          // Proveedor nuevo: se consulta el RUC con la MISMA API RUC/DNI del
          // sistema (Decolecta → SUNAT) y se crea solo, sin modal de por
          // medio. Si la API no está o no lo encuentra, vale la razón social
          // leída de la factura — y solo sin ninguna de las dos se pregunta.
          let nombre = (rv.provider || '').trim();
          let direccion;
          let validado = false;
          try {
            const sunat = await apiFetch(`/lookup/ruc/${rv.ruc}`);
            if (sunat?.ok && (sunat.razon_social || sunat.customer_name)) {
              nombre = sunat.razon_social || sunat.customer_name;
              direccion = sunat.address || undefined;
              validado = true;
            }
          } catch { /* sin API o RUC no hallado: queda el nombre de la factura */ }
          if (nombre) {
            try {
              const nuevoProv = await apiFetch('/providers', {
                method: 'POST',
                body: JSON.stringify({ name: nombre, ruc: rv.ruc, ...(direccion ? { address: direccion } : {}) }),
              });
              if (nuevoProv?.id) {
                setProviderId(String(nuevoProv.id));
                apiFetch('/providers').then(rows => setProviders(asArray(rows))).catch(() => {});
                toast(validado
                  ? `Proveedor «${nombre}» creado — razón social validada en SUNAT.`
                  : `Proveedor «${nombre}» creado con los datos de la factura.`, 'success');
              }
            } catch { setProvModal({ name: nombre, ruc: rv.ruc, phone: '' }); }
          } else {
            setProvModal({ name: '', ruc: rv.ruc, phone: '' });
          }
        }
      }
      // 3) Cargar todas las líneas (existentes + recién creadas)
      const newLines = rv.items.map(i => {
        const pid = i.product_id || created[i.name] || null;
        // El lote y el vencimiento leídos de la factura viajan a la línea de
        // compra: el lote se crea con esos datos al registrar.
        return pid ? { product_id: pid, name: i.name, qty: Number(i.qty) || 1, cost: Number(i.cost) || 0, expiry: i.expiry || '', lot: '__new__', newLot: i.lot || '' } : null;
      }).filter(Boolean);
      setLines(ls => {
        const have = new Set(ls.map(l => l.product_id));
        return [...ls, ...newLines.filter(m => !have.has(m.product_id))];
      });
      // Condición de pago detectada: al crédito se precarga el modo y su
      // vencimiento — al registrar, la cuenta por pagar se crea sola.
      if (rv.is_credit) {
        setPaymentMode('credito');
        if (rv.due_date) setDueDate(rv.due_date);
      }
      // refrescar catálogo local para futuras búsquedas
      if (toCreate.length && typeof setProducts === 'function') {
        try { const fresh = await apiFetch('/products?with_lots_stock=1'); setProducts(asArray(fresh)); } catch { /* noop */ }
      }
      toast(`${newLines.length} producto(s) cargados${toCreate.length ? ` · ${Object.keys(created).length} creado(s) en el catálogo` : ''}${rv.is_credit ? ' · pago al crédito precargado' : ''}.`, 'success');
      if (scanPreview) { URL.revokeObjectURL(scanPreview); setScanPreview(''); }
      setScanReview(null);
    } catch (err) { toast(err.message || 'No se pudo procesar el escaneo.', 'error'); }
    finally { setCreatingProds(false); }
  };

  /* ── Abono a proveedor (modal) ───────────────────────────────────────── */
  const openPay = (ap) => setPayModal({ ap, amount: (Number(ap.amount) - Number(ap.paid_amount)).toFixed(2) });
  const confirmPay = async () => {
    const { ap, amount } = payModal;
    const val = Number(amount);
    const balance = Number(ap.amount) - Number(ap.paid_amount);
    if (!(val > 0)) { toast('Ingresa un monto válido.', 'warning'); return; }
    if (val > balance + 0.001) { toast(`El abono excede el saldo (${money(balance)}).`, 'warning'); return; }
    setPayingAp(true);
    try {
      await apiFetch(`/purchases/payables/${ap.id}/pay`, { method: 'POST', body: JSON.stringify({ amount: val }) });
      toast('Abono registrado.', 'success');
      setPayModal(null);
      loadPayables();
    } catch (err) { toast(err.message, 'error'); }
    finally { setPayingAp(false); }
  };

  // Exportar historial: Excel (backend) o PDF (impresión del listado)
  const exportExcel = () => downloadApiFile('/reports/purchases/export?export_scope=all', 'compras.xls');
  const exportPdf = () => {
    if (!history.length) { toast('No hay compras para exportar.', 'warning'); return; }
    const esc = (v) => String(v ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const rows = history.map(r => `<tr>
      <td>${esc(r.code || r.id)}</td><td>${esc(r.date || '')}</td>
      <td>${esc(r.supplier || r.provider_name || '—')}</td><td>${esc(r.invoice || '—')}</td>
      <td>${esc(esPay(r.payment_method))}</td><td>${esc(esStatus(r.status))}</td>
      <td style="text-align:right;">S/ ${Number(r.total || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>`).join('');
    const tot = history.reduce((a, r) => a + Number(r.total || 0), 0);
    const html = `<div style="font-family:Arial,sans-serif;padding:14px;">
      <h2 style="color:#b3122e;margin:0 0 8px;">Historial de compras</h2>
      <div style="font-size:11px;color:#555;margin-bottom:8px;">${new Date().toLocaleString('es-PE')} · ${history.length} compras</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead><tr style="background:#b3122e;color:#fff;">
          <th style="padding:6px;text-align:left;">Compra</th><th style="padding:6px;text-align:left;">Fecha</th>
          <th style="padding:6px;text-align:left;">Proveedor</th><th style="padding:6px;text-align:left;">Documento</th>
          <th style="padding:6px;text-align:left;">Pago</th><th style="padding:6px;text-align:left;">Estado</th>
          <th style="padding:6px;text-align:right;">Total</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="6" style="text-align:right;padding:6px;font-weight:800;">TOTAL</td>
          <td style="text-align:right;padding:6px;font-weight:800;color:#b3122e;">S/ ${tot.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr></tfoot>
      </table>
      <style>table td{border-bottom:1px solid #eee;padding:6px;}@media print{@page{margin:12mm;}}</style>
    </div>`;
    openPrintWindow('Historial de compras', html);
  };

  const providerName = (id) => providers.find(p => p.id === id)?.name || '—';

  // 📸 Foto de la factura del proveedor → precarga las líneas de la compra.
  const scanInvoice = async (file) => {
    if (!file) return;
    // Punto 7 (Mejora boticalima): la factura electrónica entra en PDF por el
    // mismo flujo. Un PDF no se puede previsualizar con <img>, así que en ese
    // caso se muestra el nombre del archivo.
    const esPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    const previewUrl = esPdf ? '' : URL.createObjectURL(file);
    setScanPreview(previewUrl);
    setScanning(true);
    try {
      const fd = new FormData();
      fd.append('image', file);
      const res = await apiFetch('/vision/invoice', { method: 'POST', body: fd });
      const found = asArray(res?.items);
      if (!found.length) { toast('No se detectaron productos en el documento. Prueba con un PDF con texto o una foto más nítida.', 'warning'); return; }
      // Abrir revisión: cada ítem se agrega; los que NO están en el catálogo
      // se marcan para crear (el usuario ajusta nombre, costo y precio).
      setScanReview({
        provider: res.provider || '', ruc: res.ruc || '', document: res.document || '',
        payment_terms: res.payment_terms || '', due_date: res.due_date || '',
        is_credit: !!res.is_credit, total: Number(res.total) || 0,
        imageUrl: previewUrl, fileName: file.name || '',
        items: found.map(i => ({
          name: i.matched_name || i.name,
          qty: Number(i.qty) || 1,
          cost: Number(i.cost) || 0,
          lot: i.lot || '',
          expiry: i.expiry || '',
          product_id: i.product_id || null,
          create: !i.product_id,                 // los no encontrados se crean
          price: i.cost ? Math.round(Number(i.cost) * 1.25 * 10) / 10 : 0, // precio sugerido +25%
        })),
      });
    } catch (err) { toast(err.message || 'No se pudo leer la factura.', 'error'); }
    finally {
      setScanning(false);
      if (invoiceFileRef.current) invoiceFileRef.current.value = '';
      // Si no se abrió la revisión (error/sin ítems), libera la URL.
      setTimeout(() => setScanReview(rv => { if (!rv) { URL.revokeObjectURL(previewUrl); setScanPreview(''); } return rv; }), 0);
    }
  };

  // ── Orden de Compra: HTML imprimible / PDF (vista previa antes de registrar
  //    o reimpresión). Usa openPrintWindow → el usuario elige "Guardar como PDF". ──
  const buildOcHtml = ({ code, dateStr, prov, docItems, sub, tax, tot, payLabel, due }) => {
    const esc = (v) => String(v ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const co = activeCompany || {};
    const rows = docItems.map((it, i) => `<tr>
        <td>${i + 1}</td><td>${esc(it.name)}</td>
        <td class="r">${Number(it.qty)}</td>
        <td class="r">S/ ${Number(it.cost).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
        <td class="r">S/ ${(Number(it.qty) * Number(it.cost)).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
      </tr>`).join('');
    return `<div style="font-family:Arial,sans-serif;color:#241a1c;max-width:720px;margin:0 auto;padding:14px;">
      <div style="display:flex;justify-content:space-between;border-bottom:3px solid #b3122e;padding-bottom:8px;">
        <div><div style="font-size:20px;font-weight:800;color:#b3122e;">${esc(co.nombreComercial || co.nombre_comercial || 'PjgFactMarket')}</div>
          <div style="font-size:11px;color:#555;">${esc(co.razonSocial || co.razon_social || '')}${co.ruc ? ' · RUC ' + esc(co.ruc) : ''}</div></div>
        <div style="text-align:right;"><div style="font-size:16px;font-weight:800;">ORDEN DE COMPRA</div>
          <div style="font-size:12px;">${esc(code)}</div><div style="font-size:11px;color:#555;">${esc(dateStr)}</div></div>
      </div>
      <div style="display:flex;justify-content:space-between;margin:10px 0;font-size:12px;">
        <div><b>Proveedor:</b> ${esc(prov || 'Sin proveedor')}</div>
        <div><b>Pago:</b> ${esc(payLabel)}${due ? ` · Vence ${esc(due)}` : ''}</div>
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead><tr style="background:#b3122e;color:#fff;">
          <th style="padding:6px;text-align:left;">#</th><th style="padding:6px;text-align:left;">Producto</th>
          <th style="padding:6px;text-align:right;">Cant.</th><th style="padding:6px;text-align:right;">Costo</th><th style="padding:6px;text-align:right;">Subtotal</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div style="margin-top:10px;text-align:right;font-size:13px;">
        <div>Subtotal: S/ ${sub.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div><div>IGV (18%): S/ ${tax.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        <div style="font-size:16px;font-weight:800;color:#b3122e;">TOTAL: S/ ${tot.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
      </div>
      <div style="margin-top:40px;display:flex;gap:60px;font-size:11px;color:#555;">
        <div style="flex:1;border-top:1px solid #999;text-align:center;padding-top:4px;">Solicitado por</div>
        <div style="flex:1;border-top:1px solid #999;text-align:center;padding-top:4px;">Autorizado por</div>
      </div>
      <style>@media print{@page{margin:12mm;}} table td{border-bottom:1px solid #eee;padding:6px;} .r{text-align:right;}</style>
    </div>`;
  };

  // Vista previa / PDF de la compra que se está armando (aún no registrada)
  const previewOc = () => {
    if (!lines.length) { toast('Agrega productos antes de generar la orden.', 'warning'); return; }
    const html = buildOcHtml({
      code: 'PROFORMA', dateStr: new Date().toLocaleDateString('es-PE'),
      prov: providerName(Number(providerId)), docItems: lines,
      sub: subtotal, tax: igv, tot: total,
      payLabel: isCredit ? 'Crédito' : 'Contado', due: isCredit ? dueDate : '',
    });
    openPrintWindow('Orden de Compra (vista previa)', html);
  };

  // Detalle de una compra en modal — desde Historial y desde Cuentas por
  // pagar (ahí la fila trae purchase_order_id resuelto por el backend).
  const verDetalle = async (purchaseId, pay = null) => {
    if (!purchaseId) { toast('Esta cuenta no tiene una compra vinculada.', 'warning'); return; }
    setDetalle('loading');
    try {
      const order = await apiFetch(`/purchases/${purchaseId}`);
      let abonos = [];
      if (pay?.id) {
        try { abonos = asArray((await apiFetch(`/purchases/payables/${pay.id}/payments`))?.rows); } catch { /* sin tabla aún */ }
      }
      setDetalle({ order, pay, abonos });
    } catch (err) { setDetalle(null); toast(err.message || 'No se pudo cargar el detalle.', 'error'); }
  };

  // Anulación REAL: revierte stock, cancela la cuenta por pagar (sin abonos)
  // y deja rastro. Nada de anulados cosméticos.
  const anularCompra = async (o) => {
    const ok = await dialog.confirm({
      title: `¿Anular la compra ${o.code || `#${o.id}`}?`,
      text: 'Devuelve al proveedor las unidades que esta compra sumó al stock (lo ya vendido no se toca) y cancela su cuenta por pagar si no tiene abonos. No se puede deshacer.',
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await apiFetch(`/purchases/${o.id}/anular`, { method: 'POST', body: JSON.stringify({}) });
      toast(`Compra anulada · ${r.unidades_revertidas} unidad(es) retiradas del stock`
        + (r.unidades_no_revertidas > 0 ? ` · ${r.unidades_no_revertidas} ya vendidas no se tocaron` : '')
        + (r.cuenta_por_pagar_cancelada ? ' · cuenta por pagar cancelada' : '') + '.', 'success');
      setDetalle(null);
      loadHistory(); loadPayables();
    } catch (err) { toast(err.message || 'No se pudo anular la compra.', 'error'); }
  };

  // Deshacer abonos hechos por error sobre una cuenta por pagar.
  const deshacerAbono = async (r) => {
    const pagado = Number(r.paid_amount) || 0;
    const monto = await dialog.prompt({
      title: `Deshacer abono — ${r.provider_name || 'proveedor'}`,
      label: `Monto a deshacer (abonado S/ ${pagado.toFixed(2)})`,
      type: 'number',
      defaultValue: pagado.toFixed(2),
    });
    if (monto === null) return;
    const val = Number(monto);
    if (!(val > 0) || val > pagado + 0.001) { toast(`Monto inválido (abonado S/ ${pagado.toFixed(2)}).`, 'warning'); return; }
    try {
      await apiFetch(`/purchases/payables/${r.id}/unpay`, { method: 'POST', body: JSON.stringify({ amount: val }) });
      toast(`Abono de ${money(val)} deshecho. El saldo volvió a subir.`, 'success');
      loadPayables();
    } catch (err) { toast(err.message || 'No se pudo deshacer el abono.', 'error'); }
  };

  // Reimprimir una compra ya registrada (carga sus ítems)
  const printOc = async (row) => {
    try {
      const detail = await apiFetch(`/purchases/${row.id}`);
      const its = asArray(detail?.items || detail?.purchase_order_items).map(it => ({
        name: it.product_name || (products.find(p => p.id === it.product_id)?.name) || `Producto ${it.product_id}`,
        qty: it.qty, cost: it.cost,
      }));
      const sub = its.reduce((a, it) => a + Number(it.qty) * Number(it.cost), 0);
      const tax = Math.round(sub * 0.18 * 100) / 100;
      const html = buildOcHtml({
        code: row.code || `#${row.id}`, dateStr: row.date || '',
        prov: row.supplier || row.provider_name || '—', docItems: its,
        sub, tax, tot: Math.round((sub + tax) * 100) / 100,
        payLabel: esPay(row.payment_method), due: row.due_date || '',
      });
      openPrintWindow(`Orden de Compra ${row.code || ''}`, html);
    } catch (err) { toast(`No se pudo abrir la orden: ${err.message}`, 'error'); }
  };
  // Cambiar estado y/o guía de remisión de una orden (PUT tenant-scoped).
  const changeOrder = async (order, patch) => {
    if (patch.status === 'anulado') { anularCompra(order); return; }
    try {
      const res = await apiFetch(`/purchases/${order.id}/status`, { method: 'PUT', body: JSON.stringify(patch) });
      setHistory(prev => prev.map(o => o.id === order.id ? {
        ...o,
        ...(patch.status !== undefined ? { status: res.status } : {}),
        ...(patch.guia_remision !== undefined ? { guia_remision: res.guia_remision } : {}),
      } : o));
      toast('Orden actualizada.', 'success');
    } catch (e) { toast(e.message || 'No se pudo actualizar la orden.', 'warning'); }
  };
  const saveGuia = (order) => { changeOrder(order, { guia_remision: guiaEdit.value.trim() }); setGuiaEdit({ id: null, value: '' }); };
  const ORDER_STATES = [['pendiente', 'Pendiente'], ['parcial', 'Parcial'], ['recibido', 'Recibido'], ['pagado', 'Pagado'], ['anulado', 'Anulado']];
  const stKey = (s) => ({ received: 'recibido', pending: 'pendiente', partial: 'parcial', paid: 'pagado', cancelled: 'anulado', closed: 'recibido', ordered: 'pendiente', draft: 'pendiente' })[String(s || '').toLowerCase()] || String(s || 'recibido').toLowerCase();
  const btnMini = { border: '1px solid var(--line)', borderRadius: 7, background: 'none', cursor: 'pointer', padding: '3px 7px', fontSize: 12, color: 'var(--text)' };

  const ES_STATUS = {
    received: 'Recibido', pending: 'Pendiente', partial: 'Parcial', paid: 'Pagado',
    ordered: 'Ordenado', cancelled: 'Anulado', closed: 'Cerrado', draft: 'Borrador',
    pendiente: 'Pendiente', parcial: 'Parcial', pagado: 'Pagado', recibido: 'Recibido', anulado: 'Anulado',
  };
  const esStatus = (st) => ES_STATUS[String(st || '').toLowerCase()] || (st || '—');
  const esPay = (pm) => /cred/i.test(strip(pm)) ? 'Crédito' : /contad/i.test(strip(pm)) ? 'Contado' : (pm || '—');
  function strip(v) { return String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }

  // Guía de remisión por diálogo (antes era un input incrustado en la fila).
  const editarGuia = async (r) => {
    const g = await dialog.prompt({
      title: `Guía de remisión — ${r.code || `#${r.id}`}`,
      label: 'Número de guía (déjalo vacío para quitarla)',
      defaultValue: r.guia_remision || '',
    });
    if (g === null) return;
    changeOrder(r, { guia_remision: g.trim() });
  };

  // KPIs operativos de cuentas por pagar: cuánto debo, qué vence pronto y
  // qué ya está atrasado — lo que la botica mira antes que nada.
  const kpisPay = useMemo(() => {
    const hoy = new Date().toISOString().slice(0, 10);
    const en7 = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    const acc = { pend: 0, pendN: 0, sem: 0, semN: 0, ven: 0, venN: 0 };
    for (const r of payables) {
      if (r.status === 'pagado') continue;
      const saldo = Number(r.amount) - Number(r.paid_amount);
      if (saldo <= 0.004) continue;
      acc.pend += saldo; acc.pendN += 1;
      if (r.due_date && r.due_date < hoy) { acc.ven += saldo; acc.venN += 1; }
      else if (r.due_date && r.due_date <= en7) { acc.sem += saldo; acc.semN += 1; }
    }
    return acc;
  }, [payables]);

  /* ── Render ──────────────────────────────────────────────────────────── */
  const historyCols = [
    { key: 'code', label: 'Compra', render: r => (
      <><strong>{r.code || `#${r.id}`}</strong>
      <small title="Fecha del documento">{r.date}</small>
      <small className="muted" title="Cuándo se registró en el sistema">reg. {String(r.created_at || '').slice(0, 16).replace('T', ' ')}</small></>
    ) },
    { key: 'supplier', label: 'Proveedor', render: r => r.supplier || r.provider_name || '—' },
    { key: 'invoice', label: 'Documento', render: r => r.invoice || '—' },
    { key: 'payment_method', label: 'Pago', render: r => esPay(r.payment_method) },
    { key: 'total', label: 'Total', render: r => <strong>{money(r.total)}</strong> },
    { key: 'status', label: 'Estado', render: r => {
      const k = stKey(r.status);
      const tone = { recibido: 'success', pagado: 'success', pendiente: 'warning', parcial: 'info', anulado: 'danger' }[k] || 'neutral';
      return <Badge type={tone}>{esStatus(k)}</Badge>;
    } },
    { key: '_acciones', label: '', width: 250, render: r => (
      <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', gap: 4, alignItems: 'center', justifyContent: 'flex-end', width: '100%' }}>
        <Button size="sm" title="Ver el detalle de la compra" onClick={() => verDetalle(r.id)}>🔍 Detalle</Button>
        <Button size="sm" title="Orden de compra imprimible" onClick={() => printOc(r)}>📄 OC</Button>
        <Button size="sm" title={`Guía de remisión${r.guia_remision ? `: ${r.guia_remision}` : ' (agregar)'}`} onClick={() => editarGuia(r)}>✏️</Button>
        {stKey(r.status) !== 'anulado' && (
          <Button size="sm" title="Cambiar estado" onClick={() => setEstadoModal({ order: r, status: stKey(r.status) })}>↻</Button>
        )}
        {stKey(r.status) !== 'anulado' && (
          <Button size="sm" title="Anular compra (revierte stock y cancela la cuenta por pagar)"
            style={{ color: 'var(--danger)' }} onClick={() => anularCompra(r)}>🗑</Button>
        )}
      </span>
    ) },
  ];
  const payableCols = [
    { key: 'provider_name', label: 'Proveedor', render: r => <strong>{r.provider_name || '—'}</strong> },
    { key: 'document', label: 'Documento', render: r => r.document || '—' },
    { key: 'amount', label: 'Total', render: r => money(r.amount) },
    { key: 'paid_amount', label: 'Abonado', render: r => money(r.paid_amount) },
    { key: 'balance', label: 'Saldo', render: r => <strong style={{ color: 'var(--danger)' }}>{money(Number(r.amount) - Number(r.paid_amount))}</strong> },
    { key: 'due_date', label: 'Vence', render: r => {
      const overdue = r.due_date && r.due_date < new Date().toISOString().slice(0, 10) && r.status !== 'pagado';
      return <Badge type={overdue ? 'danger' : 'info'}>{r.due_date || '—'}</Badge>;
    } },
    { key: 'status', label: 'Estado', render: r => <Badge type={r.status === 'pagado' ? 'success' : r.status === 'parcial' ? 'warning' : 'danger'}>{esStatus(r.status)}</Badge> },
    // Acá son pocas acciones: van a la vista, sin menú ⋮ (pedido del usuario).
    { key: 'actions', label: '', width: 200, render: r => (
      <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', gap: 4, alignItems: 'center', justifyContent: 'flex-end', width: '100%' }}>
        <Button size="sm" title="Ver el detalle de la compra" onClick={() => verDetalle(r.purchase_order_id, r)}>🔍 Detalle</Button>
        {Number(r.paid_amount) > 0 && <Button size="sm" title="Deshacer abonos hechos por error" onClick={() => deshacerAbono(r)}>↩</Button>}
        {r.status !== 'pagado' ? <Button size="sm" variant="primary" onClick={() => openPay(r)}>Abonar</Button> : null}
      </span>
    ) },
  ];

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2>🚚 Compras</h2>
          <p className="muted">Gestiona tus compras, proveedores y cuentas pendientes.</p>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button size="sm" onClick={() => setShowImport(true)}>⬆ Importar plantilla</Button>
          <span style={{ position: 'relative', display: 'inline-block' }}>
            <Button size="sm" onClick={() => setExportMenu(v => !v)}>Exportar ▾</Button>
            {exportMenu && (
              <div className="panel" onMouseLeave={() => setExportMenu(false)}
                style={{ position: 'absolute', right: 0, top: '110%', zIndex: 30, minWidth: 130, border: '1px solid var(--line)', boxShadow: '0 10px 26px rgba(0,0,0,.14)', padding: 4 }}>
                {[['⬇ Excel', exportExcel], ['⬇ PDF', exportPdf]].map(([l, fn]) => (
                  <button key={l} type="button" onClick={() => { setExportMenu(false); fn(); }}
                    style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', background: 'transparent', border: 'none', cursor: 'pointer', borderRadius: 6, fontSize: 12.5, color: 'var(--text)' }}>{l}</button>
                ))}
              </div>
            )}
          </span>
          <Button variant="primary" size="sm" onClick={() => setNuevaCompra(true)}>＋ Nueva compra</Button>
        </div>
      </div>

      {/* Historial, Cuentas por pagar y su Calendario son las vistas del módulo.
          El calendario es de la versión COMPLETA: el plan micro ya tiene el suyo
          en Finanzas, con su propio skin, y no se duplica acá. */}
      <div style={{ display: 'flex', gap: 6, margin: '10px 0' }}>
        {[
          ['historial', '📋 Historial'],
          ['payables', `💳 Cuentas por pagar${payTotals.count ? ` (${payTotals.count})` : ''}`],
          ...(MICRO_MODE ? [] : [['calendario', '🗓 Calendario de pagos']]),
        ].map(([k, label]) => (
          <button key={k} className={`pos-sale-chip ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      {/* ── Nueva compra: ACCIÓN en modal XL, no una pestaña ── */}
      <Modal
        open={nuevaCompra} width="xl"
        style={{ width: 'min(1200px, 94vw)', maxWidth: '94vw' }}
        bodyStyle={{ maxHeight: '66vh', overflowY: 'auto' }}
        title="Nueva compra"
        onClose={saving ? undefined : () => setNuevaCompra(false)}
        footer={<>
          <Button onClick={() => setNuevaCompra(false)} disabled={saving}>Cancelar</Button>
          <Button onClick={previewOc} disabled={!lines.length}>👁 Vista previa</Button>
          <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 14 }}>
            <span className="muted" style={{ fontSize: 12 }}>Subtotal {money(subtotal)} · IGV {money(igv)}</span>
            <strong style={{ fontSize: 16 }}>Total {money(total)}</strong>
            <Button variant="primary" onClick={savePurchase} disabled={saving || !lines.length}>
              {saving
                ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><span className="ph-spinner" aria-hidden="true" style={{ width: 14, height: 14 }} />Registrando…</span>
                : (isCredit ? 'Registrar compra al crédito' : 'Registrar compra')}
            </Button>
          </span>
        </>}
      >
        <div>
          <p className="muted" style={{ margin: '0 0 10px', fontSize: 12.5 }}>Registra una compra e incrementa automáticamente el stock.</p>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.05em', color: 'var(--muted)', textTransform: 'uppercase', marginBottom: 6 }}>Datos de la compra</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, alignItems: 'end' }}>
            <Field label="Proveedor">
              <div style={{ display: 'flex', gap: 6 }}>
                <select value={providerId} onChange={e => setProviderId(e.target.value)} style={{ flex: 1 }}>
                  <option value="">— Sin proveedor —</option>
                  {providers.map(p => <option key={p.id} value={p.id}>{p.name}{p.ruc ? ` · ${p.ruc}` : ''}</option>)}
                </select>
                <Button size="sm" onClick={() => setProvModal({ name: '', ruc: '', phone: '' })} title="Registrar nuevo proveedor">＋</Button>
              </div>
            </Field>
            <Field label="N° documento / factura">
              <input value={invoice} onChange={e => setInvoice(e.target.value)} placeholder="F001-123" />
            </Field>
            <Field label="Forma de pago">
              <select value={paymentMode} onChange={e => setPaymentMode(e.target.value)}>
                <option value="contado">Contado</option>
                <option value="credito">Crédito</option>
              </select>
            </Field>
            {isCredit && (
              <Field label="Vence *">
                <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} />
              </Field>
            )}
          </div>

          {compraIaInstalada ? (
            <div style={{ marginTop: 14, border: '1px solid var(--line)', borderRadius: 10, padding: '12px 14px', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 240 }}>
                <strong>✨ Importar factura con IA</strong>
                <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>
                  Sube un PDF o una fotografía y extraemos proveedor, productos, cantidades, lotes y vencimientos automáticamente. Al crédito, precarga la cuenta por pagar.
                </p>
              </div>
              <input ref={invoiceFileRef} type="file" accept="image/*,application/pdf" style={{ display: 'none' }}
                onChange={e => scanInvoice(e.target.files?.[0])} />
              {scanning ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {scanPreview && <img src={scanPreview} alt="factura" style={{ height: 40, borderRadius: 6, border: '1px solid var(--line)', objectFit: 'cover' }} />}
                  <span className="spinner" aria-hidden="true" />
                  <span style={{ fontSize: 12.5, lineHeight: 1.35 }}>
                    <strong>Leyendo la factura con IA…</strong><br />
                    <span className="muted" style={{ fontSize: 11.5 }}>Detectando productos, lotes y condición de pago — unos segundos.</span>
                  </span>
                </div>
              ) : (
                <Button onClick={() => invoiceFileRef.current?.click()}>Seleccionar archivo</Button>
              )}
            </div>
          ) : (
            // Antes este cuadro se veía siempre, sin importar si la empresa
            // tenía la app. Ahora «Compras con Foto o PDF (IA)» es una
            // microapp instalable (14-09-2026): sin instalarla, se avisa en
            // vez de ofrecer un botón que el servidor va a rechazar.
            <div className="state-card info" style={{ marginTop: 14, fontSize: 12.5 }}>
              ✨ Cargar la compra desde una foto o un PDF con IA es la app «Compras con Foto o PDF (IA)».
              Instálala desde Aplicaciones para verla aquí.
            </div>
          )}

          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.05em', color: 'var(--muted)', textTransform: 'uppercase', margin: '16px 0 6px' }}>Productos</div>
          <div style={{ position: 'relative' }}>
            <Field label="Agregar producto manualmente">
              <input value={pickerQuery} onChange={e => setPickerQuery(e.target.value)} placeholder="Buscar por nombre o código de barras…" style={{ width: '100%' }} />
            </Field>
            {pickerResults.length > 0 && (
              <div className="panel" style={{ position: 'absolute', zIndex: 5, width: '100%', maxHeight: 220, overflowY: 'auto', border: '1px solid var(--line)' }}>
                {pickerResults.map(p => (
                  <button key={p.id} type="button" style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', cursor: 'pointer', background: 'transparent', border: 'none' }} onClick={() => addLine(p)}>
                    <strong>{p.name}</strong> <small className="muted">· stock {p.stock ?? 0} · costo {money(p.cost || 0)}</small>
                  </button>
                ))}
              </div>
            )}
          </div>

          <table className="std-table" style={{ marginTop: 12 }}>
            <thead><tr><th>Producto</th><th style={{ width: 80 }}>Cantidad</th><th style={{ width: 100 }}>Costo unit.</th><th title="Puedes incrementar un lote existente (le suma stock) o crear uno nuevo con su vencimiento. Al crédito, la deuda aparece en Cuentas por pagar." style={{ width: 180, cursor: 'help' }}>Lote destino ⓘ</th><th style={{ width: 130 }}>Vencimiento</th><th style={{ width: 90 }}>Subtotal</th><th></th></tr></thead>
            <tbody>
              {lines.map((l, i) => {
                const lots = lotsByProduct[l.product_id] || [];
                const isNew = l.lot === '__new__';
                return (
                <tr key={l.product_id}>
                  <td><strong>{l.name}</strong></td>
                  <td><input type="number" min="0" step="1" value={l.qty} className="qty-input" onChange={e => setLine(i, 'qty', e.target.value)} /></td>
                  <td><input type="number" min="0" step="0.01" value={l.cost} className="qty-input" onChange={e => setLine(i, 'cost', e.target.value)} /></td>
                  <td>
                    <select value={l.lot} onChange={e => setLine(i, 'lot', e.target.value)} style={{ width: '100%' }}>
                      <option value="__new__">➕ Nuevo lote…</option>
                      {lots.map(lt => <option key={lt.lot} value={lt.lot}>{lt.lot} (stock {lt.stock}{lt.expiry ? `, vence ${lt.expiry}` : ''})</option>)}
                    </select>
                    {isNew && <input value={l.newLot} onChange={e => setLine(i, 'newLot', e.target.value)} placeholder="Código del lote (opcional)" style={{ width: '100%', marginTop: 4 }} />}
                  </td>
                  <td><input type="date" value={l.expiry} onChange={e => setLine(i, 'expiry', e.target.value)} disabled={!isNew} title={isNew ? '' : 'El vencimiento lo define el lote existente'} /></td>
                  <td><strong>{money(Number(l.qty || 0) * Number(l.cost || 0))}</strong></td>
                  <td><button className="remove-btn" onClick={() => removeLine(i)} title="Quitar">✕</button></td>
                </tr>
                );
              })}
              {!lines.length && <tr><td colSpan={7} className="empty">Busca y agrega los productos que estás comprando.</td></tr>}
            </tbody>
          </table>

        </div>
      </Modal>

      {tab === 'historial' && (
        <DataTable
          movil={{ tituloCol: 'supplier', subCol: 'code', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }} columns={historyCols} rows={history} sizeInFooter compact emptyLabel={loading ? 'Cargando…' : 'Aún no hay compras registradas.'} />
      )}

      {tab === 'payables' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', margin: '4px 0 8px' }}>
            <div>
              <h3 style={{ margin: 0 }}>Cuentas por pagar</h3>
              <p className="muted" style={{ margin: 0, fontSize: 12 }}>Facturas y compras pendientes de pago.</p>
            </div>
          </div>
          <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 12 }}>
            <div><Kpi title="Total pendiente" value={money(kpisPay.pend)} detail={`${kpisPay.pendN} documento(s)`} tone={kpisPay.pend > 0 ? 'warning' : 'success'} /></div>
            <div><Kpi title="Vence esta semana" value={money(kpisPay.sem)} detail={`${kpisPay.semN} documento(s)`} tone={kpisPay.sem > 0 ? 'warning' : 'neutral'} /></div>
            <div><Kpi title="Vencido" value={money(kpisPay.ven)} detail={`${kpisPay.venN} documento(s)`} tone={kpisPay.ven > 0 ? 'danger' : 'neutral'} /></div>
          </section>
          <DataTable
            movil={{ tituloCol: 'provider_name', subCol: 'document', valorCol: 'balance', valorEtiqueta: 'saldo', bordeCol: 'status' }} columns={payableCols} rows={payables} sizeInFooter compact emptyLabel="No le debes nada a tus proveedores 🎉" />
        </>
      )}

      {/* ── Calendario de pagos (solo versión completa) ──────────────────────
          La tabla de arriba dice CUÁNTO debes; el calendario dice CUÁNDO, deja
          agendar el vencimiento arrastrándolo y avisa por correo antes de que
          llegue. Reutiliza GET /finanzas/calendario y core/finanzas.js — la
          misma aritmética que ya está probada en el plan micro. */}
      {!MICRO_MODE && tab === 'calendario' && (
        <>
          <div style={{ margin: '4px 0 8px' }}>
            <h3 style={{ margin: 0 }}>Calendario de pagos</h3>
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              Qué se paga cada día, si la caja alcanza y a quién avisarle antes de que venza.
            </p>
          </div>
          <PayablesCalendar payables={payables} toast={toast} onChanged={loadPayables} />
        </>
      )}

      {/* Alta rápida de proveedor — lo mínimo requerido en Perú */}
      <Modal
        open={!!provModal}
        title="Nuevo proveedor"
        onClose={() => setProvModal(null)}
        footer={
          <>
            <Button onClick={() => setProvModal(null)}>Cancelar</Button>
            <Button variant="primary" onClick={createProvider} disabled={provSaving}>{provSaving ? 'Guardando…' : 'Crear proveedor'}</Button>
          </>
        }
      >
        {provModal && (
          <div style={{ display: 'grid', gap: 10 }}>
            <Field label="Razón social / Nombre *">
              <input autoFocus value={provModal.name} onChange={e => setProvModal(m => ({ ...m, name: e.target.value }))} placeholder="Distribuidora Los Andes S.A.C." />
            </Field>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <Field label="RUC">
                <input value={provModal.ruc} onChange={e => setProvModal(m => ({ ...m, ruc: e.target.value }))} placeholder="20123456789" maxLength={11} />
              </Field>
              <Field label="Teléfono">
                <input value={provModal.phone} onChange={e => setProvModal(m => ({ ...m, phone: e.target.value }))} placeholder="999 888 777" />
              </Field>
            </div>
            <small className="muted">Con esto basta para comprar. Puedes completar los demás datos luego en Proveedores.</small>
          </div>
        )}
      </Modal>

      {/* Abono a cuenta por pagar */}
      <Modal
        open={!!payModal}
        title={payModal ? `Abonar a ${payModal.ap.provider_name || 'proveedor'}` : ''}
        onClose={() => setPayModal(null)}
        footer={
          <>
            <Button onClick={() => setPayModal(null)}>Cancelar</Button>
            <Button variant="primary" onClick={confirmPay} disabled={payingAp}>{payingAp ? 'Registrando…' : 'Registrar abono'}</Button>
          </>
        }
      >
        {payModal && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div className="state-card info">
              <strong>{payModal.ap.document || 'Documento'}</strong>
              <p style={{ margin: 0 }}>Total {money(payModal.ap.amount)} · Abonado {money(payModal.ap.paid_amount)} · Saldo <b>{money(Number(payModal.ap.amount) - Number(payModal.ap.paid_amount))}</b></p>
            </div>
            <Field label="Monto del abono (S/)">
              <input autoFocus type="number" min="0" step="0.10" value={payModal.amount}
                onChange={e => setPayModal(m => ({ ...m, amount: e.target.value }))} />
            </Field>
          </div>
        )}
      </Modal>

      {dialogEl}

      {/* Cambio de estado — dejó de ser un select permanente en la fila */}
      <Modal
        open={!!estadoModal} title={estadoModal ? `Estado de ${estadoModal.order.code || `#${estadoModal.order.id}`}` : ''}
        onClose={() => setEstadoModal(null)}
        footer={<>
          <Button onClick={() => setEstadoModal(null)}>Cancelar</Button>
          <Button variant="primary" onClick={() => { changeOrder(estadoModal.order, { status: estadoModal.status }); setEstadoModal(null); }}>Guardar</Button>
        </>}
      >
        {estadoModal && (
          <Field label="Nuevo estado" hint="Para anular usa «Anular compra»: esa sí revierte stock y cancela la cuenta por pagar.">
            <select value={estadoModal.status} onChange={e => setEstadoModal(m => ({ ...m, status: e.target.value }))}>
              {ORDER_STATES.filter(([v]) => v !== 'anulado').map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
        )}
      </Modal>

      {/* Detalle de compra — desde Historial y Cuentas por pagar */}
      <Modal
        open={!!detalle} width="xl"
        title={detalle && detalle !== 'loading' ? `Compra ${detalle.order.code || `#${detalle.order.id}`}` : 'Detalle de compra'}
        onClose={() => setDetalle(null)}
        footer={<>
          {detalle && detalle !== 'loading' && stKey(detalle.order.status) !== 'anulado' && (
            <Button onClick={() => anularCompra(detalle.order)} style={{ color: 'var(--danger)', marginRight: 'auto' }}>🗑 Anular compra</Button>
          )}
          {detalle && detalle !== 'loading' && (
            <Button onClick={() => printOc(detalle.order)}>📄 Imprimir OC</Button>
          )}
          <Button variant="primary" onClick={() => setDetalle(null)}>Cerrar</Button>
        </>}
      >
        {detalle === 'loading' ? <p className="muted">Cargando detalle…</p> : detalle && (() => {
          const o = detalle.order;
          const its = asArray(o.items);
          const sub = its.reduce((a, it) => a + Number(it.qty) * Number(it.cost), 0);
          const igvDet = Math.round(sub * 0.18 * 100) / 100;
          const tot = Number(o.total) > 0 ? Number(o.total) : Math.round((sub + igvDet) * 100) / 100;
          const pay = detalle.pay;
          return (
            <>
              <div className="state-card info" style={{ marginBottom: 10 }}>
                <strong>{o.supplier || o.provider_name || 'Sin proveedor'}</strong>
                <p style={{ margin: 0 }}>
                  {o.invoice ? <>Documento <b>{o.invoice}</b> · </> : null}
                  {o.date ? <>Fecha {String(o.date).slice(0, 10)} · </> : null}
                  Pago <b>{esPay(o.payment_method)}</b>{o.due_date ? <> · vence <b>{o.due_date}</b></> : null} · Estado <b>{esStatus(o.status)}</b>
                </p>
                {pay && (
                  <p style={{ margin: '4px 0 0' }}>
                    Cuenta por pagar: <b>{money(pay.amount)}</b> · abonado <b>{money(pay.paid_amount)}</b> · saldo{' '}
                    <b style={{ color: 'var(--danger)' }}>{money(Number(pay.amount) - Number(pay.paid_amount))}</b>
                    {pay.due_date ? <> · vence <b>{pay.due_date}</b></> : null}
                  </p>
                )}
                {(detalle.abonos || []).length > 0 && (
                  <div style={{ marginTop: 6, fontSize: 12 }}>
                    <span className="muted" style={{ fontWeight: 700, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '.04em' }}>Abonos</span>
                    {detalle.abonos.map(a => (
                      <div key={a.id} style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
                        <span className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>{String(a.created_at || '').slice(0, 16).replace('T', ' ')}</span>
                        <b style={{ fontVariantNumeric: 'tabular-nums', color: Number(a.amount) < 0 ? 'var(--danger)' : 'inherit' }}>
                          {Number(a.amount) < 0 ? '−' : ''}{money(Math.abs(Number(a.amount)))}
                        </b>
                        {a.method && <span className="muted">{a.method}</span>}
                        {a.notes && <span className="muted">{a.notes}</span>}
                        {a.user_name && <span className="muted">· {a.user_name}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div style={{ maxHeight: 360, overflowY: 'auto' }}>
                <table className="std-table">
                  <thead><tr><th>Producto</th><th style={{ width: 60 }}>Cant.</th><th style={{ width: 90 }}>Costo</th><th style={{ width: 100 }}>Lote</th><th style={{ width: 100 }}>Vence</th><th style={{ width: 100 }}>Subtotal</th></tr></thead>
                  <tbody>
                    {its.map((it, i) => (
                      <tr key={it.id || i}>
                        <td>{it.product_name}</td>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>{Number(it.qty)}</td>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(it.cost)}</td>
                        <td><small className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>{it.lot || '—'}</small></td>
                        <td><small className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>{it.expiry ? String(it.expiry).slice(0, 10) : '—'}</small></td>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(Number(it.qty) * Number(it.cost))}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr><td colSpan={5} style={{ textAlign: 'right' }}>Subtotal</td><td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(sub)}</td></tr>
                    <tr><td colSpan={5} style={{ textAlign: 'right' }}>IGV 18%</td><td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(igvDet)}</td></tr>
                    <tr><td colSpan={5} style={{ textAlign: 'right' }}><strong>Total</strong></td><td><strong style={{ fontVariantNumeric: 'tabular-nums' }}>{money(tot)}</strong></td></tr>
                  </tfoot>
                </table>
              </div>
            </>
          );
        })()}
      </Modal>

      {/* Revisión del escaneo de factura: crea faltantes y carga la compra */}
      <Modal
        open={!!scanReview}
        width="xl"
        title={`${bot.emoji || '🤖'} Revisar factura escaneada`}
        onClose={() => { if (scanPreview) { URL.revokeObjectURL(scanPreview); setScanPreview(''); } setScanReview(null); }}
        footer={
          <>
            <Button onClick={() => setScanReview(null)}>Cancelar</Button>
            <Button variant="primary" onClick={confirmScan} disabled={creatingProds}>
              {creatingProds
                ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><span className="ph-spinner" aria-hidden="true" style={{ width: 14, height: 14 }} />Creando productos…</span>
                : 'Crear faltantes y cargar compra'}
            </Button>
          </>
        }
      >
        {scanReview && (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 40%) 1fr', gap: 14, alignItems: 'start' }}>
            {/* Factura escaneada (izquierda) */}
            <div style={{ position: 'sticky', top: 0 }}>
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:6 }}>
                <div style={{ background:`${bot.color}14`, borderRadius:12, padding:4 }}><BotMascot size={40} /></div>
                <small className="muted">{bot.name} leyó tu factura.</small>
              </div>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 4 }}>Factura</div>
              {scanReview.imageUrl
                ? <a href={scanReview.imageUrl} target="_blank" rel="noopener noreferrer" title="Ver en grande">
                    <img src={scanReview.imageUrl} alt="Factura escaneada" style={{ width: '100%', borderRadius: 10, border: '1px solid var(--line)', maxHeight: 460, objectFit: 'contain', background: 'var(--panel-2)' }} />
                  </a>
                : <div className="state-card info" style={{ fontSize: 12 }}>📄 {scanReview.fileName || 'Documento PDF'}</div>}
              <small className="muted" style={{ display: 'block', marginTop: 4 }}>Compara con el detalle detectado a la derecha.</small>
            </div>

            {/* Detalle detectado (derecha) */}
            <div>
            <div className="state-card info" style={{ marginBottom: 10 }}>
              <strong>{scanReview.provider || 'Proveedor no detectado'}{scanReview.ruc ? ` · RUC ${scanReview.ruc}` : ''}</strong>
              <p style={{ margin: 0 }}>{scanReview.document ? `Documento ${scanReview.document} · ` : ''}{scanReview.items.length} producto(s) detectado(s). Los marcados <b>"Nuevo"</b> se crearán en tu catálogo.</p>
              {!!scanReview.payment_terms && (
                <p style={{ margin: '4px 0 0' }}>
                  Pago: <b>{scanReview.payment_terms}</b>
                  {scanReview.due_date ? <> · vence <b>{scanReview.due_date}</b></> : null}
                  {scanReview.total > 0 ? <> · total <b>{money(scanReview.total)}</b></> : null}
                  {scanReview.is_credit ? <> — al confirmar, la <b>cuenta por pagar</b> queda precargada.</> : null}
                </p>
              )}
            </div>
            <div style={{ maxHeight: 340, overflowY: 'auto' }}>
              <table className="std-table">
                <thead><tr><th>Producto</th><th style={{ width: 60 }}>Cant.</th><th style={{ width: 90 }}>Costo</th><th style={{ width: 90 }}>Lote</th><th style={{ width: 92 }}>Vence</th><th style={{ width: 90 }}>Precio venta</th><th style={{ width: 70 }}>Estado</th></tr></thead>
                <tbody>
                  {scanReview.items.map((it, i) => (
                    <tr key={i} style={it.create ? { background: 'var(--warning-bg, rgba(194,120,10,.08))' } : undefined}>
                      <td><input value={it.name} style={{ width: '100%' }} onChange={e => setScanReview(rv => ({ ...rv, items: rv.items.map((x, idx) => idx === i ? { ...x, name: e.target.value } : x) }))} /></td>
                      <td><input type="number" min="0" value={it.qty} className="qty-input" onChange={e => setScanReview(rv => ({ ...rv, items: rv.items.map((x, idx) => idx === i ? { ...x, qty: e.target.value } : x) }))} /></td>
                      <td><input type="number" min="0" step="0.01" value={it.cost} className="qty-input" onChange={e => setScanReview(rv => ({ ...rv, items: rv.items.map((x, idx) => idx === i ? { ...x, cost: e.target.value } : x) }))} /></td>
                      <td><small className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>{it.lot || '—'}</small></td>
                      <td><small className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>{it.expiry || '—'}</small></td>
                      <td>{it.create
                        ? <input type="number" min="0" step="0.10" value={it.price} className="qty-input" onChange={e => setScanReview(rv => ({ ...rv, items: rv.items.map((x, idx) => idx === i ? { ...x, price: e.target.value } : x) }))} />
                        : <small className="muted">—</small>}</td>
                      <td>{it.product_id
                        ? <Badge type="success">En catálogo</Badge>
                        : <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                            <input type="checkbox" checked={it.create} onChange={e => setScanReview(rv => ({ ...rv, items: rv.items.map((x, idx) => idx === i ? { ...x, create: e.target.checked } : x) }))} /> Nuevo
                          </label>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <small className="muted">El precio de venta de los nuevos viene sugerido (+25% sobre el costo); ajústalo si quieres. Puedes destildar "Nuevo" para omitir un ítem.</small>
            </div>
          </div>
        )}
      </Modal>

      {/* Importar compras desde Excel/CSV */}
      <SpreadsheetImportModal
        open={showImport}
        onClose={() => setShowImport(false)}
        title="Importar compras desde plantilla"
        description="Descarga la plantilla y complétala: producto, cantidad, costo SIN IGV, lote y vencimiento. Con forma_pago = credito y su vence_pago, la cuenta por pagar se crea sola."
        endpoint="/purchases/import"
        templateEndpoint="/purchases/import/template"
        templateFileName="plantilla_compras.csv"
        onImported={() => { setShowImport(false); loadHistory(); loadPayables(); toast('Compras importadas.', 'success'); }}
      />
    </section>
  );
}
