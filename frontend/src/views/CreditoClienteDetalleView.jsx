// Detalle de crédito POR CLIENTE — ruta con estado en la URL.
//
// La lista de créditos responde "qué documentos hay"; esta vista responde
// "cómo viene ESTE cliente": todo lo que compró al crédito en un rango, cuánto
// pagó de cada documento y cuánto le falta.
//
// El objetivo de la pantalla NO es leer un reporte: es decidir y ejecutar una
// cobranza. Por eso la acción primaria se dispara desde la fila del documento y
// el comprobante llega FIJADO al modal — nunca obligando a re-elegirlo, que es
// como se termina abonando al documento equivocado.
//
// El id del cliente y el rango viven en el hash (/creditos/cliente/2?desde=…)
// a propósito: F5 mantiene la pantalla y el enlace se puede compartir.
//
// Reutiliza /receivables/cliente/{id}/reporte-360. El rango filtra documentos y
// abonos — NUNCA la línea de crédito ni la antigüedad, que son fotos de HOY.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, Badge, Button, downloadApiFile, Drawer, Field, money, getTicketCfg, normalizeSalePayload, useToast } from '../core/shared.jsx';
import { useRoute } from '../components/Breadcrumbs.jsx';
import { printAbonoUnified, buildEstadoCuentaHTML, openPrintWindow, printSaleUnified } from '../core/impresion.js';
import { Modal } from '../components/ui.jsx';
// Hoja del módulo (antes vivía en styles.css). ANTES de creditos.css: así se
// conserva el orden de cascada que tenían en la hoja global.
import '../styles/frigo-creditos.css';
import '../styles/creditos.css';
import { useRouteTab } from '../core/routeState.js';

const TONO     = { pagado: 'success', vencido: 'danger', parcial: 'warning', pendiente: 'info' };
const ETIQUETA = { pagado: 'Pagado', vencido: 'Vencido', parcial: 'Parcial', pendiente: 'Por cobrar' };
const tipoDoc  = (t) => ({ nota: 'Nota de venta', nota_venta: 'Nota de venta', boleta: 'Boleta', factura: 'Factura' }[t] || t || '—');

// Toda la pantalla en DD/MM/AAAA. Antes los filtros mostraban 23/08/2025 y la
// tabla 2026-08-18: dos formatos para lo mismo, en la misma pantalla.
const fecha = (iso) => {
  if (!iso) return '—';
  const [a, m, d] = String(iso).slice(0, 10).split('-');
  return (a && m && d) ? `${d}/${m}/${a}` : iso;
};

// Rango por defecto: los últimos 12 meses. Un cliente al crédito se evalúa por
// su año, no por el mes corriente.
const hoyISO = () => new Date().toISOString().slice(0, 10);
const haceMeses = (n) => { const d = new Date(); d.setMonth(d.getMonth() - n); return d.toISOString().slice(0, 10); };

const METODOS = [
  { id: 'efectivo', label: 'Efectivo' },
  { id: 'transferencia', label: 'Transferencia' },
  { id: 'yape', label: 'Yape' },
  { id: 'plin', label: 'Plin' },
  { id: 'tarjeta', label: 'Tarjeta' },
];

// Color por método: liga cada fila del historial con su píldora del desglose
// sin gastar una columna extra.
const COLOR_METODO = {
  transferencia: '#b3122e', yape: '#d92b47', plin: '#7c3aed',
  tarjeta: '#0369a1', efectivo: '#a89296',
};
const colorMetodo = (m) => COLOR_METODO[String(m || '').toLowerCase()] || '#a89296';

// Tramos de antigüedad: clave, etiqueta y color. Se declaran una vez porque
// los usan tanto la cabecera plegada como el cuerpo desplegado.
const TRAMOS = [
  ['al_dia',  'Al día',  '#0f7a4a'],
  ['d1_30',   '1–30 d',  '#b45309'],
  ['d31_60',  '31–60 d', '#c2410c'],
  ['d61_90',  '61–90 d', '#dc2626'],
  ['d90_mas', '+90 d',   '#991b1b'],
];

// Etiquetas de método de pago para mostrar. Las claves son los valores que
// guarda la BD; 'fiado' y 'credito' conviven porque CashSessionController
// normaliza uno al otro.
const ETIQUETA_PAGO = {
  efectivo: 'Efectivo', yape: 'Yape', plin: 'Plin', tarjeta: 'Tarjeta',
  transferencia: 'Transferencia', mixto: 'Pago mixto',
  fiado: 'A crédito', credito: 'A crédito',
};

// Métodos que dejan rastro conciliable: conviene guardar el nº de operación.
const CON_OPERACION = ['transferencia', 'yape', 'plin', 'tarjeta'];

export function CreditoClienteDetalleView({ toast: tp, navigate, routeParams }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const route = useRoute();
  const parentView = route?.parentView || 'creditos_hub';

  const clienteId = routeParams?.id || null;
  const [desde, setDesde] = useState(routeParams?.desde || haceMeses(12));
  const [hasta, setHasta] = useState(routeParams?.hasta || hoyISO());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Pestaña en la ruta: 'credito_cliente_detalle/132' (compras) | '/132/abonos' | '/132/ventas'…
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'credito_cliente_detalle', param: 'subId', fixedParams: { id: clienteId }, tabs: ['compras', 'facturar', 'abonos', 'ventas', 'categorias'], defaultTab: 'compras' });
  const [agingAbierta, setAgingAbierta] = useState(false);
  const [menu, setMenu] = useState(null);           // 'exportar' | 'recordar' | null
  const [editandoCompromiso, setEditandoCompromiso] = useState(null);

  // abono = null (cerrado) | { modo: 'documento' | 'general', … }
  const [abono, setAbono] = useState(null);
  const [pagando, setPagando] = useState(false);
  const [reparto, setReparto] = useState([]);       // modo general
  const [cargandoReparto, setCargandoReparto] = useState(false);
  const [imprimir, setImprimir] = useState(true);   // el que paga en mostrador espera su recibo

  const [recordatorio, setRecordatorio] = useState(null);
  const [enviando, setEnviando] = useState(false);

  const cargar = useCallback(async (d, h) => {
    if (!clienteId) { setLoading(false); return; }
    setLoading(true); setError(null);
    try {
      const qs = new URLSearchParams({ ...(d ? { desde: d } : {}), ...(h ? { hasta: h } : {}) }).toString();
      setData(await apiFetch(`/receivables/cliente/${clienteId}/reporte-360${qs ? `?${qs}` : ''}`));
    } catch (err) {
      setError(err.message || 'No se pudo cargar el detalle del cliente.');
      setData(null);
    } finally { setLoading(false); }
  }, [clienteId]);

  useEffect(() => { cargar(desde, hasta); /* eslint-disable-next-line */ }, [clienteId]);

  const docs = data?.documentos || [];
  const tot  = data?.totales_documentos || {};
  const cli  = data?.cliente || {};
  const cred = data?.credito || {};

  useEffect(() => {
    if (cli.nombre) window.dispatchEvent(new CustomEvent('breadcrumbs:subtitle', { detail: { text: cli.nombre } }));
    return () => window.dispatchEvent(new CustomEvent('breadcrumbs:subtitle', { detail: null }));
  }, [cli.nombre]);

  // ── Resumen de abonos del período, por método ─────────────────────────────
  const resumenAbonos = useMemo(() => {
    const porMetodo = {};
    for (const c of (data?.cobros || [])) {
      const m = (c.method || 'otro').toLowerCase();
      porMetodo[m] = porMetodo[m] || { metodo: m, n: 0, total: 0 };
      porMetodo[m].n += 1;
      porMetodo[m].total += Number(c.amount || 0);
    }
    return Object.values(porMetodo).sort((a, b) => b.total - a.total);
  }, [data]);

  // Historial de ventas y compras por categoría: el PDF de observaciones los
  // pide explícitamente ("ver reporte de ventas, historial de ventas" y "que se
  // detalle por categoría"). El backend ya los devuelve en reporte-360.
  const ventas = data?.ventas || [];
  const categorias = data?.categorias || [];
  // Agrupación por "cliente a facturar" (a nombre de quién salió cada comprobante).
  const porFacturar = data?.por_facturar || [];
  // En el frigorífico la cantidad se vende POR PESO: la columna «Unidades»
  // pasa a ser «Kilos» y se muestra con 2 decimales.
  const esFrigo = String(data?.business_type || '').toLowerCase() === 'frigorifico';
  const rotuloCant = esFrigo ? 'Kilos' : 'Unidades';
  const fmtCant = (v) => esFrigo
    ? Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : Number(v || 0).toLocaleString('es-PE');
  const totalCategorias = categorias.reduce((s, c) => s + Number(c.total || 0), 0);

  const totalAbonos = resumenAbonos.reduce((s, r) => s + r.total, 0);
  const nAbonos     = resumenAbonos.reduce((s, r) => s + r.n, 0);

  // % de la línea utilizado: dice si el cliente está al límite.
  const pctUsado = cred.limite > 0 ? Math.min(100, Math.round((cred.usado / cred.limite) * 100)) : 0;
  const tonoUso  = cred.excedido ? 'danger' : (pctUsado >= 80 ? 'warn' : 'ok');

  const aging = data?.antiguedad || {};
  const totalAging = TRAMOS.reduce((s, [k]) => s + Number(aging[k] || 0), 0);

  // Tramo con más plata: es lo que se muestra con la antigüedad cerrada, para
  // no tener que abrirla solo para saber dónde está el grueso de la deuda.
  const tramoMayor = useMemo(() => {
    let mejor = null;
    for (const [k, label, color] of TRAMOS) {
      const valor = Number(aging[k] || 0);
      if (valor > 0 && (!mejor || valor > mejor.valor)) mejor = { key: k, label, color, valor };
    }
    return mejor;
  }, [aging]);

  const aplicar = () => {
    if (desde && hasta && desde > hasta) { toast('La fecha "desde" no puede ser mayor que "hasta".', 'warning'); return; }
    navigate?.('credito_cliente_detalle', { id: clienteId, desde, hasta });
    cargar(desde, hasta);
  };

  // ── Abono ─────────────────────────────────────────────────────────────────
  const abrirAbono = (doc) => { setReparto([]);
    // El método NO viene elegido: preseleccionar "efectivo" hace que un enter
    // distraído registre un cobro en efectivo que nunca ocurrió.
    setAbono({ modo: 'documento', docId: doc.id, comprobante: doc.comprobante, tipo: doc.tipo,
               emitido: doc.fecha, vence: doc.vence, saldo: doc.saldo,
               amount: '', method: '', operacion: '' });
  };

  // Abono GENERAL: el cliente entrega una suma sin decir de qué documento.
  const abrirAbonoGeneral = () => { setReparto([]);
    setAbono({ modo: 'general', amount: '', method: '', operacion: '' });
  };

  // ── Detalle e impresión de una venta del historial ─────────────────────────
  // Mismo mecanismo que Reportes: /reports/sales/{id} + el ticket unificado del
  // POS, para que el comprobante salga idéntico al del mostrador.
  const [ventaDetalle, setVentaDetalle] = useState(null);

  const verDetalleVenta = async (v) => {
    setVentaDetalle({ cargando: true, numero: v.number || `#${v.id}` });
    try {
      const p = await apiFetch(`/reports/sales/${v.id}`);
      setVentaDetalle({ numero: v.number || `#${v.id}`, sale: normalizeSalePayload(p) });
    } catch (e) {
      setVentaDetalle(null);
      toast(`No se pudo cargar el detalle: ${e.message}`, 'warning');
    }
  };

  const imprimirTicketVenta = async (v) => {
    try {
      const p = await apiFetch(`/reports/sales/${v.id}`);
      const sale = normalizeSalePayload(p);
      await printSaleUnified(sale, sale?.cashier || sale?.cashier_name || 'Cajero', getTicketCfg());
    } catch (e) {
      toast(`No se pudo abrir el ticket: ${e.message}`, 'warning');
    }
  };

  const monto = Number(abono?.amount || 0);
  const saldoTotal = Number(cred.usado || 0);
  const topeModo = abono?.modo === 'general' ? saldoTotal : Number(abono?.saldo || 0);
  const montoInvalido = !!abono && abono.amount !== '' && (monto <= 0 || monto > topeModo + 0.001);
  const saldoResultante = abono?.modo === 'documento'
    ? Math.max(0, Number(abono.saldo || 0) - (monto || 0)) : 0;

  // El reparto lo propone el backend (vencimiento primero, antigüedad de
  // desempate) y acá se puede corregir antes de confirmar.
  useEffect(() => {
    if (abono?.modo !== 'general' || !(monto > 0)) { setReparto([]); return; }
    let vivo = true;
    setCargandoReparto(true);
    const t = setTimeout(async () => {
      try {
        const r = await apiFetch(`/receivables/cliente/${clienteId}/reparto?monto=${monto}`);
        if (vivo) setReparto(r.documentos || []);
      } catch { if (vivo) setReparto([]); }
      finally { if (vivo) setCargandoReparto(false); }
    }, 350);
    return () => { vivo = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abono?.modo, monto, clienteId]);

  const totalAplicado = reparto.reduce((s, d) => s + Number(d.aplica || 0), 0);
  const sinAsignar = Math.max(0, monto - totalAplicado);

  const puedeRegistrar = !!abono && !!abono.method && monto > 0 && !montoInvalido &&
    (abono.modo === 'documento' || (totalAplicado > 0 && sinAsignar < 0.005));

  // Corregir el reparto a mano: si el cliente dijo "esto va a la de junio".
  const cambiarAplica = (docId, valor) => {
    setReparto((rs) => rs.map((d) => {
      if (d.id !== docId) return d;
      const aplica = Math.min(Math.max(0, Number(valor || 0)), Number(d.saldo || 0));
      return { ...d, aplica, queda: Math.max(0, Number(d.saldo || 0) - aplica) };
    }));
  };

  const imprimirRecibo = async (res) => {
    try {
      const aplicaciones = (res.aplicaciones || []).map((a) => {
        const d = docs.find((x) => x.id === a.receivable_id);
        return { comprobante: d ? `${tipoDoc(d.tipo)} ${d.comprobante}` : `#${a.receivable_id}`,
                 saldoAntes: a.saldo_antes, monto: a.monto, saldoDespues: a.saldo_despues };
      });
      // printAbonoUnified despacha a ticketera serie / servidor local / ventana
      // del navegador, y si las dos primeras fallan abre la ventana igual.
      await printAbonoUnified({
        // dd/mm/aaaa hh:mm — 'short' daba "23/08/26, 7:47 a. m.", con año de dos
        // cifras y el meridiano partido, que en 42 columnas queda incómodo.
        fecha: (() => {
          const d = new Date(); const dp = (x) => String(x).padStart(2, '0');
          return `${dp(d.getDate())}/${dp(d.getMonth() + 1)}/${d.getFullYear()} ${dp(d.getHours())}:${dp(d.getMinutes())}`;
        })(),
        cliente: cli.nombre, documentoCliente: cli.documento,
        metodo: METODOS.find((m) => m.id === abono.method)?.label || abono.method,
        operacion: abono.operacion || '',
        aplicaciones, total: res.total,
        deudaAntes: res.deuda_antes, deudaDespues: res.deuda_despues,
      }, null, null, toast);
    } catch (err) {
      // Que falle la impresión NO invalida el abono: ya quedó registrado.
      toast(`Abono registrado, pero no se pudo imprimir: ${err.message}`, 'warning');
    }
  };

  const registrarAbono = async () => {
    if (!puedeRegistrar) return;
    setPagando(true);
    try {
      let res;
      if (abono.modo === 'documento') {
        const r = await apiFetch(`/receivables/${abono.docId}/payments`, {
          method: 'POST',
          body: JSON.stringify({ amount: monto, method: abono.method,
                                 ...(abono.operacion ? { reference: abono.operacion } : {}) }),
        });
        res = { total: monto,
                aplicaciones: [{ receivable_id: abono.docId, monto,
                                 saldo_antes: abono.saldo, saldo_despues: r.balance }],
                deuda_antes: saldoTotal, deuda_despues: Math.max(0, saldoTotal - monto) };
        toast(`Abono registrado en ${abono.comprobante}. Saldo: ${money(r.balance)}.`, 'success');
      } else {
        // Reparto: va en UNA transacción — de a uno dejaría la caja descuadrada
        // si falla el tercero.
        res = await apiFetch(`/receivables/cliente/${clienteId}/abono-multiple`, {
          method: 'POST',
          body: JSON.stringify({
            method: abono.method,
            ...(abono.operacion ? { reference: abono.operacion } : {}),
            aplicaciones: reparto.filter((d) => Number(d.aplica) > 0)
              .map((d) => ({ receivable_id: d.id, amount: Number(d.aplica) })),
          }),
        });
        toast(`Abono de ${money(res.total)} aplicado a ${res.aplicaciones.length} documento${res.aplicaciones.length === 1 ? '' : 's'}.`, 'success');
      }
      if (imprimir) await imprimirRecibo(res);
      setAbono(null); setReparto([]);
      await cargar(desde, hasta);
    } catch (err) {
      toast(err.message || 'No se pudo registrar el abono.', 'warning');
    } finally { setPagando(false); }
  };

  // ── Compromiso de pago ────────────────────────────────────────────────────
  const guardarCompromiso = async (doc, valor) => {
    try {
      await apiFetch(`/receivables/${doc.id}/compromiso`, {
        method: 'PUT', body: JSON.stringify({ promised_date: valor || '' }),
      });
      toast(valor ? `Compromiso registrado para ${doc.comprobante}.` : 'Compromiso quitado.', 'success');
      await cargar(desde, hasta);
    } catch (err) { toast(err.message || 'No se pudo guardar el compromiso.', 'warning'); }
  };

  // ── Exportaciones ─────────────────────────────────────────────────────────
  // Excel: MISMA técnica que el resto del sistema — el backend sirve una tabla
  // HTML como application/vnd.ms-excel y downloadApiFile la baja. Sin librerías.
  const exportExcel = async () => {
    setMenu(null);
    try {
      const qs = new URLSearchParams({ ...(desde ? { desde } : {}), ...(hasta ? { hasta } : {}) }).toString();
      await downloadApiFile(`/receivables/cliente/${clienteId}/export${qs ? `?${qs}` : ''}`,
        `credito_${cli.documento || clienteId}.xls`);
    } catch (err) { toast(err.message || 'No se pudo exportar a Excel.', 'warning'); }
  };

  // Ticket: estado de cuenta del cliente — usa el mismo formato HTML que el
  // ticket de venta (logo + empresa + ticketCSS).
  const exportTicket = () => {
    setMenu(null);
    const cfg = getTicketCfg();
    const html = buildEstadoCuentaHTML(cli, docs, cfg);
    openPrintWindow(`Estado de cuenta ${cli.codigo || ''}`, html, cfg);
  };

  // PDF: igual que los reportes del sistema — ventana con HTML y print del
  // navegador. No usa FPDF porque acá el dato ya está en el cliente.
  const exportPdf = () => {
    setMenu(null);
    const w = window.open('', '_blank');
    if (!w) { toast('El navegador bloqueó la ventana. Permití las ventanas emergentes.', 'warning'); return; }
    const esc = (x) => String(x ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
    const filas = docs.map((d) => `<tr>
      <td>${esc(d.comprobante)}<br><small>${esc(tipoDoc(d.tipo))}</small></td>
      <td>${fecha(d.fecha)}</td>
      <td>${fecha(d.vence)}${d.dias_atraso > 0 ? `<br><small style="color:#b91c1c">${d.dias_atraso} d vencido</small>` : ''}</td>
      <td>${d.compromiso ? fecha(d.compromiso) : '—'}</td>
      <td class="r">${money(d.total)}</td><td class="r">${money(d.pagado)}</td>
      <td class="r"><b>${money(d.saldo)}</b></td></tr>`).join('');
    w.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Crédito ${esc(cli.nombre)}</title>
      <style>body{font-family:Arial,sans-serif;padding:24px;color:#111}
      h1{font-size:19px;margin:0 0 2px} .sub{color:#64748b;font-size:12px;margin:0 0 14px}
      .kpis{display:flex;gap:22px;margin:0 0 16px;font-size:12px} .kpis b{display:block;font-size:16px}
      table{width:100%;border-collapse:collapse;margin-top:6px}
      th,td{border:1px solid #ddd;padding:6px 8px;font-size:11.5px;vertical-align:top}
      th{background:#f3f4f6;text-align:left} .r{text-align:right}
      tfoot td{background:#f3f4f6;font-weight:700}
      h2{font-size:14px;margin:18px 0 4px}</style></head><body>
      <h1>${esc(cli.nombre || '')}</h1>
      <p class="sub">${cli.code ? `${esc(cli.code)} · ` : ''}DNI ${esc(cli.documento || '—')} · Período ${fecha(desde)} — ${fecha(hasta)}</p>
      <div class="kpis">
        <span>Línea<b>${money(cred.limite || 0)}</b></span>
        <span>Saldo pendiente<b>${money(cred.usado || 0)}</b></span>
        <span>Disponible<b>${money(cred.disponible || 0)}</b></span>
        <span>Deuda vencida<b>${money(cred.vencido || 0)}</b></span>
      </div>
      <table><thead><tr><th>Comprobante</th><th>Emitido</th><th>Vence</th><th>Compromiso</th>
      <th class="r">Total</th><th class="r">Pagado</th><th class="r">Falta</th></tr></thead>
      <tbody>${filas}</tbody>
      <tfoot><tr><td colspan="4">Total del período · ${tot.documentos || 0} documentos</td>
      <td class="r">${money(tot.total || 0)}</td><td class="r">${money(tot.pagado || 0)}</td>
      <td class="r">${money(tot.saldo || 0)}</td></tr></tfoot></table>
      ${ventas.length ? `<h2>Historial de ventas</h2>
        <table><thead><tr><th>Fecha</th><th>Comprobante</th><th>Tipo</th><th>Pago</th><th class="r">Total</th></tr></thead>
        <tbody>${ventas.map((v) => `<tr><td>${fecha(v.created_at)}</td><td>${esc(v.number || '')}</td>
          <td>${esc(tipoDoc(v.document_type))}</td>
          <td>${esc(ETIQUETA_PAGO[String(v.payment_method || '').toLowerCase()] || v.payment_method || '')}</td>
          <td class="r">${money(v.total)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td colspan="4">Total ventas · ${data?.totales?.ventas_count || 0}</td>
        <td class="r">${money(data?.totales?.ventas_periodo || 0)}</td></tr></tfoot></table>` : ''}
      ${categorias.length ? `<h2>Qué compra</h2>
        <table><thead><tr><th>Categoría</th><th class="r">${rotuloCant}</th><th class="r">Total</th><th class="r">%</th></tr></thead>
        <tbody>${categorias.map((c) => `<tr><td>${esc(c.categoria)}</td>
          <td class="r">${fmtCant(c.unidades)}</td>
          <td class="r">${money(c.total)}</td>
          <td class="r">${totalCategorias > 0 ? Math.round((Number(c.total) / totalCategorias) * 100) : 0}%</td></tr>`).join('')}</tbody>
        <tfoot><tr><td>Total</td><td class="r">${fmtCant(categorias.reduce((s, c) => s + Number(c.unidades || 0), 0))}${esFrigo ? ' kg' : ''}</td><td class="r">${money(totalCategorias)}</td><td class="r">100%</td></tr></tfoot></table>` : ''}
      </body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 350);
  };

  // ── Recordatorio de cobro ─────────────────────────────────────────────────
  const abrirRecordatorio = (canal) => {
    setMenu(null);
    // Por defecto se marcan los vencidos: son los que urge recordar.
    const conSaldo = docs.filter((d) => d.saldo > 0);
    setRecordatorio({
      canal,
      ids: conSaldo.filter((d) => d.dias_atraso > 0).map((d) => d.id),
      promised_date: '', texto: '', editado: false,
      // Contacto reescribible SOLO para este envío (no toca la ficha):
      // se precarga el registrado y el cajero lo corrige si hace falta.
      email: cli?.email || '', telefono: cli?.telefono || '',
    });
  };

  const docsRecordatorio = (recordatorio?.ids || [])
    .map((id) => docs.find((d) => d.id === id)).filter(Boolean);
  const totalRecordatorio = docsRecordatorio.reduce((s, d) => s + Number(d.saldo || 0), 0);

  // El texto se arma en el backend para que correo y WhatsApp digan lo MISMO.
  useEffect(() => {
    if (!recordatorio || recordatorio.editado || !recordatorio.ids.length) return;
    let vivo = true;
    (async () => {
      try {
        const r = await apiFetch(`/receivables/cliente/${clienteId}/recordatorio`, {
          method: 'POST',
          body: JSON.stringify({ canal: 'preview', receivable_ids: recordatorio.ids,
                                 promised_date: recordatorio.promised_date || '' }),
        });
        if (vivo) setRecordatorio((r0) => r0 ? { ...r0, texto: r.texto || '' } : r0);
      } catch { /* el usuario puede escribirlo a mano */ }
    })();
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordatorio?.ids?.join(','), recordatorio?.promised_date, recordatorio?.editado]);

  const enviarRecordatorio = async () => {
    if (!recordatorio?.ids?.length) { toast('Elige al menos un documento.', 'warning'); return; }
    setEnviando(true);
    try {
      const r = await apiFetch(`/receivables/cliente/${clienteId}/recordatorio`, {
        method: 'POST',
        body: JSON.stringify({ canal: recordatorio.canal, receivable_ids: recordatorio.ids,
                               promised_date: recordatorio.promised_date || '',
                               email: (recordatorio.email || '').trim() }),
      });
      if (recordatorio.canal === 'whatsapp') {
        // Mismo patrón que ExpiringPromosView: enlace wa.me, sin API.
        // Manda el celular escrito en el drawer (solo este envío); si quedó
        // vacío, el registrado en la ficha.
        // Números peruanos: 9 dígitos empezando en 9 → wa.me exige el país (51).
        let tel = String(recordatorio.telefono || r.telefono || '').replace(/\D/g, '');
        if (tel.length === 9 && tel.startsWith('9')) tel = '51' + tel;
        window.open(`https://wa.me/${tel}?text=${encodeURIComponent(recordatorio.texto || r.texto || '')}`,
          '_blank', 'noopener');
        toast('WhatsApp abierto con el mensaje listo para enviar.', 'success');
      } else {
        toast(`Recordatorio enviado a ${r.sent_to}.`, 'success');
      }
      setRecordatorio(null);
      await cargar(desde, hasta);
    } catch (err) { toast(err.message || 'No se pudo generar el recordatorio.', 'warning'); }
    finally { setEnviando(false); }
  };

  if (!clienteId) {
    return (
      <section className="panel span-12">
        <div className="panel-head"><div><h2>Detalle de crédito</h2>
          <p className="muted">Abrí este detalle desde la lista de créditos, eligiendo un cliente.</p></div></div>
        <Button onClick={() => navigate?.(parentView)}>← Volver a créditos</Button>
      </section>
    );
  }

  return (
    <section className="panel span-12 frigo-creditos fc-detalle">
      <div className="fc-head">
        <div>
          <h2>{cli.nombre || 'Cliente'}</h2>
          <p className="muted">
            {/* El código es lo que liga ventas, pagos y créditos a un mismo
                cliente — el identificador del reporte único que pide el PDF. */}
            {cli.code ? <span className="fc-cli-code">{cli.code}</span> : null}
            {cli.documento ? `DNI ${cli.documento} · ` : ''}
            {tot.documentos || 0} documento{(tot.documentos || 0) === 1 ? '' : 's'} en el período
          </p>
        </div>
        {/* Exportar, recordar y abonar actúan sobre EL CLIENTE, así que van
            junto a su nombre y no repartidas por la pantalla. */}
        <div className="fc-head-acts">
          <div className="fc-menu">
            <Button size="sm" onClick={() => setMenu(menu === 'exportar' ? null : 'exportar')} disabled={!docs.length}>
              Exportar ▾
            </Button>
            {menu === 'exportar' && (
              <div className="fc-menu-pop" onMouseLeave={() => setMenu(null)}>
                <button type="button" onClick={exportExcel}>Excel (.xls)</button>
                <button type="button" onClick={exportPdf}>PDF</button>
                <button type="button" onClick={exportTicket}>Ticket (ticketera)</button>
              </div>
            )}
          </div>
          <div className="fc-menu">
            <Button size="sm" onClick={() => setMenu(menu === 'recordar' ? null : 'recordar')}
              disabled={!docs.some((d) => d.saldo > 0)}>
              Recordar cobro ▾
            </Button>
            {menu === 'recordar' && (
              <div className="fc-menu-pop" onMouseLeave={() => setMenu(null)}>
                <button type="button" onClick={() => abrirRecordatorio('whatsapp')} disabled={!cli.telefono}>
                  WhatsApp{!cli.telefono ? ' — sin teléfono' : ''}
                </button>
                <button type="button" onClick={() => abrirRecordatorio('correo')} disabled={!cli.email}>
                  Correo{!cli.email ? ' — sin correo' : ''}
                </button>
              </div>
            )}
          </div>
          {/* Abono GENERAL: el cliente entrega una suma sin decir de qué
              documento. Desde una fila se abre el modo por comprobante. */}
          <Button size="sm" variant="primary" onClick={abrirAbonoGeneral}
            disabled={!docs.some((d) => d.saldo > 0)}>
            Registrar abono
          </Button>
        </div>
      </div>

      {/* Línea y deuda son foto de HOY, no del rango. */}
      <div className="fc-kpis">
        <div className="fc-kpi">
          <span className="fc-kpi-l">Línea de crédito</span>
          <span className="fc-kpi-v">{money(cred.limite || 0)}</span>
          <span className="fc-kpi-n">asignada al cliente</span>
        </div>
        <div className={`fc-kpi ${tonoUso === 'ok' ? '' : tonoUso}`}>
          <span className="fc-kpi-l">Saldo pendiente</span>
          <span className="fc-kpi-v">{money(cred.usado || 0)}</span>
          <div className={`fc-bar ${tonoUso}`}><i style={{ width: `${pctUsado}%` }} /></div>
          <span className="fc-kpi-n">{pctUsado}% de la línea utilizado</span>
        </div>
        <div className="fc-kpi ok">
          <span className="fc-kpi-l">Crédito disponible</span>
          <span className="fc-kpi-v">{money(cred.disponible || 0)}</span>
          <span className="fc-kpi-n">{100 - pctUsado}% libre</span>
        </div>
        <div className={`fc-kpi ${(cred.vencido || 0) > 0 ? 'danger' : 'ok'}`}>
          <span className="fc-kpi-l">Deuda vencida</span>
          <span className="fc-kpi-v">{money(cred.vencido || 0)}</span>
          <span className="fc-kpi-n">
            {(tot.vencidos || 0) > 0
              ? `${tot.vencidos} de ${tot.documentos || 0} documentos`
              : 'sin vencidos'}
          </span>
        </div>
        {esFrigo && (
          <div className="fc-kpi">
            <span className="fc-kpi-l">Kilos del período</span>
            <span className="fc-kpi-v">{fmtCant(tot.kilos || 0)} kg</span>
            <span className="fc-kpi-n">{tot.documentos || 0} documento{(tot.documentos || 0) === 1 ? '' : 's'} al crédito</span>
          </div>
        )}
      </div>

      {/* Antigüedad PLEGABLE. Cerrada conserva el tramo mayor y el vencido:
          colapsarla del todo escondería la señal que dispara la cobranza. */}
      {totalAging > 0 && (
        <div className="fc-plegable">
          <button type="button" className="fc-plegable-cab"
            aria-expanded={agingAbierta}
            onClick={() => setAgingAbierta((v) => !v)}>
            <svg className="fc-caret" width="14" height="14" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
              style={{ transform: agingAbierta ? 'rotate(90deg)' : 'none' }}>
              <polyline points="9 18 15 12 9 6" />
            </svg>
            <span className="fc-plegable-tit">Antigüedad de la deuda</span>
            <span className="fc-plegable-sub">al día de hoy</span>
            <span className="fc-plegable-resumen">
              {tramoMayor && (
                <>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <i className="fc-dot" style={{ background: tramoMayor.color }} />
                    <span className="fc-plegable-sub">Tramo mayor</span>
                    <span style={{ fontSize: 12.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                      {tramoMayor.label} · {money(tramoMayor.valor)}
                    </span>
                  </span>
                  <span className="fc-sep" />
                </>
              )}
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="fc-plegable-sub">Vencido</span>
                <span style={{ fontSize: 13.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums',
                               color: (cred.vencido || 0) > 0 ? '#b91c1c' : '#15803d' }}>
                  {money(cred.vencido || 0)}
                </span>
              </span>
            </span>
          </button>

          {agingAbierta && (
            <div className="fc-plegable-cuerpo">
              <div className="fc-aging">
                {TRAMOS.map(([k, lbl, color]) => {
                  const v = Number(aging[k] || 0);
                  const pct = totalAging > 0 ? Math.round((v / totalAging) * 100) : 0;
                  return (
                    <div key={k}>
                      <small>{lbl}</small>
                      <strong style={{ color: v > 0 ? color : 'var(--muted,#94a3b8)' }}>{v > 0 ? money(v) : '—'}</strong>
                      {v > 0 && (
                        <>
                          <div className="fc-bar"><i style={{ width: `${pct}%`, background: color }} /></div>
                          <span className="fc-aging-pct">
                            {pct}%{tramoMayor?.key === k ? ' · tramo mayor' : ''}
                          </span>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Pestañas: una sola tabla a la vez. El período queda FUERA porque
          filtra a las dos — dentro de una sugeriría que solo afecta a esa. */}
      <div className="fc-tabbar">
        <div className="fc-tabs2">
          <button type="button" className={tab === 'compras' ? 'active' : ''}
            onClick={() => setTab('compras')} aria-pressed={tab === 'compras'}>
            <span className="fc-tab-ico">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
                stroke={tab === 'compras' ? 'var(--primary)' : 'currentColor'}
                strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="8" y1="13" x2="16" y2="13" /><line x1="8" y1="17" x2="13" y2="17" />
              </svg>
            </span>
            <span className="fc-tab-txt">
              <strong>Compras al crédito</strong>
              <small>{tot.documentos || 0} documento{(tot.documentos || 0) === 1 ? '' : 's'} · {money(tot.saldo || 0)} por cobrar</small>
            </span>
          </button>
          {porFacturar.length > 0 && (
          <button type="button" className={tab === 'facturar' ? 'active' : ''}
            onClick={() => setTab('facturar')} aria-pressed={tab === 'facturar'}>
            <span className="fc-tab-ico">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
                stroke={tab === 'facturar' ? 'var(--primary)' : 'currentColor'}
                strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="9" cy="7" r="3" /><path d="M2 21v-2a4 4 0 0 1 4-4h5" />
                <circle cx="17" cy="15" r="3" /><path d="M22 21a3 3 0 0 0-6 0" />
              </svg>
            </span>
            <span className="fc-tab-txt">
              <strong>Por cliente a facturar</strong>
              <small>{porFacturar.length} cliente{porFacturar.length === 1 ? '' : 's'} de facturación</small>
            </span>
          </button>
          )}
          <button type="button" className={tab === 'abonos' ? 'active' : ''}
            onClick={() => setTab('abonos')} aria-pressed={tab === 'abonos'}>
            <span className="fc-tab-ico">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
                stroke={tab === 'abonos' ? 'var(--primary)' : 'currentColor'}
                strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 1v22" />
                <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
              </svg>
            </span>
            <span className="fc-tab-txt">
              <strong>Abonos del período</strong>
              <small>{nAbonos} abono{nAbonos === 1 ? '' : 's'} · {money(totalAbonos)}</small>
            </span>
          </button>
          <button type="button" className={tab === 'ventas' ? 'active' : ''}
            onClick={() => setTab('ventas')} aria-pressed={tab === 'ventas'}>
            <span className="fc-tab-ico">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
                stroke={tab === 'ventas' ? 'var(--primary)' : 'currentColor'}
                strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 3v18h18" /><path d="M7 15l4-5 3 3 5-7" />
              </svg>
            </span>
            <span className="fc-tab-txt">
              <strong>Historial de ventas</strong>
              <small>{data?.totales?.ventas_count || 0} venta{(data?.totales?.ventas_count || 0) === 1 ? '' : 's'} · {money(data?.totales?.ventas_periodo || 0)}</small>
            </span>
          </button>
          <button type="button" className={tab === 'categorias' ? 'active' : ''}
            onClick={() => setTab('categorias')} aria-pressed={tab === 'categorias'}>
            <span className="fc-tab-ico">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
                stroke={tab === 'categorias' ? 'var(--primary)' : 'currentColor'}
                strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" />
                <rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" />
              </svg>
            </span>
            <span className="fc-tab-txt">
              <strong>Qué compra</strong>
              <small>{categorias.length} categoría{categorias.length === 1 ? '' : 's'}</small>
            </span>
          </button>
        </div>

        <div className="fc-periodo">
          <span className="fc-periodo-l">Período</span>
          <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} aria-label="Desde" />
          <span className="muted">—</span>
          <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} aria-label="Hasta" />
          <Button size="sm" variant="primary" onClick={aplicar} disabled={loading}>
            {loading ? 'Cargando…' : 'Aplicar'}
          </Button>
        </div>
      </div>

      {tab === 'compras' && (
        error ? <p className="fc-aviso">{error}</p>
        : loading ? <p className="muted" style={{ padding: 16 }}>Cargando…</p>
        : docs.length === 0
          ? <p className="muted" style={{ fontSize: 13 }}>Este cliente no tiene compras al crédito en el período elegido.</p>
          : (
            <div className="fc-tbl-wrap fc-tbl-scroll">
              <table className="fc-det-tbl">
                <thead>
                  <tr>
                    <th>Comprobante</th><th>Facturado a</th><th>Emitido</th><th>Vence</th><th>Compromiso</th>
                    <th className="r">Total</th><th className="r">Pagado</th><th className="r">Falta</th>
                    {esFrigo && <th className="r">Kilos</th>}
                    <th className="c">Abonos</th><th>Estado</th><th className="r">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {docs.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <strong>{d.comprobante}</strong>
                        <span className="fc-doc-sub">{tipoDoc(d.tipo)}</span>
                      </td>
                      <td>
                        {d.facturado_propio
                          ? <span className="muted" style={{ fontSize: 12 }}>A su nombre</span>
                          : (<><strong style={{ fontSize: 12.5 }}>{d.facturado_a || '—'}</strong>{d.facturado_doc && <span className="fc-doc-sub">{d.facturado_doc}</span>}</>)}
                      </td>
                      <td>{fecha(d.fecha)}</td>
                      <td>
                        {fecha(d.vence)}
                        {d.dias_atraso > 0 && <span className="fc-atraso">{d.dias_atraso} días vencido</span>}
                      </td>
                      {/* Progresivo: un selector de fecha en CADA fila es mucho
                          peso visual para una columna casi siempre vacía. */}
                      <td>
                        {d.saldo <= 0 ? <span className="muted">—</span>
                          : editandoCompromiso === d.id ? (
                            <input type="date" className="fc-compromiso" autoFocus
                              defaultValue={d.compromiso || ''}
                              style={{ width: 140, padding: '4px 6px', fontSize: 12 }}
                              onBlur={() => setEditandoCompromiso(null)}
                              onChange={(e) => { guardarCompromiso(d, e.target.value); setEditandoCompromiso(null); }} />
                          ) : d.compromiso ? (
                            <button type="button" className="fc-compromiso-btn"
                              onClick={() => setEditandoCompromiso(d.id)}
                              title="Cambiar el compromiso de pago">
                              <span className={`fc-compromiso${d.compromiso_incumplido ? ' incumplido' : ''}`}>
                                {fecha(d.compromiso)}
                              </span>
                            </button>
                          ) : (
                            <button type="button" className="fc-compromiso-btn"
                              onClick={() => setEditandoCompromiso(d.id)}
                              title="Registrar compromiso de pago">+ fecha</button>
                          )}
                        {d.compromiso_incumplido && <span className="fc-atraso">no cumplido</span>}
                      </td>
                      <td className="r">{money(d.total)}</td>
                      <td className="r">{money(d.pagado)}</td>
                      <td className="r"><strong>{money(d.saldo)}</strong></td>
                      {esFrigo && <td className="r" style={{ color: '#0e7490', fontWeight: 700 }}>{fmtCant(d.kilos || 0)}</td>}
                      <td className="c">{d.n_abonos || '—'}</td>
                      {/* Estado y acción en columnas separadas: "Cobrar" no es un estado. */}
                      <td>
                        <Badge type={d.dias_atraso > 0 ? 'danger' : (TONO[d.estado] || 'info')}>
                          {d.dias_atraso > 0 ? 'Vencido' : (ETIQUETA[d.estado] || d.estado)}
                        </Badge>
                      </td>
                      <td className="r">
                        <div className="fc-acciones">
                          {d.sale_id &&
                            <Button size="sm" variant="ghost" onClick={() => imprimirTicketVenta({ id: d.sale_id, number: d.comprobante })} title="Ver / imprimir ticket (o guardar PDF)">🖨 Ticket</Button>}
                          {d.saldo > 0 &&
                            <Button size="sm" variant="primary" onClick={() => abrirAbono(d)}>Registrar abono</Button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                  <tr className="fc-det-sum">
                    <td colSpan={5}>
                      <strong>Total del período</strong>
                      <span className="fc-doc-sub">{tot.documentos || 0} documentos{esFrigo && (tot.facturar_a || 0) > 1 ? ` · ${tot.facturar_a} clientes de facturación` : ''}</span>
                    </td>
                    <td className="r">{money(tot.total || 0)}</td>
                    <td className="r">{money(tot.pagado || 0)}</td>
                    <td className="r">{money(tot.saldo || 0)}</td>
                    {esFrigo && <td className="r" style={{ color: '#0e7490' }}>{fmtCant(tot.kilos || 0)} kg</td>}
                    <td className="c">{tot.abonos || 0}</td>
                    <td colSpan={2}>
                      {(tot.vencidos || 0) > 0
                        ? <span style={{ color: '#b91c1c', fontSize: 11.5 }}>{tot.vencidos} vencido{tot.vencidos === 1 ? '' : 's'}</span>
                        : <span className="muted" style={{ fontSize: 11.5 }}>sin vencidos</span>}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )
      )}

      {tab === 'facturar' && !loading && !error && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {porFacturar.length === 0 ? (
            <p className="muted" style={{ fontSize: 13 }}>Sin comprobantes en el período elegido.</p>
          ) : porFacturar.map((g, i) => {
            const maxTotal = Math.max(...porFacturar.map((x) => Number(x.total || 0)), 1);
            return (
              <div key={i} style={{ border: '1px solid var(--line)', borderRadius: 12, background: 'var(--panel)', padding: '12px 14px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ width: 38, height: 38, borderRadius: 10, flex: 'none', display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: 13, background: g.facturado_propio ? 'var(--panel-3,#f4eaea)' : 'rgba(14,116,144,.08)', color: g.facturado_propio ? 'var(--muted)' : '#0e7490' }}>
                    {String(g.nombre || '?').slice(0, 2).toUpperCase()}
                  </div>
                  <div style={{ flex: 1, minWidth: 160 }}>
                    <strong style={{ fontSize: 14 }}>{g.facturado_propio ? `A su nombre — ${g.nombre}` : g.nombre}</strong>
                    <div className="fc-doc-sub">{g.documento || 'Sin documento'}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 20, textAlign: 'right' }}>
                    <div><div style={{ fontWeight: 800, fontSize: 15 }}>{g.ventas}</div><div className="fc-doc-sub">ventas</div></div>
                    {esFrigo && <div><div style={{ fontWeight: 800, fontSize: 15, color: '#0e7490' }}>{fmtCant(g.kilos || 0)}</div><div className="fc-doc-sub">kilos</div></div>}
                    <div><div style={{ fontWeight: 800, fontSize: 15, color: 'var(--primary)' }}>{money(g.saldo || 0)}</div><div className="fc-doc-sub">por cobrar</div></div>
                  </div>
                </div>
                <div style={{ height: 6, borderRadius: 999, background: 'var(--line)', overflow: 'hidden', marginTop: 10 }}>
                  <i style={{ display: 'block', height: '100%', width: `${Math.round((Number(g.total || 0) / maxTotal) * 100)}%`, background: g.facturado_propio ? 'var(--muted-2,#a89296)' : '#0e7490' }} />
                </div>
              </div>
            );
          })}
          <p className="muted" style={{ fontSize: 11.5 }}>La deuda es del cliente; esta vista la desglosa por a nombre de quién salió cada comprobante.</p>
        </div>
      )}

      {tab === 'abonos' && !loading && !error && (
        <>
          {/* Sin esta nota, "pagado" y la suma de abonos no coinciden y parece
              que faltan movimientos. */}
          {(tot.abonos_fuera_rango || 0) > 0 && (
            <p className="fc-aviso">
              Este cliente tiene {tot.abonos_fuera_rango} abono{tot.abonos_fuera_rango === 1 ? '' : 's'} por{' '}
              {money(tot.abonos_fuera_rango_monto || 0)} fuera del período elegido. Ampliá el rango para verlos.
            </p>
          )}

          {/* Desglose por método como PÍLDORAS, no como tabla: son 3-4 valores
              agregados, no un listado. Como tabla en media columna sus importes
              quedaban recortados (373 px disponibles contra 780 necesarios). */}
          {resumenAbonos.length > 0 && (
            <div className="fc-pills" style={{ justifyContent: 'flex-end', marginBottom: 10 }}>
              {resumenAbonos.map((r) => (
                <span key={r.metodo} className="fc-pill">
                  <i className="fc-dot" style={{ background: colorMetodo(r.metodo) }} />
                  <span style={{ textTransform: 'capitalize' }}>{r.metodo}</span>
                  <b>{money(r.total)}</b>
                  <s>{r.n} · {totalAbonos > 0 ? Math.round((r.total / totalAbonos) * 100) : 0}%</s>
                </span>
              ))}
            </div>
          )}

          {(data?.cobros || []).length === 0
            ? <p className="muted" style={{ fontSize: 13 }}>No se registraron abonos en el período elegido.</p>
            : (
              <div className="fc-tbl-wrap fc-tbl-scroll">
                <table className="fc-det-tbl">
                  <thead>
                    <tr>
                      <th>Fecha</th><th>Documento</th><th>Método</th>
                      <th>N.º operación</th><th>Usuario</th><th className="r">Monto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data?.cobros || []).map((c) => (
                      <tr key={c.id}>
                        <td>{fecha(c.created_at)}</td>
                        <td>
                          <strong>{c.comprobante || `#${c.receivable_id}`}</strong>
                          {c.tipo && <span className="fc-doc-sub">{tipoDoc(c.tipo)}</span>}
                        </td>
                        {/* El punto liga la fila con su píldora sin gastar columna. */}
                        <td style={{ textTransform: 'capitalize' }}>
                          <i className="fc-dot" style={{ background: colorMetodo(c.method), marginRight: 7 }} />
                          {c.method || '—'}
                        </td>
                        <td className="muted">{c.referencia || '—'}</td>
                        <td>{c.usuario || '—'}</td>
                        <td className="r"><strong>{money(c.amount)}</strong></td>
                      </tr>
                    ))}
                    <tr className="fc-det-sum">
                      <td colSpan={5}><strong>Total del período</strong></td>
                      <td className="r"><strong>{money(totalAbonos)}</strong></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
        </>
      )}

      {/* Historial de ventas del cliente — pedido del PDF de observaciones.
          Son TODAS sus ventas del período, no solo las fiadas: sirve para ver
          si un cliente que debe igual sigue comprando. */}
      {tab === 'ventas' && !loading && !error && (
        ventas.length === 0
          ? <p className="muted" style={{ fontSize: 13 }}>Este cliente no registra ventas en el período elegido.</p>
          : (
            <div className="fc-tbl-wrap fc-tbl-scroll">
              <table className="fc-det-tbl">
                <thead>
                  <tr>
                    <th>Fecha</th><th>Comprobante</th><th>Tipo</th>
                    <th>Pago</th><th>Estado</th><th className="r">Total</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {ventas.map((v) => (
                    <tr key={v.id}>
                      <td>{fecha(v.created_at)}</td>
                      <td><strong>{v.number || `#${v.id}`}</strong></td>
                      <td>{tipoDoc(v.document_type)}</td>
                      <td>
                        {/* 'fiado' y 'credito' son los valores guardados en BD;
                            al usuario se le muestra "A crédito", como en el
                            resto del sistema (mismo mapeo que los reportes). */}
                        {ETIQUETA_PAGO[String(v.payment_method || '').toLowerCase()] || v.payment_method || '—'}
                      </td>
                      <td>
                        <Badge type={v.status === 'anulado' ? 'danger' : 'success'}>
                          {v.status === 'anulado' ? 'Anulado' : 'Completado'}
                        </Badge>
                      </td>
                      <td className="r"><strong>{money(v.total)}</strong></td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                          <Button size="sm" variant="ghost" onClick={() => verDetalleVenta(v)}>Ver detalle</Button>
                          <Button size="sm" variant="ghost" onClick={() => imprimirTicketVenta(v)}>🖨 Ticket</Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  <tr className="fc-det-sum">
                    <td colSpan={6}>
                      <strong>Total del período</strong>
                      <span className="fc-doc-sub">{data?.totales?.ventas_count || 0} ventas</span>
                    </td>
                    <td className="r"><strong>{money(data?.totales?.ventas_periodo || 0)}</strong></td>
                  </tr>
                </tbody>
              </table>
            </div>
          )
      )}

      {/* Qué compra el cliente, por categoría — pedido del PDF. Responde si la
          deuda viene de su consumo habitual o de una compra puntual. */}
      {tab === 'categorias' && !loading && !error && (
        categorias.length === 0
          ? <p className="muted" style={{ fontSize: 13 }}>
              No hay detalle por categoría en el período. Aparece cuando sus ventas tienen productos cargados.
            </p>
          : (
            <div className="fc-tbl-wrap fc-tbl-scroll">
              <table className="fc-det-tbl">
                <thead>
                  <tr><th>Categoría</th><th className="r">{rotuloCant}</th><th className="r">Total</th><th className="r">%</th></tr>
                </thead>
                <tbody>
                  {categorias.map((c) => {
                    const pct = totalCategorias > 0 ? Math.round((Number(c.total) / totalCategorias) * 100) : 0;
                    return (
                      <tr key={c.categoria}>
                        <td><strong>{c.categoria}</strong></td>
                        <td className="r">{fmtCant(c.unidades)}</td>
                        <td className="r">{money(c.total)}</td>
                        <td className="r">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end' }}>
                            <div className="fc-bar" style={{ width: 70, marginTop: 0 }}>
                              <i style={{ width: `${pct}%`, background: 'var(--primary)' }} />
                            </div>
                            <span style={{ minWidth: 32, textAlign: 'right' }}>{pct}%</span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="fc-det-sum">
                    <td><strong>Total</strong></td>
                    <td className="r"><strong>{fmtCant(categorias.reduce((s, c) => s + Number(c.unidades || 0), 0))}{esFrigo ? ' kg' : ''}</strong></td>
                    <td className="r"><strong>{money(totalCategorias)}</strong></td>
                    <td className="r">100%</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )
      )}

      {/* ── Modal de abono ──────────────────────────────────────────────────
          Dos modos. Entrando desde una fila el comprobante llega FIJADO y el
          selector queda bloqueado: elegir la fila ya fue la decisión, dejarlo
          cambiable reabriría el riesgo de aplicar al documento equivocado. */}
      <Modal
        open={!!abono}
        title="Registrar abono"
        width={abono?.modo === 'general' ? 'lg' : 'md'}
        onClose={() => { setAbono(null); setReparto([]); }}
        footer={abono ? (
          <div className="fc-modal-pie">
            <label className="fc-imprimir">
              <input type="checkbox" checked={imprimir} onChange={(e) => setImprimir(e.target.checked)} />
              Imprimir en ticketera
            </label>
            <Button onClick={() => { setAbono(null); }} disabled={pagando}>Cancelar</Button>
            <Button variant="primary" onClick={registrarAbono} disabled={!puedeRegistrar || pagando}>
              {pagando ? 'Registrando…' : 'Registrar abono'}
            </Button>
          </div>
        ) : null}
      >

      {abono && (
          <div>
            <div className="fc-modo">
              <button type="button" className={abono.modo === 'documento' ? 'on' : ''} disabled>
                A un comprobante
              </button>
              <button type="button" className={abono.modo === 'general' ? 'on' : ''} disabled>
                Abono general
              </button>
            </div>

            {abono.modo === 'documento' && (
              <div className="fc-abono-doc">
                <div style={{ fontWeight: 700, fontSize: 14 }}>{tipoDoc(abono.tipo)} {abono.comprobante}</div>
                <div className="muted" style={{ fontSize: 11.5, marginBottom: 8 }}>
                  Emitida {fecha(abono.emitido)} · vence {fecha(abono.vence)}
                </div>
                <span className="fc-kpi-l">Saldo pendiente</span>
                <div className="fc-kpi-v">{money(abono.saldo)}</div>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <Field label={abono.modo === 'general' ? 'Monto recibido (S/)' : 'Monto a abonar (S/)'}
                error={montoInvalido ? `Debe estar entre S/ 0.01 y ${money(topeModo)}` : null}
                hint={abono.modo === 'general' ? `Deuda total: ${money(saldoTotal)}` : `Máximo: ${money(abono.saldo)}`}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="number" min="0" step="0.01" max={topeModo} value={abono.amount}
                    autoFocus placeholder="0.00"
                    onChange={(e) => { setAbono((a) => ({ ...a, amount: e.target.value })); }} />
                  <Button size="sm" onClick={() => setAbono((a) => ({ ...a, amount: String(topeModo) }))}>Todo</Button>
                </div>
              </Field>

              <Field label="Método de pago">
                <select value={abono.method}
                  onChange={(e) => { setAbono((a) => ({ ...a, method: e.target.value })); }}>
                  <option value="">Seleccionar método…</option>
                  {METODOS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </Field>
            </div>

            {CON_OPERACION.includes(abono.method) && (
              <Field label="N.º de operación (opcional)" hint="Para conciliar después contra el extracto.">
                <input type="text" value={abono.operacion}
                  onChange={(e) => setAbono((a) => ({ ...a, operacion: e.target.value }))} />
              </Field>
            )}

            {abono.modo === 'documento' && monto > 0 && !montoInvalido && (
              <div className="fc-calc">
                <div><span className="muted">Saldo actual</span><span>{money(abono.saldo)}</span></div>
                <div><span className="muted">Abono</span><span style={{ color: '#15803d' }}>− {money(monto)}</span></div>
                <div className="fc-calc-tot"><span>Saldo resultante</span><span>{money(saldoResultante)}</span></div>
              </div>
            )}

            {/* Modo general: el reparto se MUESTRA y se puede corregir.
                Repartir en silencio sería peor que no repartir. */}
            {abono.modo === 'general' && monto > 0 && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '4px 0 8px' }}>
                  <span className="fc-kpi-l">Se aplica a</span>
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    por vencimiento; a igual fecha, lo más antiguo primero
                  </span>
                </div>
                {cargandoReparto
                  ? <p className="muted" style={{ fontSize: 12.5 }}>Calculando reparto…</p>
                  : reparto.length === 0
                    ? <p className="fc-aviso">Este cliente no tiene documentos con saldo.</p>
                    : (
                      <table className="fc-reparto">
                        <thead>
                          <tr><th>Comprobante</th><th>Vence</th><th className="r">Saldo</th>
                            <th className="r">Se aplica</th><th className="r">Queda</th></tr>
                        </thead>
                        <tbody>
                          {reparto.map((d) => (
                            <tr key={d.id}>
                              <td><strong>{d.comprobante}</strong></td>
                              <td className={d.vence && d.vence < hoyISO() ? 'fc-rep-vencido' : ''}>{fecha(d.vence)}</td>
                              <td className="r">{money(d.saldo)}</td>
                              <td className="r">
                                <input type="number" min="0" step="0.01" max={d.saldo} value={d.aplica}
                                  onChange={(e) => cambiarAplica(d.id, e.target.value)} />
                              </td>
                              <td className="r" style={{ color: Number(d.queda) === 0 ? '#15803d' : undefined }}>
                                {money(d.queda)}
                              </td>
                            </tr>
                          ))}
                          <tr className="fc-rep-tot">
                            <td colSpan={3}>Aplicado · sin asignar</td>
                            <td className="r">{money(totalAplicado)}</td>
                            <td className="r" style={{ color: sinAsignar > 0.005 ? '#b45309' : '#15803d' }}>
                              {money(sinAsignar)}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    )}
                {sinAsignar > 0.005 && (
                  <p className="fc-aviso" style={{ marginTop: 8 }}>
                    Quedan {money(sinAsignar)} sin asignar. Repartilos entre los documentos o bajá el monto recibido.
                  </p>
                )}
              </>
            )}

          </div>
        )}
      </Modal>
      {/* Detalle de una venta del historial: va al nivel de la vista, NO dentro
          del modal de abono. Anidado ahí solo existía mientras se registraba
          un abono, y «Ver detalle» en Historial de ventas no abría nada. */}
      {ventaDetalle && (
      <Modal open title={`Venta ${ventaDetalle.numero}`} width="md" onClose={() => setVentaDetalle(null)}>
        {ventaDetalle.cargando ? (
          <p className="muted" style={{ fontSize: 13 }}>Cargando el detalle…</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 13 }}>
              <span><strong>Cliente:</strong> {ventaDetalle.sale?.customer || '—'}</span>
              <span><strong>Pago:</strong> {ETIQUETA_PAGO[String(ventaDetalle.sale?.paymentMethod || '').toLowerCase()] || ventaDetalle.sale?.paymentMethod || '—'}</span>
              <span><strong>Fecha:</strong> {fecha(ventaDetalle.sale?.createdAt)}</span>
            </div>
            <div className="fc-tbl-wrap">
              <table className="fc-det-tbl">
                <thead><tr><th>Producto</th><th className="r">Cant.</th><th className="r">P. unit.</th><th className="r">Total</th></tr></thead>
                <tbody>
                  {(ventaDetalle.sale?.items || []).map((it, i) => (
                    <tr key={i}>
                      <td>{it.product}</td>
                      <td className="r">{it.qty}</td>
                      <td className="r">{money(it.unitPrice)}</td>
                      <td className="r"><strong>{money(it.total)}</strong></td>
                    </tr>
                  ))}
                  <tr className="fc-det-sum">
                    <td colSpan={3}><strong>Total</strong></td>
                    <td className="r"><strong>{money(ventaDetalle.sale?.total)}</strong></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button size="sm" onClick={() => imprimirTicketVenta({ id: ventaDetalle.sale?.id, number: ventaDetalle.numero })}>🖨 Imprimir ticket</Button>
            </div>
          </div>
        )}
      </Modal>
    )}

      {/* ── Drawer de recordatorio de cobro ─────────────────────────────────
          Se ve el mensaje ANTES de enviar: un recordatorio mal redactado va a
          un cliente real. El compromiso se registra en el mismo paso. */}
      <Drawer
        open={!!recordatorio}
        title={recordatorio?.canal === 'whatsapp' ? 'Recordatorio por WhatsApp' : 'Recordatorio por correo'}
        width="sm"
        onClose={() => setRecordatorio(null)}
      >
        {recordatorio && (
          <div>
            {/* Contacto REESCRIBIBLE solo para este envío: se precarga el de
                la ficha y el cajero lo corrige si hace falta — sin guardarlo
                (para cambiarlo de forma permanente está la ficha del cliente). */}
            {recordatorio.canal === 'whatsapp' ? (
              <Field label="Celular (solo este envío)"
                hint="Precargado de la ficha; corrígelo si hace falta — no se guarda en el cliente.">
                <input type="tel" value={recordatorio.telefono}
                  placeholder="986149476"
                  onChange={(e) => setRecordatorio((r) => ({ ...r, telefono: e.target.value }))} />
              </Field>
            ) : (
              <Field label="Correo (solo este envío)"
                hint="Precargado de la ficha; corrígelo si hace falta — no se guarda en el cliente.">
                <input type="email" value={recordatorio.email}
                  placeholder="cliente@correo.com"
                  onChange={(e) => setRecordatorio((r) => ({ ...r, email: e.target.value }))} />
              </Field>
            )}

            <Field label={`Documentos a incluir (${docsRecordatorio.length})`}>
              <div className="fc-doc-pick">
                {docs.filter((d) => d.saldo > 0).map((d) => (
                  <label key={d.id}>
                    <input type="checkbox" checked={recordatorio.ids.includes(d.id)}
                      onChange={(e) => setRecordatorio((r) => ({
                        ...r, editado: false,
                        ids: e.target.checked ? [...r.ids, d.id] : r.ids.filter((x) => x !== d.id),
                      }))} />
                    <span>
                      <strong>{d.comprobante}</strong>
                      {d.dias_atraso > 0 && <span className="fc-atraso">{d.dias_atraso} d vencido</span>}
                    </span>
                    <span className="fc-doc-saldo">{money(d.saldo)}</span>
                  </label>
                ))}
              </div>
            </Field>

            <div className="fc-calc">
              <div className="fc-calc-tot">
                <span>Total a recordar</span><span>{money(totalRecordatorio)}</span>
              </div>
            </div>

            <Field label="Compromiso de pago (opcional)"
              hint="Se guarda en los documentos seleccionados y queda como agenda de cobranza.">
              <input type="date" value={recordatorio.promised_date} style={{ width: 170 }}
                onChange={(e) => setRecordatorio((r) => ({ ...r, promised_date: e.target.value, editado: false }))} />
            </Field>

            <Field label="Mensaje" hint="Puedes editarlo antes de enviar.">
              <textarea className="fc-msg-prev" value={recordatorio.texto}
                onChange={(e) => setRecordatorio((r) => ({ ...r, texto: e.target.value, editado: true }))} />
            </Field>

            <div className="fc-drawer-acts">
              <Button onClick={() => setRecordatorio(null)} disabled={enviando}>Cancelar</Button>
              <Button variant="primary" onClick={enviarRecordatorio}
                disabled={enviando || !recordatorio.ids.length ||
                  (recordatorio.canal === 'whatsapp'
                    ? !String(recordatorio.telefono || '').trim()
                    : !String(recordatorio.email || '').trim())}>
                {enviando ? 'Procesando…'
                  : recordatorio.canal === 'whatsapp' ? 'Abrir WhatsApp' : 'Enviar correo'}
              </Button>
            </div>
          </div>
        )}
      </Drawer>
    </section>
  );
}

export default CreditoClienteDetalleView;
