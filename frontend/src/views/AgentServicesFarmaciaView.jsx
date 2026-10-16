import { useCallback, useEffect, useMemo, useState, apiFetch, downloadApiFile, asArray, Badge, Button, Field, Kpi, money, useToast, getTicketCfg, normalizeSalePayload, htmlEscape } from '../core/shared.jsx';
import { logoParaTicket } from '../core/logoEmpresa.js';
import { printSaleUnified, openPrintWindow } from '../core/impresion.js';
import { navigateTo } from '../core/router.js';

/**
 * Imprime el ticket de la operación. No genera un comprobante nuevo: cada
 * operación ya emitió su Nota de Venta real por el flujo normal de ventas
 * (AgentServiceController::transact -> SaleController::store), así que esto
 * reimprime ESA venta y por lo tanto respeta la serie/correlativo de nota de
 * venta configurada para la empresa. Mismo camino que el botón "Ticket" del
 * reporte de ventas (SalesReportView::printTicketById).
 */
async function printOperationTicket(saleId, toast) {
  if (!saleId) { toast?.('Esta operación no generó comprobante (comisión en cero).', 'warning'); return; }
  try {
    const payload = await apiFetch(`/reports/sales/${saleId}`);
    const sale = normalizeSalePayload(payload) || payload;
    await printSaleUnified(sale, sale?.cashier || sale?.cashier_name || 'Cajero', getTicketCfg(), toast);
  } catch (err) {
    toast?.(`No se pudo abrir el ticket: ${err?.message || err}`, 'error');
  }
}

/**
 * Voucher de la operación (recarga/efectivo Yape). A diferencia del ticket de
 * venta —que solo muestra la comisión, porque eso es lo único facturado— este
 * comprobante muestra la operación completa: operador/servicio, celular,
 * monto, comisión y total que paga el cliente. Lleva el número de la Nota de
 * Venta para que quede trazable con la serie NV.
 *
 * format 'ticket' = 80mm (o el ancho configurado en la ticketera).
 * format 'a4'     = hoja completa para guardar como PDF.
 */
function voucherRows(tx) {
  const esEgreso = tx.operation === 'cash_out';
  const filas = [
    ['Operación', tx.service_name],
    [esEgreso ? 'Entregado' : 'Monto', money(tx.amount)],
    ['Comisión', money(tx.commission)],
  ];
  if (tx.reference) filas.splice(1, 0, ['Celular / ref.', tx.reference]);
  return filas;
}

/**
 * Cuerpo del voucher en formato TICKETERA. Usa las clases de ticketCSS
 * (.ticket, .center, .line, .small…) y lo imprime con openPrintWindow, que es
 * el MISMO camino del ticket de venta del POS: así hereda el ancho real
 * configurado en la ticketera (anchoMM), el @page correcto y el auto-print
 * dentro de la ventana. Antes esto traía su propio CSS y salía en A4.
 */
function buildVoucherTicketHTML(tx, company) {
  const logo = logoParaTicket(company);
  const nombre = company?.nombreComercial || company?.nombre_comercial || 'Botica';
  const ruc = company?.ruc || '';
  const dir = company?.direccion || company?.address || '';
  const fecha = tx.created_at ? new Date(tx.created_at).toLocaleString('es-PE') : new Date().toLocaleString('es-PE');
  const total = Number(tx.amount || 0) + Number(tx.commission || 0);
  const esEgreso = tx.operation === 'cash_out';

  return `<div class="ticket">
    ${logo ? `<div class="center"><img src="${htmlEscape(logo)}" alt="" style="max-width:60%;max-height:18mm;object-fit:contain"></div>` : ''}
    <div class="center big">${htmlEscape(nombre)}</div>
    ${ruc ? `<div class="center small">RUC ${htmlEscape(ruc)}</div>` : ''}
    ${dir ? `<div class="center small">${htmlEscape(dir)}</div>` : ''}
    <hr class="line">
    <div class="center medium">${htmlEscape(tx.sale_number || 'COMPROBANTE INTERNO')}</div>
    <hr class="line">
    <table>${voucherRows(tx).map(([k, v]) =>
      `<tr><td>${htmlEscape(k)}</td><td class="right bold">${htmlEscape(v)}</td></tr>`).join('')}
      <tr><td>Fecha</td><td class="right">${htmlEscape(fecha)}</td></tr>
    </table>
    <hr class="line double">
    <table><tr class="total-row">
      <td>${esEgreso ? 'RECIBES' : 'TOTAL'}</td><td class="right">${htmlEscape(money(total))}</td>
    </tr></table>
    <hr class="line">
    <div class="center small">Comprobante de operación</div>
    <div class="center small">¡Gracias por su preferencia!</div>
  </div>`;
}

/** Versión A4 para guardar como PDF (hoja completa, no ticketera). */
function buildVoucherA4HTML(tx, company) {
  const logo = logoParaTicket(company);
  const nombre = company?.nombreComercial || company?.nombre_comercial || 'Botica';
  const ruc = company?.ruc || '';
  const dir = company?.direccion || company?.address || '';
  const fecha = tx.created_at ? new Date(tx.created_at).toLocaleString('es-PE') : new Date().toLocaleString('es-PE');
  const total = Number(tx.amount || 0) + Number(tx.commission || 0);
  const esEgreso = tx.operation === 'cash_out';

  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
<title>${htmlEscape(tx.sale_number || tx.service_name)}</title><style>
  @page { size:A4; margin:18mm }
  body { font-family:'Segoe UI',Arial,sans-serif; color:#0f172a; margin:0 }
  .card { max-width:680px; margin:0 auto; border:1px solid #e2e8f0; border-radius:16px; padding:28px 32px }
  .head { display:flex; align-items:center; gap:18px; border-bottom:2px solid #0f172a; padding-bottom:16px; margin-bottom:20px }
  .head img { max-width:110px; max-height:70px; object-fit:contain }
  h1 { font-size:20px; margin:0 }
  .sub { color:#64748b; font-size:13px; margin:4px 0 0 }
  .doc { display:inline-block; background:#f1f5f9; border-radius:999px; padding:6px 14px; font-weight:800; font-size:13px; margin-bottom:18px }
  table { width:100%; border-collapse:collapse; font-size:14px }
  td { padding:10px 0; border-bottom:1px solid #f1f5f9 }
  td:last-child { text-align:right; font-weight:700 }
  .total { display:flex; justify-content:space-between; margin-top:18px; padding-top:14px; border-top:2px solid #0f172a; font-size:19px; font-weight:800 }
  .pie { color:#94a3b8; font-size:11px; margin-top:22px; text-align:center }
</style></head><body><div class="card">
<div class="head">${logo ? `<img src="${htmlEscape(logo)}" alt="">` : ''}
  <div><h1>${htmlEscape(nombre)}</h1>
  <p class="sub">${ruc ? 'RUC ' + htmlEscape(ruc) : ''}${dir ? ' · ' + htmlEscape(dir) : ''}</p></div></div>
<div class="doc">${htmlEscape(tx.sale_number || 'COMPROBANTE INTERNO')}</div>
<table><tbody>${voucherRows(tx).map(([k, v]) =>
  `<tr><td>${htmlEscape(k)}</td><td>${htmlEscape(v)}</td></tr>`).join('')}
  <tr><td>Fecha</td><td>${htmlEscape(fecha)}</td></tr></tbody></table>
<div class="total"><span>${esEgreso ? 'Recibes del cliente' : 'Total que paga'}</span><span>${htmlEscape(money(total))}</span></div>
<p class="pie">Comprobante de operación · Gracias por su preferencia</p>
</div></body></html>`;
}

function printOperationVoucher(tx, company, format, toast) {
  const titulo = `${tx.service_name} ${tx.sale_number || ''}`.trim();
  if (format === 'ticket') {
    // Mismo motor que el ticket de venta: respeta el ancho de la ticketera.
    const cfg = getTicketCfg();
    const ok = openPrintWindow(titulo, buildVoucherTicketHTML(tx, company), cfg);
    if (!ok) return;
    if (!cfg?.autoPrint) toast?.('Ticket listo: usa Imprimir en la ventana que se abrió.', 'info');
    return;
  }
  const win = window.open('', '_blank');
  if (!win) { toast?.('El navegador bloqueó la ventana de impresión.', 'warning'); return; }
  win.document.write(buildVoucherA4HTML(tx, company));
  win.document.close();
  setTimeout(() => win.print(), 350);
}

/**
 * Recargas Yape — acceso dedicado para farmacias (Recarga Yape, Efectivo
 * Yape, Recarga de celular por operador). Reutiliza el mismo backend que
 * el vertical market (AgentServiceController / agent_services /
 * agent_transactions): el principal es un pase de dinero, la comisión es
 * el único ingreso real y se emite como Nota de Venta.
 *
 * Diseño compacto: formulario a la izquierda con grilla 2col, reporte a la
 * derecha con KPIs inline y tabla densa. Se mantiene la identidad visual
 * (púrpura Yape, verde comisión, badges, chips existentes).
 */

function monthStartStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function totalsCopy(service) {
  if (!service) return null;
  if (service.operation === 'cash_out') {
    return { montoLabel: 'Lo que entregas al cliente', clienteLabel: 'Recibes por Yape', saleLabel: 'Entregas en efectivo' };
  }
  if (/celular/i.test(service.name)) {
    return { montoLabel: 'Lo que recarga el cliente', clienteLabel: 'Cliente paga total', saleLabel: 'Recargas en celular' };
  }
  return { montoLabel: 'Lo que mandas por Yape', clienteLabel: 'Cliente paga total', saleLabel: 'Sale de tu Yape' };
}

const isCelularService = sv => /celular/i.test(sv?.name || '');

const MODE_COPY = {
  yape: { title: 'Recargas Yape', badge: '💜', reportTitle: 'REPORTE DE RECARGAS YAPE', exportPrefix: 'recargas_yape', empty: 'Sin servicios de Yape configurados.' },
  celular: { title: 'Recarga de Celular', badge: '📶', reportTitle: 'REPORTE DE RECARGA DE CELULAR', exportPrefix: 'recarga_celular', empty: 'Sin operadores configurados.' },
};

/* ── Mini components ─────────────────────────────────────────────────────── */

function SummaryCard({ name, count, principal, commission }) {
  return (
    <div style={styles.summaryCard}>
      <div style={styles.summaryName}>{name}</div>
      <div style={styles.summaryMeta}>{count} ops · {money(principal)}</div>
      <div style={styles.summaryComm}>+{money(commission)}</div>
    </div>
  );
}

function EmptyState({ icon, text }) {
  return (
    <div style={styles.emptyState}>
      <span style={{ fontSize: 22 }}>{icon}</span>
      <span>{text}</span>
    </div>
  );
}

/* ── Main component ──────────────────────────────────────────────────────── */

export function AgentServicesFarmaciaView({ toast: toastProp, activeCompany, currentUser, mode = 'yape' }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  const modeCopy = MODE_COPY[mode] || MODE_COPY.yape;

  const [services, setServices] = useState([]);
  const [cashSession, setCashSession] = useState(null);
  const [loadingCash, setLoadingCash] = useState(true);

  const [form, setForm] = useState({ service_id: null, doc_type_id: '', client_phone: '', doc_type: 'dni', client_document: '', client_name: '', amount: '', reference: '', payment_method: 'efectivo', commission: '' });
  const [looking, setLooking] = useState(false);
  const [found, setFound] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lastTx, setLastTx] = useState(null); // última operación, para reimprimir su voucher

  const [filters, setFilters] = useState({ date_from: monthStartStr(), date_to: todayStr() });
  const [txData, setTxData] = useState({ rows: [], totals: { count: 0, principal: 0, commission: 0 } });
  const [loadingTx, setLoadingTx] = useState(false);

  const loadServices = useCallback(async () => {
    try { setServices(asArray(await apiFetch('/agent/services')).filter(s => s.active)); }
    catch (err) { toast(`No se pudieron cargar los servicios: ${err.message}`, 'warning'); }
  }, [toast]);

  const loadCash = useCallback(async () => {
    setLoadingCash(true);
    try { setCashSession(await apiFetch('/cash/current')); }
    catch { setCashSession({ status: 'closed' }); }
    finally { setLoadingCash(false); }
  }, []);

  const loadTx = useCallback(async (f) => {
    setLoadingTx(true);
    try {
      const qs = new URLSearchParams({ date_from: f.date_from, date_to: f.date_to, type: mode }).toString();
      setTxData(await apiFetch(`/agent/transactions?${qs}`));
    } catch (err) {
      toast(`No se pudo cargar el reporte: ${err.message}`, 'warning');
    } finally {
      setLoadingTx(false);
    }
  }, [toast, mode]);

  useEffect(() => { loadServices(); loadCash(); }, [loadServices, loadCash]);
  useEffect(() => { loadTx(filters); }, [loadTx, filters]);

  const visibleServices = useMemo(
    () => services.filter(sv => (mode === 'celular') === isCelularService(sv)),
    [services, mode]
  );
  const visibleRows = txData.rows;
  const visibleTotals = txData.totals;

  const selected = visibleServices.find(s => s.id === form.service_id) || null;
  const isCashOpen = cashSession?.status === 'open';
  const copy = totalsCopy(selected);

  // Comisión sugerida por el servicio (siempre en soles; el porcentaje queda
  // solo como respaldo para servicios antiguos configurados así).
  const suggestedCommission = useMemo(() => {
    if (!selected) return 0;
    return selected.commission_type === 'porcentaje'
      ? Math.round((Number(form.amount || 0) * Number(selected.commission_value) / 100) * 100) / 100
      : Number(selected.commission_value);
  }, [selected, form.amount]);

  // El cajero puede editarla: si tocó el campo (commission !== ''), manda ese
  // valor; si no, va la sugerida.
  const commission = form.commission === '' || form.commission === null || form.commission === undefined
    ? suggestedCommission
    : Number(form.commission);

  const clienteTotal = Number(form.amount || 0) + commission;

  const byType = useMemo(() => {
    const groups = {};
    for (const r of visibleRows) {
      const key = r.service_name;
      if (!groups[key]) groups[key] = { name: key, count: 0, principal: 0, commission: 0 };
      groups[key].count += 1;
      groups[key].principal += Number(r.amount || 0);
      groups[key].commission += Number(r.commission || 0);
    }
    return Object.values(groups);
  }, [visibleRows]);

  const lookupDni = async () => {
    const doc = (form.client_document || '').trim();
    if (doc.length !== 8) { toast('El DNI debe tener 8 dígitos.', 'error'); return; }
    setLooking(true);
    setFound(false);
    try {
      const res = await apiFetch(`/lookup/dni/${doc}`);
      if (!res || res.ok === false) { toast(res?.error || 'No se encontró el documento.', 'error'); return; }
      setForm(f => ({ ...f, client_name: res.customer_name || res.full_name || f.client_name }));
      setFound(true);
    } catch (err) {
      toast(err?.message || 'No se pudo consultar el documento.', 'error');
    } finally {
      setLooking(false);
    }
  };

  const submit = async () => {
    if (!selected) { toast('Elige un tipo de operación.', 'warning'); return; }
    if (Number(form.amount || 0) <= 0) { toast('Ingresa un monto válido.', 'warning'); return; }
    if (!isCashOpen) { toast('Abre caja antes de registrar operaciones.', 'warning'); return; }
    setBusy(true);
    try {
      const res = await apiFetch('/agent/transactions', {
        method: 'POST',
        body: JSON.stringify({
          service_id: selected.id,
          amount: Number(form.amount),
          reference: form.client_phone || form.reference || undefined,
          customer_name: form.client_name || undefined,
          customer_document: form.client_document || undefined,
          cash_session_id: cashSession.id,
          payment_method: isCelularService(selected) ? form.payment_method : undefined,
          commission, // editable por el cajero, siempre en soles
        }),
      });
      toast(`${selected.name} registrada · comisión S/ ${Number(res.commission).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${res.doc_type === 'boleta' ? 'Boleta' : 'Nota de Venta'})`, 'success');
      setForm({ service_id: null, client_phone: '', doc_type: 'dni', client_document: '', client_name: '', amount: '', reference: '', payment_method: 'efectivo', commission: '' });
      setFound(false);
      // Datos completos de la operación recién hecha, para su voucher.
      const nuevaTx = {
        service_name: selected.name,
        operation: selected.operation,
        reference: form.client_phone || form.reference || '',
        amount: Number(form.amount),
        commission: Number(res.commission),
        sale_number: res.sale_number || null,
        sale_id: res.sale_id || null,
        created_at: new Date().toISOString(),
      };
      setLastTx(nuevaTx);
      // Impresión automática si la ticketera está configurada para eso
      // (misma preferencia que usa el POS); si no, quedan los botones.
      if (getTicketCfg()?.autoPrint) printOperationVoucher(nuevaTx, activeCompany, 'ticket', toast);
      loadTx(filters);
    } catch (err) {
      toast(err?.message || 'No se pudo registrar la operación.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const exportExcel = async () => {
    try {
      const qs = new URLSearchParams({ date_from: filters.date_from, date_to: filters.date_to, type: mode }).toString();
      await downloadApiFile(`/agent/transactions/export?${qs}`, `${modeCopy.exportPrefix}_${filters.date_from}_${filters.date_to}.xls`);
    } catch (err) {
      toast(`Error al exportar: ${err.message || err}`, 'error');
    }
  };

  const printReport = () => {
    const w = window.open('', '_blank');
    if (!w) return;
    const rows = visibleRows.map(r => `\n      <tr>\n        <td>${new Date(r.created_at).toLocaleString('es-PE')}</td>\n        <td>${r.service_name}</td>\n        <td>${r.reference || ''}</td>\n        <td>${money(r.amount)}</td>\n        <td>${money(r.commission)}</td>\n      </tr>`).join('');
    const byTypeRows = byType.map(g => `\n      <tr><td>${g.name}</td><td>${g.count}</td><td>${money(g.principal)}</td><td>${money(g.commission)}</td></tr>`).join('');
    w.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${modeCopy.reportTitle}</title>
      <style>body{font-family:Arial,sans-serif;padding:20px} h1{font-size:16px;margin:0} table{width:100%;border-collapse:collapse;margin-top:12px} th,td{border:1px solid #ccc;padding:5px 8px;font-size:12px;text-align:left} th{background:#f3f3f3}</style>
      </head><body>
      <h1>${activeCompany?.nombreComercial || activeCompany?.nombre_comercial || 'Botica'}</h1>
      <div>RUC: ${activeCompany?.ruc || '-'}</div>
      <h2>${modeCopy.reportTitle} ${filters.date_from} al ${filters.date_to}</h2>
      <p>Operaciones: ${visibleTotals.count} · Total movido: ${money(visibleTotals.principal)} · Total comisiones: ${money(visibleTotals.commission)}</p>
      <h3>Resumen por tipo</h3>
      <table><thead><tr><th>Tipo</th><th>Ops.</th><th>Total Monto</th><th>Total Comisión</th></tr></thead><tbody>${byTypeRows}</tbody></table>
      <h3>Detalle de operaciones</h3>
      <table><thead><tr><th>Fecha/Hora</th><th>Tipo</th><th>Referencia</th><th>Monto</th><th>Comisión</th></tr></thead><tbody>${rows}</tbody></table>
      <p style="margin-top:16px;font-size:11px;color:#888">Generado el ${new Date().toLocaleString('es-PE')} · ${currentUser?.name || ''}</p>
      </body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 350);
  };

  return (
    <div style={styles.root}>
      {/* El título ya lo muestra el shell (breadcrumb + encabezado); acá solo
          queda el estado de caja, que no se repite en ningún otro lado. */}
      {!loadingCash && (
        <div style={styles.header}>
          <span className={`badge ${isCashOpen ? 'success' : 'warning'}`}>
            {isCashOpen ? '● Caja abierta' : '○ Caja cerrada'}
          </span>
        </div>
      )}

      <div className="agent-layout" style={styles.layout}>
        {/* ── Left: Formulario ── */}
        <div className="panel" style={styles.formPanel}>
          <div style={styles.formHeader}>
            <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)' }}>Nueva Operación</span>
          </div>

          {!loadingCash && !isCashOpen && (
            <div style={styles.cashWarning}>
              <div style={styles.cashWarningIcon}>🔓</div>
              <div>
                <div style={styles.cashWarningTitle}>Caja cerrada</div>
                <div style={styles.cashWarningText}>Abre tu turno para registrar operaciones</div>
              </div>
              <button className="btn sm primary" onClick={() => { navigateTo('cash'); }}>Ir a Caja</button>
            </div>
          )}

          {/* Service chips */}
          <div style={styles.chipRow}>
            {visibleServices.map(sv => (
              <button
                key={sv.id}
                className={`pos-sale-chip ${form.service_id === sv.id ? 'active' : ''}`}
                onClick={() => setForm(f => ({ ...f, service_id: sv.id }))}
              >
                {sv.operation === 'cash_out' ? '💵' : isCelularService(sv) ? '📶' : '💜'} {sv.name}
              </button>
            ))}
            {!visibleServices.length && <small className="muted">{modeCopy.empty}</small>}
          </div>

          {selected && (
            <div className="agent-form-grid" style={styles.formGrid}>
              {/* Row 1: Teléfono + Documento */}
              <Field label="Teléfono del cliente">
                <input
                  value={form.client_phone}
                  onChange={e => setForm(f => ({ ...f, client_phone: e.target.value }))}
                  placeholder="9XXXXXXXX"
                  style={styles.inputCompact}
                />
              </Field>

              <Field label="Documento">
                <div style={styles.docRow}>
                  <select
                    value={form.doc_type}
                    onChange={e => setForm(f => ({ ...f, doc_type: e.target.value }))}
                    style={styles.docType}
                  >
                    <option value="dni">DNI</option>
                  </select>
                  <input
                    value={form.client_document}
                    maxLength={8}
                    onChange={e => { setForm(f => ({ ...f, client_document: e.target.value.replace(/\D/g, ''), client_name: '' })); setFound(false); }}
                    placeholder="12345678"
                    style={styles.docInput}
                  />
                  <button className="btn sm" onClick={lookupDni} disabled={looking} style={styles.lookupBtn}>
                    {looking ? '…' : '🔎'}
                  </button>
                </div>
                {found && <span style={styles.foundHint}>✓ Datos encontrados</span>}
              </Field>

              {/* Row 2: Nombre (full width) */}
              {form.client_name && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <Field label="Nombre del cliente">
                    <input
                      value={form.client_name}
                      onChange={e => setForm(f => ({ ...f, client_name: e.target.value }))}
                      style={styles.inputCompact}
                    />
                  </Field>
                </div>
              )}

              {/* Row 3: Monto + Comisión */}
              <Field label={`💰 Monto${copy?.montoLabel ? ` — ${copy.montoLabel}` : ''}`}>
                <input
                  type="number"
                  min="0"
                  step="0.10"
                  value={form.amount}
                  onChange={e => setForm(f => ({ ...f, amount: e.target.value }))}
                  style={styles.inputCompact}
                />
              </Field>

              <Field label="⚡ Comisión S/">
                <input
                  type="number"
                  min="0"
                  step="0.10"
                  value={form.commission === '' ? suggestedCommission : form.commission}
                  onChange={e => setForm(f => ({ ...f, commission: e.target.value }))}
                  onFocus={e => e.target.select()}
                  style={{ ...styles.inputCompact, color: 'var(--success)', fontWeight: 700 }}
                  title="Editable: la comisión se pacta con el cliente"
                />
              </Field>

              {/* Método de pago del cliente — solo Recarga Celular: acá el
                  cliente elige efectivo o Yape, no hay una cuenta propia fija
                  como en el swap de Yape. */}
              {isCelularService(selected) && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <Field label="¿Cómo te paga el cliente?">
                    <div style={{ display: 'flex', gap: 8 }}>
                      {['efectivo', 'yape'].map(m => (
                        <button
                          key={m}
                          type="button"
                          className={`pos-sale-chip ${form.payment_method === m ? 'active' : ''}`}
                          onClick={() => setForm(f => ({ ...f, payment_method: m }))}
                        >
                          {m === 'yape' ? '📲 Yape' : '💵 Efectivo'}
                        </button>
                      ))}
                    </div>
                  </Field>
                </div>
              )}

              {/* Resumen inline (cuando hay monto) */}
              {Number(form.amount) > 0 && (
                <div style={styles.summaryInline}>
                  <div style={styles.summaryInlineRow}>
                    <span>{copy?.clienteLabel || 'Total cliente'}</span>
                    <strong>{money(clienteTotal)}</strong>
                  </div>
                  <div style={styles.summaryInlineRow}>
                    <span style={{ color: 'var(--success)' }}>Tu comisión</span>
                    <strong style={{ color: 'var(--success)' }}>{money(commission)}</strong>
                  </div>
                  <div style={styles.summaryInlineRow}>
                    <span>{copy?.saleLabel || 'Monto operación'}</span>
                    <strong>{money(form.amount)}</strong>
                  </div>
                </div>
              )}

              {/* Row 4: Observación (full width) */}
              <div style={{ gridColumn: '1 / -1' }}>
                <Field label="Observación">
                  <input
                    value={form.reference}
                    onChange={e => setForm(f => ({ ...f, reference: e.target.value }))}
                    placeholder="Notas adicionales…"
                    style={styles.inputCompact}
                  />
                </Field>
              </div>

              {/* Submit */}
              <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 8 }}>
                <button
                  className="btn primary full"
                  onClick={submit}
                  disabled={busy || !isCashOpen}
                  style={{ height: 40, fontSize: 13, flex: 1 }}
                >
                  {busy ? 'Registrando…' : '✓ Registrar operación'}
                </button>
                {lastTx && (
                  <>
                    <button
                      className="btn"
                      onClick={() => printOperationVoucher(lastTx, activeCompany, 'ticket', toast)}
                      style={{ height: 40, fontSize: 13, whiteSpace: 'nowrap' }}
                      title="Imprimir la última operación en ticketera (80mm)"
                    >🖨 Ticket</button>
                    <button
                      className="btn"
                      onClick={() => printOperationVoucher(lastTx, activeCompany, 'a4', toast)}
                      style={{ height: 40, fontSize: 13, whiteSpace: 'nowrap' }}
                      title="Abrir la última operación en A4 para guardar como PDF"
                    >📄 PDF</button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ── Right: Reporte ── */}
        <div style={styles.rightCol}>
          {/* Filtros */}
          <div className="panel agent-filter-bar" style={styles.filterBar}>
            <div className="agent-filter-fields" style={styles.filterFields}>
              <Field label="Desde">
                <input type="date" value={filters.date_from} onChange={e => setFilters(f => ({ ...f, date_from: e.target.value }))} />
              </Field>
              <Field label="Hasta">
                <input type="date" value={filters.date_to} onChange={e => setFilters(f => ({ ...f, date_to: e.target.value }))} />
              </Field>
            </div>
            <div className="agent-filter-actions" style={styles.filterActions}>
              <button className="btn sm" onClick={() => loadTx(filters)} disabled={loadingTx}>Filtrar</button>
              <button className="btn sm" onClick={exportExcel}>📊 Excel</button>
              <button className="btn sm" onClick={printReport}>🖨 Imprimir</button>
            </div>
          </div>

          {/* KPIs inline */}
          <div className="agent-kpi-row" style={styles.kpiRow}>
            <div style={styles.kpiItem}>
              <span style={styles.kpiLabel}>Operaciones</span>
              <strong style={styles.kpiValue}>{visibleTotals.count}</strong>
            </div>
            <div style={styles.kpiDivider} />
            <div style={styles.kpiItem}>
              <span style={styles.kpiLabel}>Total movido</span>
              <strong style={styles.kpiValue}>{money(visibleTotals.principal)}</strong>
            </div>
            <div style={styles.kpiDivider} />
            <div style={styles.kpiItem}>
              <span style={styles.kpiLabel}>Tus ganancias</span>
              <strong style={{ ...styles.kpiValue, color: 'var(--success)' }}>{money(visibleTotals.commission)}</strong>
            </div>
          </div>

          {/* Resumen por tipo */}
          {byType.length > 0 && (
            <div className="agent-summary-grid" style={styles.summaryGrid}>
              {byType.map(g => (
                <SummaryCard key={g.name} {...g} />
              ))}
            </div>
          )}

          {/* Tabla de operaciones */}
          <div className="panel" style={styles.tablePanel}>
            <div style={styles.tableHead}>
              <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--text)' }}>
                📋 Operaciones del período
              </span>
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                {visibleRows.length} registro{visibleRows.length !== 1 ? 's' : ''}
              </span>
            </div>

            {loadingTx ? (
              <EmptyState icon="⏳" text="Cargando…" />
            ) : !visibleRows.length ? (
              <EmptyState icon="📥" text="Sin operaciones en este período" />
            ) : (
              <div className="table-scroll">
                <table className="std-table" style={{ fontSize: 12 }}>
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Tipo</th>
                      <th>Referencia</th>
                      <th style={{ textAlign: 'right' }}>Monto</th>
                      <th style={{ textAlign: 'right' }}>Comisión</th>
                      <th style={{ textAlign: 'center' }}>Ticket</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map(r => (
                      <tr key={r.id}>
                        <td>
                          <span>{new Date(r.created_at).toLocaleDateString('es-PE')}</span>
                          <small style={{ display: 'block', color: 'var(--muted)', fontSize: 10 }}>
                            {new Date(r.created_at).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}
                          </small>
                        </td>
                        <td>
                          <Badge type={r.operation === 'cash_out' ? 'warning' : 'info'}>{r.service_name}</Badge>
                        </td>
                        <td style={{ color: 'var(--muted)' }}>{r.reference || '—'}</td>
                        <td style={{ textAlign: 'right', fontWeight: 600 }}>{money(r.amount)}</td>
                        <td style={{ textAlign: 'right', color: 'var(--success)', fontWeight: 700 }}>+{money(r.commission)}</td>
                        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                          <button
                            className="btn"
                            style={{ padding: '3px 7px', fontSize: 11 }}
                            onClick={() => printOperationVoucher(r, activeCompany, 'ticket', toast)}
                            title="Imprimir en ticketera (80mm)"
                          >🖨</button>
                          <button
                            className="btn"
                            style={{ padding: '3px 7px', fontSize: 11, marginLeft: 4 }}
                            onClick={() => printOperationVoucher(r, activeCompany, 'a4', toast)}
                            title="Abrir en hoja A4 para guardar como PDF"
                          >📄</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Styles (compact, clean) ─────────────────────────────────────────────── */

const styles = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
  },

  /* Header */
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  },
  headerTitle: {
    margin: 0,
    fontSize: 15,
    fontWeight: 800,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
  },
  headerBadge: {
    fontSize: 18,
  },

  /* Layout principal */
  layout: {
    display: 'grid',
    gridTemplateColumns: 'minmax(420px, 520px) 1fr',
    gap: 10,
    alignItems: 'start',
  },

  /* Formulario (left) */
  formPanel: {
    padding: 0,
    overflow: 'hidden',
  },
  formHeader: {
    padding: '10px 14px 8px',
    borderBottom: '1.5px solid var(--line)',
    background: 'var(--panel-2)',
  },
  chipRow: {
    display: 'flex',
    gap: 6,
    flexWrap: 'wrap',
    padding: '8px 14px 0',
  },
  formGrid: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '8px 10px',
    padding: '10px 14px 14px',
  },
  inputCompact: {
    height: 34,
  },
  docRow: {
    display: 'flex',
    gap: 4,
    alignItems: 'center',
  },
  docType: {
    width: 60,
    flexShrink: 0,
    height: 34,
  },
  docInput: {
    flex: 1,
    height: 34,
  },
  lookupBtn: {
    height: 34,
    width: 34,
    padding: 0,
    flexShrink: 0,
    display: 'grid',
    placeItems: 'center',
  },
  foundHint: {
    fontSize: 10,
    color: 'var(--success)',
    marginTop: 2,
    display: 'block',
  },

  /* Cash warning (compact) */
  cashWarning: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 14px',
    margin: '8px 14px',
    borderRadius: 8,
    background: 'var(--warning-bg)',
    border: '1px solid var(--warning-border)',
  },
  cashWarningIcon: {
    fontSize: 20,
    flexShrink: 0,
  },
  cashWarningTitle: {
    fontSize: 12,
    fontWeight: 700,
    color: 'var(--warning)',
  },
  cashWarningText: {
    fontSize: 11,
    color: 'var(--muted)',
  },

  /* Summary inline (debajo de monto/comisión) */
  summaryInline: {
    gridColumn: '1 / -1',
    background: 'var(--info-bg)',
    borderRadius: 8,
    padding: '8px 10px',
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
  },
  summaryInlineRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    fontSize: 12,
  },

  /* Right column */
  rightCol: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    minWidth: 0,
  },

  /* Filter bar */
  filterBar: {
    display: 'flex',
    alignItems: 'flex-end',
    gap: 10,
    padding: '10px 14px',
    flexWrap: 'wrap',
  },
  filterFields: {
    display: 'flex',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  filterActions: {
    display: 'flex',
    gap: 5,
    flexShrink: 0,
  },

  /* KPI row (inline, not cards) */
  kpiRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 0,
    background: 'var(--panel)',
    border: '1.5px solid var(--line)',
    borderRadius: 10,
    padding: '10px 16px',
    boxShadow: 'var(--shadow-sm)',
  },
  kpiItem: {
    flex: 1,
    textAlign: 'center',
    padding: '2px 8px',
  },
  kpiLabel: {
    display: 'block',
    fontSize: 9.5,
    fontWeight: 800,
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    color: 'var(--muted)',
    marginBottom: 2,
  },
  kpiValue: {
    fontSize: 18,
    letterSpacing: '-0.04em',
    lineHeight: 1.1,
    color: 'var(--text)',
  },
  kpiDivider: {
    width: 1,
    height: 28,
    background: 'var(--line)',
    flexShrink: 0,
  },

  /* Summary by type */
  summaryGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
    gap: 6,
  },
  summaryCard: {
    background: 'var(--panel)',
    border: '1.5px solid var(--line)',
    borderRadius: 8,
    padding: '8px 10px',
    minWidth: 0,
  },
  summaryName: {
    fontSize: 11,
    fontWeight: 800,
    color: 'var(--text)',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  summaryMeta: {
    fontSize: 11,
    color: 'var(--muted)',
    marginTop: 1,
  },
  summaryComm: {
    fontSize: 11,
    fontWeight: 700,
    color: 'var(--success)',
  },

  /* Table */
  tablePanel: {
    padding: 0,
    overflow: 'hidden',
  },
  tableHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '10px 14px 8px',
    borderBottom: '1.5px solid var(--line)',
    background: 'var(--panel-2)',
  },

  /* Empty state */
  emptyState: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 6,
    padding: 20,
    color: 'var(--muted)',
    fontSize: 12,
  },
};


