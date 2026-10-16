// Reporte administrativo de citas: qué citas hubo (doctor, día, hora, estado)
// y qué compró el paciente ese día. Filtros en la URL cuando la vista tiene
// router (agenda_servicios/reporte?desde=…&doctor_user_id=…).
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Button, Field, money } from '../../core/shared.jsx';
import { useRouteQuery } from '../../core/routeState.js';

const ESTADOS = [['', 'Todos'], ['pendiente', 'Pendiente'], ['recordada', 'Recordada'], ['confirmada', 'Confirmada'], ['atendida', 'Atendida'], ['no_vino', 'No vino'], ['cancelada', 'Cancelada']];
const iso = (d) => d.toISOString().slice(0, 10);
const primerDiaMes = () => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth(), 1, 12)); };
const fmtFecha = (f) => { if (!f) return '-'; const [a, m, d] = String(f).split('-'); return `${d}/${m}/${a}`; };

export default function AgendaReporte({ doctores = [], toast, routeParams, navigate }) {
  const [filtros, setFiltros] = useRouteQuery({
    routeParams, navigate, view: 'agenda_servicios',
    defaults: { desde: primerDiaMes(), hasta: iso(new Date()), doctor_user_id: '', estado: '' },
  });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [agrupar, setAgrupar] = useState('doctor'); // doctor | dia | hora

  const cargar = useCallback(async (f = filtros) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => String(v ?? '') !== '')).toString();
      setData(await apiFetch(`/botica/agenda/reporte?${qs}`));
    } catch (e) { toast?.(e.message || 'No se pudo cargar el reporte.', 'danger'); setData(null); }
    finally { setLoading(false); }
  }, [filtros, toast]);
  useEffect(() => { cargar(filtros); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const rows = asArray(data?.rows);
  const grupos = useMemo(() => asArray(agrupar === 'doctor' ? data?.por_doctor : agrupar === 'dia' ? data?.por_dia : data?.por_hora), [data, agrupar]);
  const tot = data?.totales || {};

  const exportarCsv = () => {
    const cab = ['Fecha', 'Hora', 'Doctor', 'Paciente', 'WhatsApp', 'Servicio', 'Estado', 'Compras (n)', 'Compras S/', 'Comprobantes', 'Detalle compras', 'Receta'];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lineas = rows.map((r) => [r.fecha, r.hora, r.doctor_nombre || 'Sin doctor', r.cliente_nombre, r.numero || '', r.servicio_nombre, r.estado,
      r.compras_n, Number(r.compras_total || 0).toFixed(2), asArray(r.compras_comprobantes).join(' '), asArray(r.compras_items).join('; '),
      r.receta ? `#${r.receta.receta_id} ${r.receta.estado}` : ''].map(esc).join(','));
    const csv = '﻿' + [cab.map(esc).join(','), ...lineas].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `citas_${filtros.desde}_${filtros.hasta}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  return (
    <div className="agenda-reporte">
      <div className="agenda-reporte-filtros">
        <Field label="Desde"><input type="date" value={filtros.desde} onChange={(e) => setFiltros((f) => ({ ...f, desde: e.target.value }))} /></Field>
        <Field label="Hasta"><input type="date" value={filtros.hasta} onChange={(e) => setFiltros((f) => ({ ...f, hasta: e.target.value }))} /></Field>
        <Field label="Doctor">
          <select value={filtros.doctor_user_id} onChange={(e) => setFiltros((f) => ({ ...f, doctor_user_id: e.target.value }))}>
            <option value="">Todos</option>
            {doctores.map((d) => <option key={d.user_id} value={d.user_id}>{d.name}</option>)}
          </select>
        </Field>
        <Field label="Estado">
          <select value={filtros.estado} onChange={(e) => setFiltros((f) => ({ ...f, estado: e.target.value }))}>
            {ESTADOS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <Button variant="primary" onClick={() => cargar(filtros)} disabled={loading}>{loading ? 'Cargando…' : 'Aplicar'}</Button>
        <Button onClick={exportarCsv} disabled={!rows.length} title="Descarga las filas visibles en CSV (Excel)">⬇ Exportar</Button>
      </div>

      <div className="agenda-reporte-kpis">
        {[['Citas', tot.citas ?? 0], ['Atendidas', tot.atendidas ?? 0], ['No vino', tot.no_vino ?? 0], ['Canceladas', tot.canceladas ?? 0], ['Con compra', tot.con_compra ?? 0], ['Compras S/', money(tot.compras_total || 0)]].map(([l, v]) => (
          <div key={l} className="agenda-kpi"><span>{l}</span><strong>{v}</strong></div>
        ))}
      </div>

      <div className="agenda-reporte-grupos">
        <div className="agenda-reporte-grupos-head">
          <strong>Resumen</strong>
          <div className="cash-scope-bar" role="group" aria-label="Agrupar por">
            {[['doctor', 'Por doctor'], ['dia', 'Por día'], ['hora', 'Por hora']].map(([k, l]) => (
              <button key={k} type="button" className={`cash-scope-btn${agrupar === k ? ' on' : ''}`} onClick={() => setAgrupar(k)}>{l}</button>
            ))}
          </div>
        </div>
        <div className="fc-tbl-wrap">
          <table className="std-table agenda-reporte-tabla">
            <thead><tr><th>{agrupar === 'doctor' ? 'Doctor' : agrupar === 'dia' ? 'Día' : 'Hora'}</th><th className="r">Citas</th><th className="r">Atendidas</th><th className="r">No vino</th><th className="r">Compras S/</th></tr></thead>
            <tbody>
              {grupos.map((g) => (
                <tr key={g.label}><td>{agrupar === 'dia' ? fmtFecha(g.label) : g.label}</td><td className="r">{g.citas}</td><td className="r">{g.atendidas}</td><td className="r">{g.no_vino}</td><td className="r">{money(g.compras_total || 0)}</td></tr>
              ))}
              {!grupos.length && <tr><td colSpan={5} className="muted">Sin citas en el rango.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="fc-tbl-wrap">
        <table className="std-table agenda-reporte-tabla">
          <thead><tr><th>Fecha</th><th>Hora</th><th>Doctor</th><th>Paciente</th><th>Servicio</th><th>Estado</th><th>Compró ese día</th><th className="r">Compras S/</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td style={{ whiteSpace: 'nowrap' }}>{fmtFecha(r.fecha)}</td>
                <td>{r.hora}</td>
                <td>{r.doctor_nombre || <span className="muted">Sin doctor</span>}</td>
                <td>
                  {r.customer_id && typeof navigate === 'function'
                    ? <button type="button" className="viz-link" onClick={() => navigate('historia_clinica', { id: r.customer_id })} title="Abrir la historia clínica del paciente"><strong>{r.cliente_nombre}</strong></button>
                    : <strong>{r.cliente_nombre}</strong>}
                  {r.numero ? <div className="muted" style={{ fontSize: 11 }}>+{r.numero}</div> : null}
                </td>
                <td>{r.servicio_nombre}</td>
                <td>{r.estado}</td>
                <td style={{ maxWidth: 360 }}>
                  {r.compras_n > 0
                    ? <><span style={{ fontSize: 12 }}>{asArray(r.compras_items).slice(0, 4).join(' · ')}{asArray(r.compras_items).length > 4 ? ` · +${asArray(r.compras_items).length - 4} más` : ''}</span>
                        <div className="muted" style={{ fontSize: 11 }}>{r.compras_n} venta(s) {asArray(r.compras_comprobantes).join(' ')}</div></>
                    : <span className="muted">—</span>}
                  {r.receta && <div className="muted" style={{ fontSize: 11 }}>Receta #{r.receta.receta_id} · {r.receta.estado}</div>}
                </td>
                <td className="r">{r.compras_n > 0 ? money(r.compras_total) : <span className="muted">—</span>}</td>
              </tr>
            ))}
            {!rows.length && !loading && <tr><td colSpan={8} className="muted">Sin citas para estos filtros.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
