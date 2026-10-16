// Gastos fijos y variables contra presupuesto.
//
// Responde la pregunta de fin de mes: en qué me pasé, y cómo quedaron los
// ingresos contra los egresos. El avance por línea se muestra con barra para
// que el exceso se vea sin leer números.

import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, asArray, Badge, Button, DataTable, downloadApiFile, Field, money, useToast } from '../core/shared.jsx';
import { Kpi, Modal, useDialog } from '../components/ui.jsx';
import { useRouteTab } from '../core/routeState.js';

const periodoActual = () => new Date().toISOString().slice(0, 7);
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const etiquetaPeriodo = (p) => {
  const [a, m] = String(p || '').split('-');
  return MESES[Number(m) - 1] ? `${MESES[Number(m) - 1]} ${a}` : (p || '—');
};

// Barra de avance. Roja al pasarse, ámbar cerca del límite.
function Barra({ pct, excedido }) {
  const v = Math.min(100, Math.max(0, Number(pct) || 0));
  const color = excedido ? '#dc2626' : v >= 85 ? '#b45309' : 'var(--primary)';
  return (
    <div style={{ background: 'var(--line)', borderRadius: 999, height: 7, overflow: 'hidden', minWidth: 70 }}>
      <div style={{ width: `${v}%`, height: '100%', background: color, transition: 'width .2s' }} />
    </div>
  );
}

const MES_CORTO = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Set', 'Oct', 'Nov', 'Dic'];
const mesCorto = (p) => MES_CORTO[Number(String(p).split('-')[1]) - 1] || p;

// Barras agrupadas presupuesto vs gastado por mes (tab Histórico). SVG a mano:
// sin librerías, mismos tonos del sistema. El mes en curso va más claro y el
// exceso sobre el presupuesto en tono oscuro.
function BarrasHistorico({ meses }) {
  const W = 940, H = 300, base = 252, top = 34;
  const max = Math.max(1, ...meses.flatMap(m => [Number(m.presupuestado || 0), Number(m.gastado || 0)]));
  const f = (base - top) / max;
  const paso = (W - 70) / Math.max(1, meses.length);
  const grid = [0.5, 1].map(k => Math.round(max * k));
  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', overflowX: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>Presupuesto vs gasto real — últimos {meses.length} meses</strong>
        <span className="muted" style={{ fontSize: 11.5 }}>
          <i style={{ display: 'inline-block', width: 11, height: 11, background: 'var(--line)', border: '1px solid #b9a9ad', borderRadius: 3, marginRight: 4, verticalAlign: -1 }} />Presupuestado
          <i style={{ display: 'inline-block', width: 11, height: 11, background: 'var(--primary)', borderRadius: 3, margin: '0 4px 0 12px', verticalAlign: -1 }} />Gastado
          <i style={{ display: 'inline-block', width: 11, height: 11, background: '#7f1d1d', borderRadius: 3, margin: '0 4px 0 12px', verticalAlign: -1 }} />Exceso
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Presupuesto contra gasto real por mes">
        <line x1="52" y1={base} x2={W - 8} y2={base} stroke="#b9a9ad" strokeWidth="1.5" />
        {grid.map(v => (
          <g key={v}>
            <line x1="52" y1={base - v * f} x2={W - 8} y2={base - v * f} stroke="var(--line)" strokeWidth="1" />
            <text x="46" y={base - v * f + 4} textAnchor="end" fontSize="10" fill="var(--muted, #7d6469)">{v >= 1000 ? `${Math.round(v / 1000)}k` : v}</text>
          </g>
        ))}
        {meses.map((m, i) => {
          const p = Number(m.presupuestado || 0), g = Number(m.gastado || 0);
          const gx = 62 + i * paso, bw = Math.min(34, (paso - 30) / 2);
          const hp = p * f, hg = Math.min(g, p) * f, hex = Math.max(0, g - p) * f;
          const pct = m.cumplimiento;
          return (
            <g key={m.periodo}>
              <rect x={gx} y={base - hp} width={bw} height={Math.max(1, hp)} fill="var(--line)" stroke="#b9a9ad" />
              <rect x={gx + bw + 6} y={base - hg} width={bw} height={Math.max(1, hg)}
                fill={m.en_curso ? 'color-mix(in srgb, var(--primary) 45%, #fff)' : 'var(--primary)'} />
              {hex > 0 && <rect x={gx + bw + 6} y={base - hg - hex} width={bw} height={hex} fill="#7f1d1d" />}
              {pct != null && (
                <text x={gx + bw + 3} y={base - Math.max(hp, hg + hex) - 8} textAnchor="middle" fontSize="11" fontWeight="700"
                  fill={m.en_curso ? '#b45309' : pct > 100 ? '#dc2626' : '#15803d'}>{pct}%</text>
              )}
              <text x={gx + bw + 3} y={base + 16} textAnchor="middle" fontSize="11"
                fontWeight={pct > 100 && !m.en_curso ? 700 : 400}
                fill={pct > 100 && !m.en_curso ? '#dc2626' : 'var(--ink, #241a1c)'}>{mesCorto(m.periodo)}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// Serie de UNA línea: gasto del mes (relleno) contra su presupuesto (borde).
function BarrasLinea({ serie }) {
  const rows = serie || [];
  if (!rows.length) return <p className="muted" style={{ fontSize: 12 }}>Esta línea no tiene historia en el rango.</p>;
  const W = 620, H = 150, base = 118, top = 18;
  const max = Math.max(1, ...rows.flatMap(r => [Number(r.presupuestado || 0), Number(r.gastado || 0)]));
  const f = (base - top) / max;
  const paso = (W - 30) / rows.length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: 640, marginTop: 8 }} role="img" aria-label="Gasto mensual de la línea elegida">
      <line x1="8" y1={base} x2={W - 8} y2={base} stroke="#b9a9ad" strokeWidth="1.5" />
      {rows.map((r, i) => {
        const p = Number(r.presupuestado || 0), g = Number(r.gastado || 0);
        const gx = 18 + i * paso, bw = Math.min(36, paso - 20);
        const excede = p > 0 && g > p;
        return (
          <g key={r.periodo}>
            {p > 0 && <rect x={gx} y={base - p * f} width={bw} height={Math.max(1, p * f)} fill="none" stroke="#b9a9ad" strokeDasharray="3 2" />}
            <rect x={gx} y={base - g * f} width={bw} height={Math.max(1, g * f)} fill={excede ? '#7f1d1d' : 'var(--primary)'} opacity={excede ? 1 : .75} />
            <text x={gx + bw / 2} y={base + 16} textAnchor="middle" fontSize="10.5" fill={excede ? '#dc2626' : 'var(--muted, #7d6469)'} fontWeight={excede ? 700 : 400}>{mesCorto(r.periodo)}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function ExpensesView({ toast: toastProp, navigate, routeParams }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [periodo, setPeriodo] = useState(periodoActual());
  const [data, setData] = useState(null);
  const [gastos, setGastos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'expenses', defaultTab: 'presupuesto' }); // pestaña en la ruta: 'expenses/<tab>'
  const [modalLinea, setModalLinea] = useState(null);
  const [modalGasto, setModalGasto] = useState(null);
  const [guardando, setGuardando] = useState(false);

  // Herencia del presupuesto: fuente (último mes con líneas) y modal de copia.
  const [fuenteCopia, setFuenteCopia] = useState(null); // {periodo, lineas, total} | null
  const [modalCopia, setModalCopia] = useState(null);   // {lineas:[{...,incluir,monto}], ajuste}
  // Tab Histórico: cierres mes a mes + serie por línea.
  const [historico, setHistorico] = useState(null);
  const [lineaFoco, setLineaFoco] = useState('');

  const cargar = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [res, g] = await Promise.all([
        apiFetch(`/gastos/resumen?periodo=${periodo}`),
        apiFetch(`/gastos?periodo=${periodo}`),
      ]);
      setData(res);
      setGastos(asArray(g?.rows));
    } catch (e) {
      setError(e?.message || 'No se pudieron cargar los gastos.');
      setData(null); setGastos([]);
    } finally { setLoading(false); }
  }, [periodo]);

  useEffect(() => { cargar(); }, [cargar]);

  // Mes sin líneas → averiguar de qué mes se puede heredar el presupuesto.
  useEffect(() => {
    if (loading || !data || asArray(data?.lineas).length) { setFuenteCopia(null); return; }
    let vivo = true;
    apiFetch(`/gastos/presupuesto-anterior?periodo=${periodo}`)
      .then(r => { if (vivo) setFuenteCopia(r?.periodo ? r : null); })
      .catch(() => { if (vivo) setFuenteCopia(null); });
    return () => { vivo = false; };
  }, [loading, data, periodo]);

  // Histórico: se carga al entrar al tab (y se refresca al cambiar de mes).
  useEffect(() => {
    if (tab !== 'historico') return;
    let vivo = true;
    setHistorico(null);
    apiFetch(`/gastos/historico?meses=6&hasta=${periodo}`)
      .then(r => { if (vivo) setHistorico(r || { meses: [], por_linea: {} }); })
      .catch(e => { if (vivo) { setHistorico({ meses: [], por_linea: {} }); aviso(e?.message || 'No se pudo cargar el histórico.', 'warning'); } });
    return () => { vivo = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, periodo]);

  const abrirCopia = () => {
    if (!fuenteCopia?.lineas?.length) return;
    setModalCopia({
      origen: fuenteCopia.periodo,
      ajuste: 0,
      lineas: asArray(fuenteCopia.lineas).map(l => ({
        linea: l.linea, tipo: l.tipo, naturaleza: l.naturaleza || null,
        base: Number(l.monto_presupuestado || 0),
        monto: Number(l.monto_presupuestado || 0),
        incluir: true,
      })),
    });
  };

  const confirmarCopia = async () => {
    const elegidas = modalCopia.lineas.filter(l => l.incluir);
    if (!elegidas.length) { aviso('Elige al menos una línea.', 'warning'); return; }
    setGuardando(true);
    try {
      const r = await apiFetch('/gastos/copiar-presupuesto', {
        method: 'POST',
        body: JSON.stringify({ periodo, lineas: elegidas.map(l => ({ linea: l.linea, tipo: l.tipo, naturaleza: l.naturaleza, monto: Number(l.monto || 0) })) }),
      });
      aviso(`Presupuesto de ${etiquetaPeriodo(periodo)} creado: ${r?.creadas ?? elegidas.length} línea(s) · ${money(r?.total || 0)}.`, 'success');
      setModalCopia(null); cargar();
    } catch (e) { aviso(e?.message || 'No se pudo copiar el presupuesto.', 'error'); }
    finally { setGuardando(false); }
  };

  const aplicarAjuste = (pct) => setModalCopia(m => ({
    ...m, ajuste: pct,
    lineas: m.lineas.map(l => ({ ...l, monto: Math.round(l.base * (1 + pct / 100) * 100) / 100 })),
  }));

  const esPlanilla = (g) => ['planilla_pago', 'planilla_adelanto'].includes(g?.origen);

  const guardarLinea = async () => {
    if (!modalLinea?.linea?.trim()) { aviso('Indica el nombre de la línea.', 'warning'); return; }
    setGuardando(true);
    try {
      const esEdicion = !!modalLinea.id;
      await apiFetch(esEdicion ? `/gastos/lineas/${modalLinea.id}` : '/gastos/lineas', {
        method: esEdicion ? 'PUT' : 'POST',
        body: JSON.stringify({ ...modalLinea, periodo, monto_presupuestado: Number(modalLinea.monto_presupuestado || 0) }),
      });
      aviso('Línea presupuestada guardada.', 'success');
      setModalLinea(null); cargar();
    } catch (e) { aviso(e?.message || 'No se pudo guardar.', 'error'); }
    finally { setGuardando(false); }
  };

  const guardarGasto = async () => {
    if (!modalGasto?.concepto?.trim()) { aviso('Indica el concepto.', 'warning'); return; }
    if (!(Number(modalGasto.monto) > 0)) { aviso('El monto debe ser mayor a cero.', 'warning'); return; }
    setGuardando(true);
    try {
      const esEdicion = !!modalGasto.id;
      await apiFetch(esEdicion ? `/gastos/${modalGasto.id}` : '/gastos', {
        method: esEdicion ? 'PUT' : 'POST',
        body: JSON.stringify({ ...modalGasto, monto: Number(modalGasto.monto), budget_id: modalGasto.budget_id || null }),
      });
      aviso(esEdicion ? 'Gasto actualizado.' : 'Gasto registrado.', 'success');
      setModalGasto(null); cargar();
    } catch (e) { aviso(e?.message || 'No se pudo registrar.', 'error'); }
    finally { setGuardando(false); }
  };

  const eliminarGasto = async (g) => {
    const ok = await dialog.confirm({
      title: '¿Eliminar el gasto?',
      text: `«${g.concepto}» por ${money(g.monto)}. No se puede deshacer.`,
      danger: true,
    });
    if (!ok) return;
    try {
      await apiFetch(`/gastos/${g.id}`, { method: 'DELETE' });
      aviso('Gasto eliminado.', 'success');
      setModalGasto(null); cargar();
    } catch (e) { aviso(e?.message || 'No se pudo eliminar.', 'error'); }
  };

  const eliminarLinea = async (l) => {
    const ok = await dialog.confirm({
      title: `¿Eliminar la línea «${l.linea}»?`,
      text: Number(l.movimientos) > 0
        ? `Sus ${l.movimientos} gasto(s) no se pierden: quedan «Sin línea», corregibles desde la pestaña Gastos.`
        : 'No tiene gastos imputados este mes. No se puede deshacer.',
      danger: true,
    });
    if (!ok) return;
    try {
      await apiFetch(`/gastos/lineas/${l.id}`, { method: 'DELETE' });
      aviso('Línea eliminada.', 'success');
      setModalLinea(null); cargar();
    } catch (e) { aviso(e?.message || 'No se pudo eliminar.', 'error'); }
  };

  // Excel: el backend sirve la tabla como .xls — misma técnica que el resto
  // del sistema (ver ReceivablesController). PDF: ventana imprimible.
  const exportExcel = async () => {
    try { await downloadApiFile(`/gastos/export?periodo=${periodo}`, `gastos_${periodo}.xls`); }
    catch (e) { aviso(e?.message || 'No se pudo exportar a Excel.', 'warning'); }
  };

  const exportPdf = () => {
    const w = window.open('', '_blank');
    if (!w) { aviso('El navegador bloqueó la ventana. Permití las ventanas emergentes.', 'warning'); return; }
    const esc = (x) => String(x ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
    const filasP = asArray(data?.lineas).map((l) => `<tr><td>${esc(l.linea)}</td><td>${esc(l.tipo)}</td>
      <td class="r">${money(l.presupuestado)}</td><td class="r">${money(l.gastado)}</td>
      <td class="r">${money(l.saldo)}</td><td class="r">${l.avance_pct == null ? '—' : `${l.avance_pct}%`}</td></tr>`).join('');
    const filasG = gastos.map((g) => `<tr><td>${String(g.fecha || '').slice(0, 10)}</td><td>${esc(g.concepto)}</td>
      <td>${esc(g.linea || 'Sin línea')}</td><td>${esc(g.proveedor || '—')}</td><td>${esc(g.medio_pago)}</td>
      <td class="r">${money(g.monto)}</td></tr>`).join('');
    const tt = data?.totales || {}; const rr = data?.resultado || {};
    w.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Gastos y presupuesto ${esc(etiquetaPeriodo(periodo))}</title>
      <style>body{font-family:Arial,sans-serif;padding:24px;color:#111}
      h1{font-size:19px;margin:0 0 2px} .sub{color:#64748b;font-size:12px;margin:0 0 14px}
      table{width:100%;border-collapse:collapse;margin-top:6px}
      th,td{border:1px solid #ddd;padding:6px 8px;font-size:11.5px;vertical-align:top}
      th{background:#f3f4f6;text-align:left} .r{text-align:right}
      tfoot td{background:#f3f4f6;font-weight:700} h2{font-size:14px;margin:18px 0 4px}</style></head><body>
      <h1>Gastos y presupuesto</h1><p class="sub">${esc(etiquetaPeriodo(periodo))}</p>
      <h2>Presupuesto</h2>
      <table><thead><tr><th>Línea</th><th>Tipo</th><th>Presupuestado</th><th>Gastado</th><th>Saldo</th><th>Avance</th></tr></thead>
      <tbody>${filasP}</tbody>
      <tfoot><tr><td colspan="2">Total</td><td class="r">${money(tt.presupuestado || 0)}</td>
      <td class="r">${money(tt.gastado || 0)}</td><td class="r">${money(tt.saldo || 0)}</td>
      <td class="r">${tt.avance_pct != null ? `${tt.avance_pct}%` : '—'}</td></tr></tfoot></table>
      <h2>Gastos</h2>
      <table><thead><tr><th>Fecha</th><th>Concepto</th><th>Línea</th><th>Proveedor</th><th>Medio</th><th>Monto</th></tr></thead>
      <tbody>${filasG}</tbody>
      <tfoot><tr><td colspan="5">Total gastos</td><td class="r">${money(gastos.reduce((a, g) => a + Number(g.monto || 0), 0))}</td></tr></tfoot></table>
      <h2>Ingresos vs egresos</h2>
      <table><tbody><tr><td>Ingresos</td><td class="r">${money(rr.ingresos || 0)}</td></tr>
      <tr><td>Egresos</td><td class="r">${money(rr.egresos || 0)}</td></tr>
      <tr><td><b>Margen</b></td><td class="r"><b>${money(rr.margen || 0)}</b></td></tr></tbody></table>
      </body></html>`);
    w.document.close(); w.focus(); w.print();
  };

  const t = data?.totales || {};
  const r = data?.resultado || {};
  const lineas = asArray(data?.lineas);

  return (
    <section className="panel span-12">
      <div className="panel-head">
        <div>
          <h2>Gastos y presupuesto</h2>
          <p className="muted">Gastos fijos y variables del negocio, con su avance contra lo presupuestado.</p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="month" value={periodo} onChange={e => setPeriodo(e.target.value)} style={{ width: 'auto', padding: '6px 8px' }} />
          <Button size="sm" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
          <Button size="sm" onClick={exportExcel} title="Descargar presupuesto y gastos en Excel">Excel</Button>
          <Button size="sm" onClick={exportPdf} title="Imprimir presupuesto y gastos en PDF">PDF</Button>
          <Button size="sm" onClick={() => setModalLinea({ linea: '', tipo: 'fijo', monto_presupuestado: '' })}>+ Línea</Button>
          <Button variant="primary" size="sm" onClick={() => setModalGasto({ concepto: '', monto: '', budget_id: '', fecha: new Date().toISOString().slice(0, 10), medio_pago: 'efectivo' })}>+ Gasto</Button>
        </div>
      </div>

      {error && <p style={{ color: '#dc2626' }}>{error}</p>}

      {/* ── Ingresos vs egresos del periodo ── */}
      <section className="kpi-grid">
        <Kpi title="Ingresos" value={money(r.ingresos || 0)} detail={etiquetaPeriodo(periodo)} tone="success" />
        <Kpi title="Egresos" value={money(r.egresos || 0)} detail="Gastos del periodo" tone="warning" />
        <Kpi title="Margen" value={money(r.margen || 0)}
          detail={r.margen_pct != null ? `${r.margen_pct}% sobre ingresos` : 'Sin ingresos'}
          tone={Number(r.margen) < 0 ? 'danger' : 'success'} />
        <Kpi title="Avance del presupuesto"
          value={t.avance_pct != null ? `${t.avance_pct}%` : '—'}
          detail={`${money(t.gastado || 0)} de ${money(t.presupuestado || 0)}`}
          tone={t.avance_pct > 100 ? 'danger' : 'neutral'} />
      </section>

      <div className="cash-tabs" style={{ margin: '10px 0' }}>
        {[['presupuesto', `Presupuesto (${lineas.length})`], ['gastos', `Gastos (${gastos.length})`], ['historico', '📈 Histórico']].map(([k, l]) => (
          <button key={k} type="button" className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === 'presupuesto' && (
        <>
          {!loading && lineas.length === 0 && (
            <div style={{ textAlign: 'center', padding: '26px 12px', border: '1.5px dashed var(--line)', borderRadius: 12 }}>
              <div style={{ fontSize: 30 }}>📋</div>
              <p style={{ marginTop: 6, fontWeight: 700 }}>{etiquetaPeriodo(periodo)} aún no tiene presupuesto.</p>
              <p className="muted" style={{ marginTop: 4, fontSize: 12.5, maxWidth: 560, margin: '4px auto 14px' }}>
                Nada se borró: los meses anteriores siguen guardados con sus líneas y sus gastos.
                Los gastos de este mes arrancan en cero solos; solo falta decidir el presupuesto.
              </p>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                {fuenteCopia?.periodo && (
                  <Button variant="primary" onClick={abrirCopia}>
                    ⧉ Copiar presupuesto de {etiquetaPeriodo(fuenteCopia.periodo)} ({asArray(fuenteCopia.lineas).length} líneas · {money(fuenteCopia.total || 0)})
                  </Button>
                )}
                <Button onClick={() => setModalLinea({ linea: '', tipo: 'fijo', monto_presupuestado: '' })}>
                  + Empezar de cero
                </Button>
              </div>
            </div>
          )}
          {lineas.length > 0 && (
            <table className="std-table">
              <thead>
                <tr><th>Línea</th><th>Tipo</th><th>Presupuestado</th><th>Gastado</th><th>Saldo</th><th style={{ minWidth: 120 }}>Avance</th><th style={{ width: 86 }}></th></tr>
              </thead>
              <tbody>
                {lineas.map(l => (
                  <tr key={l.id}>
                    <td><strong>{l.linea}</strong></td>
                    <td><Badge type={l.tipo === 'fijo' ? 'info' : 'neutral'}>{l.tipo}</Badge></td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(l.presupuestado)}</td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(l.gastado)}</td>
                    <td style={{ fontVariantNumeric: 'tabular-nums', color: l.saldo < 0 ? '#dc2626' : undefined }}>
                      {money(l.saldo)}
                    </td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Barra pct={l.avance_pct} excedido={l.excedido} />
                        <span style={{ fontSize: 11, minWidth: 44, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {l.avance_pct == null ? 'n/d' : `${l.avance_pct}%`}
                        </span>
                      </div>
                      {l.excedido && <small style={{ color: '#dc2626' }}>Excedido</small>}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <Button size="sm" title="Editar línea"
                        onClick={() => setModalLinea({ id: l.id, linea: l.linea, tipo: l.tipo, monto_presupuestado: l.presupuestado })}>✎</Button>{' '}
                      <Button size="sm" title="Eliminar línea" onClick={() => eliminarLinea(l)}>🗑</Button>
                    </td>
                  </tr>
                ))}
                <tr style={{ borderTop: '2px solid var(--ink, #16202b)', fontWeight: 700 }}>
                  <td colSpan={2}>Total presupuestado</td>
                  <td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(t.presupuestado || 0)}</td>
                  <td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(t.gastado || 0)}</td>
                  <td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(t.saldo || 0)}</td>
                  <td colSpan={2}>{t.avance_pct != null ? `${t.avance_pct}%` : '—'}</td>
                </tr>
              </tbody>
            </table>
          )}
          {(Number(t.sin_linea) > 0 || Number(t.gasto_caja) > 0) && (
            <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
              Además del presupuesto:
              {Number(t.sin_linea) > 0 && <> <b>{money(t.sin_linea)}</b> en gastos sin línea asignada.</>}
              {Number(t.gasto_caja) > 0 && <> <b>{money(t.gasto_caja)}</b> de gastos menores pagados por caja — ya registrados ahí, se suman sin volver a digitarlos.</>}
            </p>
          )}
        </>
      )}

      {tab === 'gastos' && (
        gastos.length === 0
          ? <div style={{ textAlign: 'center', padding: '26px 12px' }}>
              <div style={{ fontSize: 30 }}>🧾</div>
              <p className="muted" style={{ marginTop: 6 }}>Sin gastos registrados en {etiquetaPeriodo(periodo)}.</p>
            </div>
          : <DataTable
              movil={{ tituloCol: 'concepto', subCol: 'proveedor', valorCol: 'monto', valorEtiqueta: null }}
              rows={gastos} pageSize={15} searchable
              columns={[
                { key: 'fecha', label: 'Fecha', render: r2 => String(r2.fecha || '').slice(0, 10) },
                { key: 'concepto', label: 'Concepto' },
                { key: 'origen', label: 'Origen', render: r2 => esPlanilla(r2)
                  ? <Badge type="info">🧑‍🔧 Planilla</Badge>
                  : <span className="muted" style={{ fontSize: 11.5 }}>✍️ Manual</span> },
                { key: 'linea', label: 'Línea', render: r2 => r2.linea || <span className="muted">Sin línea</span> },
                { key: 'proveedor', label: 'Proveedor', render: r2 => r2.proveedor || '—' },
                { key: 'medio_pago', label: 'Medio' },
                { key: 'comprobante', label: 'Comprobante', render: r2 => r2.comprobante || '—' },
                { key: 'monto', label: 'Monto', render: r2 => money(r2.monto) },
                { key: '_acciones', label: '', sortable: false, render: r2 => esPlanilla(r2)
                  ? <span className="muted" title="Lo generó Personal: se corrige o anula desde ese módulo y aquí se refleja solo." style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>🔒 desde Personal</span>
                  : (
                  <span style={{ whiteSpace: 'nowrap' }}>
                    <Button size="sm" title="Editar gasto" onClick={() => setModalGasto({
                      id: r2.id, concepto: r2.concepto || '', monto: r2.monto,
                      budget_id: r2.budget_id || '', fecha: String(r2.fecha || '').slice(0, 10),
                      medio_pago: r2.medio_pago || 'efectivo', comprobante: r2.comprobante || '',
                      proveedor: r2.proveedor || '',
                    })}>✎</Button>{' '}
                    <Button size="sm" title="Eliminar gasto" onClick={() => eliminarGasto(r2)}>🗑</Button>
                  </span>
                ) },
              ]}
            />
      )}

      {/* ── Tab Histórico: cómo nos ha ido, mes a mes ── */}
      {tab === 'historico' && (
        historico === null
          ? <p className="muted" style={{ padding: '18px 4px' }}>Cargando histórico…</p>
          : asArray(historico.meses).every(m => !m.presupuestado && !m.gastado)
            ? <div style={{ textAlign: 'center', padding: '26px 12px' }}>
                <div style={{ fontSize: 30 }}>📈</div>
                <p className="muted" style={{ marginTop: 6 }}>Aún no hay meses con presupuesto o gastos para graficar.</p>
              </div>
            : <>
                <BarrasHistorico meses={asArray(historico.meses)} />
                <table className="std-table" style={{ marginTop: 14 }}>
                  <thead><tr><th>Mes</th><th>Presupuestado</th><th>Gastado</th><th>Desviación</th><th>Estado</th><th></th></tr></thead>
                  <tbody>
                    {asArray(historico.meses).slice().reverse().map(m => (
                      <tr key={m.periodo} style={m.cumplimiento > 100 && !m.en_curso ? { background: 'rgba(220,38,38,.05)' } : undefined}>
                        <td><strong>{etiquetaPeriodo(m.periodo)}</strong></td>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(m.presupuestado)}</td>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>{money(m.gastado)}</td>
                        <td style={{ fontVariantNumeric: 'tabular-nums', color: m.desviacion > 0 ? '#dc2626' : '#15803d' }}>
                          {m.en_curso ? '—' : `${m.desviacion > 0 ? '+' : ''}${money(m.desviacion)}`}
                        </td>
                        <td>
                          {m.en_curso
                            ? <Badge type="warning">En curso</Badge>
                            : m.cumplimiento == null
                              ? <span className="muted">Sin presupuesto</span>
                              : m.cumplimiento > 100
                                ? <Badge type="danger">Se pasó ({m.cumplimiento}%)</Badge>
                                : <Badge type="success">Dentro ({m.cumplimiento}%)</Badge>}
                        </td>
                        <td><Button size="sm" onClick={() => { setPeriodo(m.periodo); setTab('presupuesto'); }}>Ver mes →</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {Object.keys(historico.por_linea || {}).length > 0 && (
                  <div style={{ marginTop: 16, border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 13 }}>Una línea a través de los meses</strong>
                      <select value={lineaFoco || Object.keys(historico.por_linea)[0]}
                        onChange={e => setLineaFoco(e.target.value)} style={{ padding: '6px 8px' }}>
                        {Object.keys(historico.por_linea).map(n => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </div>
                    <BarrasLinea serie={asArray(historico.por_linea[lineaFoco || Object.keys(historico.por_linea)[0]])} />
                    <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                      Gasto imputado a la línea, mes a mes, contra su presupuesto (borde). Con esto decides si el monto del próximo ciclo sube o el exceso fue excepcional.
                    </p>
                  </div>
                )}
              </>
      )}

      {/* ── Modal: copiar presupuesto del mes anterior ── */}
      <Modal
        open={!!modalCopia} width="lg"
        title={modalCopia ? `⧉ Copiar presupuesto — ${etiquetaPeriodo(modalCopia.origen)} → ${etiquetaPeriodo(periodo)}` : ''}
        onClose={guardando ? undefined : () => setModalCopia(null)}
        footer={<>
          <Button onClick={() => setModalCopia(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={confirmarCopia} disabled={guardando}>
            {guardando ? 'Creando…' : `Crear presupuesto (${modalCopia?.lineas?.filter(l => l.incluir).length || 0} líneas · ${money((modalCopia?.lineas || []).filter(l => l.incluir).reduce((s, l) => s + Number(l.monto || 0), 0))})`}
          </Button>
        </>}
      >
        {modalCopia && (
          <>
            <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
              Se copian las <b>líneas y sus montos</b>; los gastos de {etiquetaPeriodo(modalCopia.origen)} se quedan en su mes.
              Destilda lo que ya no aplique y ajusta montos antes de confirmar.
            </p>
            <table className="std-table">
              <thead><tr><th style={{ width: 30 }}></th><th>Línea</th><th>Tipo</th><th style={{ textAlign: 'right' }}>Monto S/</th></tr></thead>
              <tbody>
                {modalCopia.lineas.map((l, i) => (
                  <tr key={l.linea} style={l.incluir ? undefined : { opacity: .5 }}>
                    <td><input type="checkbox" checked={l.incluir}
                      onChange={e => setModalCopia(m => ({ ...m, lineas: m.lineas.map((x, j) => j === i ? { ...x, incluir: e.target.checked } : x) }))} /></td>
                    <td>{l.linea}</td>
                    <td><Badge type={l.tipo === 'fijo' ? 'info' : 'neutral'}>{l.tipo}</Badge></td>
                    <td style={{ textAlign: 'right' }}>
                      <input type="number" min="0" step="0.01" value={l.monto} disabled={!l.incluir}
                        onChange={e => setModalCopia(m => ({ ...m, lineas: m.lineas.map((x, j) => j === i ? { ...x, monto: e.target.value } : x) }))}
                        style={{ width: 100, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Field label="Ajuste global (opcional)" hint="Aplica el porcentaje sobre los montos originales.">
              <select value={modalCopia.ajuste} onChange={e => aplicarAjuste(Number(e.target.value))} style={{ width: 220 }}>
                <option value={0}>Mantener montos</option>
                <option value={5}>Subir todos +5%</option>
                <option value={10}>Subir todos +10%</option>
                <option value={-5}>Bajar todos −5%</option>
                <option value={-10}>Bajar todos −10%</option>
              </select>
            </Field>
          </>
        )}
      </Modal>

      {/* ── Modal: línea presupuestada ── */}
      <Modal
        open={!!modalLinea} title={`${modalLinea?.id ? 'Editar línea' : 'Línea presupuestada'} — ${etiquetaPeriodo(periodo)}`}
        onClose={guardando ? undefined : () => setModalLinea(null)}
        footer={<>
          {modalLinea?.id && (
            <Button onClick={() => eliminarLinea(lineas.find(x => x.id === modalLinea.id) || modalLinea)}
              disabled={guardando} style={{ color: '#dc2626', marginRight: 'auto' }}>🗑 Eliminar</Button>
          )}
          <Button onClick={() => setModalLinea(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={guardarLinea} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
        </>}
      >
        <div className="grid-12" style={{ gap: 10 }}>
          <div className="span-12"><Field label="Nombre de la línea *">
            <input value={modalLinea?.linea || ''} placeholder="Alquiler, Movilidad, Útiles…"
              onChange={e => setModalLinea(m => ({ ...m, linea: e.target.value }))} />
          </Field></div>
          <div className="span-6"><Field label="Tipo">
            <select value={modalLinea?.tipo || 'fijo'} onChange={e => setModalLinea(m => ({ ...m, tipo: e.target.value }))}>
              <option value="fijo">Fijo</option><option value="variable">Variable</option>
            </select>
          </Field></div>
          <div className="span-6"><Field label="Monto presupuestado (S/)">
            <input type="number" step="0.01" min="0" value={modalLinea?.monto_presupuestado || ''}
              onChange={e => setModalLinea(m => ({ ...m, monto_presupuestado: e.target.value }))} />
          </Field></div>
        </div>
        {!modalLinea?.id && (
          <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            Si la línea ya existe en este periodo, se actualiza su monto en vez de duplicarla.
          </p>
        )}
      </Modal>

      {/* ── Modal: gasto ── */}
      <Modal
        open={!!modalGasto} title={modalGasto?.id ? 'Editar gasto' : 'Registrar gasto'} width="lg"
        onClose={guardando ? undefined : () => setModalGasto(null)}
        footer={<>
          {modalGasto?.id && (
            <Button onClick={() => eliminarGasto(modalGasto)} disabled={guardando}
              style={{ color: '#dc2626', marginRight: 'auto' }}>🗑 Eliminar</Button>
          )}
          <Button onClick={() => setModalGasto(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={guardarGasto} disabled={guardando}>
            {guardando ? 'Guardando…' : modalGasto?.id ? 'Guardar cambios' : 'Registrar'}
          </Button>
        </>}
      >
        <div className="grid-12" style={{ gap: 10 }}>
          <div className="span-8"><Field label="Concepto *">
            <input value={modalGasto?.concepto || ''} placeholder="Taxi de reparto, resma de papel…"
              onChange={e => setModalGasto(m => ({ ...m, concepto: e.target.value }))} />
          </Field></div>
          <div className="span-4"><Field label="Monto (S/) *">
            <input type="number" step="0.01" min="0" value={modalGasto?.monto || ''}
              onChange={e => setModalGasto(m => ({ ...m, monto: e.target.value }))} />
          </Field></div>
          <div className="span-6"><Field label="Línea presupuestada">
            <select value={modalGasto?.budget_id || ''} onChange={e => setModalGasto(m => ({ ...m, budget_id: e.target.value }))}>
              <option value="">Sin línea</option>
              {lineas.map(l => <option key={l.id} value={l.id}>{l.linea} ({l.tipo})</option>)}
            </select>
          </Field></div>
          <div className="span-6"><Field label="Fecha">
            <input type="date" value={modalGasto?.fecha || ''} onChange={e => setModalGasto(m => ({ ...m, fecha: e.target.value }))} />
          </Field></div>
          <div className="span-4"><Field label="Medio de pago">
            <select value={modalGasto?.medio_pago || 'efectivo'} onChange={e => setModalGasto(m => ({ ...m, medio_pago: e.target.value }))}>
              <option value="efectivo">Efectivo</option><option value="yape">Yape</option>
              <option value="transferencia">Transferencia</option><option value="tarjeta">Tarjeta</option>
            </select>
          </Field></div>
          <div className="span-4"><Field label="Comprobante">
            <input value={modalGasto?.comprobante || ''} placeholder="F001-123"
              onChange={e => setModalGasto(m => ({ ...m, comprobante: e.target.value }))} />
          </Field></div>
          <div className="span-4"><Field label="Proveedor">
            <input value={modalGasto?.proveedor || ''} onChange={e => setModalGasto(m => ({ ...m, proveedor: e.target.value }))} />
          </Field></div>
        </div>
      </Modal>

      {dialogEl}
    </section>
  );
}

export default ExpensesView;
