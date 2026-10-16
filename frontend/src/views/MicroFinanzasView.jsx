import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import {
  ETIQUETA_ESTADO,
  agrupaCompromisos,
  cuadriculaDelMes,
  cuentaSinFoto,
  diasDelMes,
  esPeriodo,
  estadoDelDia,
  filtraGastos,
  humanBytes,
  primerDiaSinFondos,
  proyeccionSemanal,
  puntoEquilibrio,
  recorridoDiario,
  simularEquilibrio,
  validaFoto,
} from '../core/finanzas.js';

const { apiFetch, money, useDialog, fetchApiBlob } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Finanzas (plan micro) — funciones 92, 151 y 149. Fiel a Finanzas.dc.html.
 *
 * Caja te dice cuánto hay. Finanzas te dice cuánto vas a necesitar. Tres
 * preguntas y nada más:
 *
 *   92  ¿qué pagos vienen y cuándo?           → Calendario financiero
 *   151 ¿cuánto tengo que vender para no perder? → Punto de equilibrio
 *   149 ¿dónde está el respaldo de cada gasto?   → Gasto con foto
 *
 * Endpoints (FinanceController):
 *   GET  /finanzas/calendario?periodo=YYYY-MM
 *   PUT  /finanzas/lineas/{id}/dia-pago        { dia: 1..31 | null }
 *   GET  /finanzas/punto-equilibrio?periodo=YYYY-MM
 *   GET  /finanzas/gastos?periodo=&filtro=todos|sin_foto|con_foto
 *   POST /finanzas/gastos                      (multipart, con la foto)
 *   POST /finanzas/gastos/{id}/foto            (multipart: «Adjuntar»)
 *   GET  /finanzas/gastos/{id}/foto            (imagen autenticada)
 *
 * TODA la aritmética (proyección semanal, semáforo, simulaciones) vive en
 * core/finanzas.js, pura y con tests. Acá solo se pinta.
 *
 * REGLA DE LA PANTALLA: sin dato no hay cifra. Sin presupuesto cargado el
 * punto de equilibrio NO se muestra — se pide cargarlo. Una línea fija sin día
 * de pago no se cuelga de una fecha inventada: aparece como «sin día de pago ·
 * asignar». Y el margen sale del costo del LOTE, nunca de products.cost.
 * ══════════════════════════════════════════════════════════════════════════ */

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
  'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS_CORTOS = ['LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB', 'DOM'];

const MEDIOS = [
  { id: 'efectivo_caja', label: 'Efectivo de caja' },
  { id: 'yape', label: 'Yape' },
  { id: 'transferencia', label: 'Transferencia' },
  { id: 'bolsillo', label: 'Del bolsillo' },
];

const periodoActual = () => new Date().toISOString().slice(0, 7);
const hoyISO = () => new Date().toISOString().slice(0, 10);

const tituloPeriodo = (p) => {
  if (!esPeriodo(p)) return '—';
  const [y, m] = p.split('-').map(Number);
  return `${MESES[m - 1][0].toUpperCase()}${MESES[m - 1].slice(1)} ${y}`;
};
const mesCorto = (p) => (esPeriodo(p) ? MESES[Number(p.slice(5, 7)) - 1].slice(0, 3) : '');

const mueve = (periodo, delta) => {
  const [y, m] = periodo.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
};

const pct = (v) => (v === null || v === undefined ? '—' : `${v} %`);

const CSS = `
.fin { display: flex; flex-direction: column; gap: 14px; }
.fin-tabs { display: flex; gap: 2px; background: var(--panel); border: 1px solid var(--line);
  border-radius: 12px; padding: 3px; margin-bottom: 14px; }
.fin-tabs button { padding: 8px 16px; border-radius: 9px; border: 0; background: transparent;
  font-family: inherit; font-size: 12.5px; font-weight: 650; color: var(--text-2); cursor: pointer; }
.fin-tabs button.on { font-weight: 750; color: var(--primary); background: var(--primary-bg); }
.fin-tabs .sp { flex: 1; }

.fin-head h2 { margin: 0; font-size: 19px; font-weight: 800; color: var(--text); }
.fin-head p { margin: 3px 0 0; font-size: 12.5px; color: var(--muted-2); }

.fin-kpis { display: flex; gap: 12px; flex-wrap: wrap; }
.fin-kpi { flex: 1; min-width: 190px; background: var(--panel); border: 1px solid var(--line);
  border-radius: var(--radius); box-shadow: var(--shadow-sm); padding: 13px 16px;
  display: flex; flex-direction: column; gap: 2px; }
.fin-kpi small { font-size: 9.5px; font-weight: 800; letter-spacing: .06em; color: var(--muted); }
.fin-kpi strong { font-size: 24px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); line-height: 1.15; }
.fin-kpi span { font-size: 11px; color: var(--muted-2); line-height: 1.35; }
.fin-kpi.main { background: linear-gradient(135deg, var(--primary-2), var(--primary)); border-color: transparent; }
.fin-kpi.main small { color: #d7f7f1; }
.fin-kpi.main strong, .fin-kpi.main span { color: #fff; }
.fin-kpi.main span { color: #cfeee9; }

.fin-alert { display: flex; gap: 11px; align-items: flex-start; border-radius: var(--radius);
  padding: 12px 15px; font-size: 12.5px; line-height: 1.5; }
.fin-alert.warn { background: var(--warning-bg); border: 1px solid var(--warning-border); color: var(--text); }
.fin-alert.danger { background: var(--danger-bg); border: 1px solid var(--danger-border); color: var(--text); }
.fin-alert.info { background: var(--panel-2); border: 1px solid var(--line); color: var(--text-2); }
.fin-alert .ico { font-size: 17px; line-height: 1.2; }
.fin-alert b { font-weight: 750; }
.fin-alert .t { font-weight: 800; display: block; margin-bottom: 2px; }

.fin-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); overflow: hidden; }
.fin-card > header { display: flex; align-items: center; gap: 10px; padding: 11px 16px;
  border-bottom: 1px solid var(--line); background: var(--panel-2); }
.fin-card > header h3 { margin: 0; font-size: 11px; font-weight: 800; letter-spacing: .06em;
  color: var(--muted); text-transform: uppercase; }
.fin-card > header .sp { flex: 1; }
.fin-card > .body { padding: 14px 16px; }

.fin-nav { display: flex; align-items: center; gap: 8px; }
.fin-nav b { font-size: 13.5px; font-weight: 750; color: var(--text); min-width: 130px; }
.fin-nav button { width: 26px; height: 26px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--panel); color: var(--text-2); cursor: pointer; font-size: 13px; line-height: 1; }
.fin-nav button:hover { border-color: var(--line-strong); }

.fin-cal { width: 100%; border-collapse: collapse; table-layout: fixed; }
.fin-cal th { padding: 6px 4px; font-size: 9px; font-weight: 800; letter-spacing: .06em;
  color: var(--muted); text-align: center; border-bottom: 1px solid var(--line); }
.fin-cal td { border: 1px solid var(--line); vertical-align: top; height: 78px; padding: 4px 5px;
  background: var(--panel); }
.fin-cal td.out { background: var(--panel-2); opacity: .5; }
.fin-cal td.today { box-shadow: inset 0 0 0 2px var(--primary); }
.fin-cal .num { font-size: 10.5px; font-weight: 700; color: var(--muted-2); display: block; margin-bottom: 3px; }
.fin-cal td.today .num { color: var(--primary); }
.fin-ev { display: block; width: 100%; text-align: left; border: 0; border-radius: 6px; padding: 3px 5px;
  margin-bottom: 3px; font-family: inherit; font-size: 10px; line-height: 1.3; cursor: default; }
.fin-ev.prov { background: var(--primary-bg); color: var(--primary); }
.fin-ev.fijo { background: var(--warning-bg); color: var(--text); }
.fin-ev.corto { box-shadow: inset 0 0 0 1.5px var(--danger); }
.fin-ev b { display: block; font-weight: 750; font-variant-numeric: tabular-nums; }
.fin-ev i { font-style: normal; display: block; color: var(--danger); font-weight: 700; }

.fin-leg { display: flex; gap: 16px; flex-wrap: wrap; padding: 9px 16px; border-top: 1px solid var(--line);
  font-size: 10.5px; color: var(--muted-2); }
.fin-leg span { display: inline-flex; align-items: center; gap: 6px; }
.fin-leg i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }

.fin-weeks { display: flex; flex-direction: column; }
.fin-week { display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--line); }
.fin-week:last-child { border-bottom: 0; }
.fin-week .lbl { flex: 1; min-width: 0; }
.fin-week .lbl b { display: block; font-size: 12.5px; font-weight: 750; color: var(--text); }
.fin-week .lbl span { font-size: 11px; color: var(--muted-2); }
.fin-week .val { font-size: 16px; font-weight: 800; font-variant-numeric: tabular-nums; text-align: right; }
.fin-week .tag { min-width: 96px; text-align: center; font-size: 9.5px; font-weight: 800;
  letter-spacing: .05em; padding: 4px 8px; border-radius: 999px; }
.fin-week.alcanza .tag { background: var(--success-bg); color: var(--success); }
.fin-week.justo .tag { background: var(--warning-bg); color: var(--text); }
.fin-week.no_alcanza .tag, .fin-week.sigue_corto .tag { background: var(--danger-bg); color: var(--danger); }
.fin-week.no_alcanza .val, .fin-week.sigue_corto .val { color: var(--danger); }

.fin-steps { display: flex; align-items: stretch; gap: 8px; flex-wrap: wrap; }
.fin-step { flex: 1; min-width: 150px; background: var(--panel-2); border: 1px solid var(--line);
  border-radius: 11px; padding: 12px 14px; display: flex; flex-direction: column; gap: 2px; }
.fin-step small { font-size: 9px; font-weight: 800; letter-spacing: .06em; color: var(--muted); }
.fin-step strong { font-size: 21px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); }
.fin-step span { font-size: 10.5px; color: var(--muted-2); line-height: 1.35; }
.fin-step.fin { background: var(--primary-bg); border-color: transparent; }
.fin-step.fin strong { color: var(--primary); }
.fin-op { align-self: center; font-size: 17px; font-weight: 800; color: var(--muted); padding: 0 2px; }

.fin-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.fin-table th { padding: 8px 16px; text-align: left; font-size: 9.5px; font-weight: 800; letter-spacing: .05em;
  color: var(--muted); background: var(--panel-2); border-bottom: 1px solid var(--line); }
.fin-table th.r, .fin-table td.r { text-align: right; }
.fin-table td { padding: 9px 16px; border-bottom: 1px solid var(--line); vertical-align: middle; color: var(--text); }
.fin-table td.r { font-variant-numeric: tabular-nums; }
.fin-table tbody tr:last-child td { border-bottom: 0; }
.fin-table tfoot td { padding: 9px 16px; font-weight: 800; background: var(--panel-2); }
.fin-table .sub { display: block; font-size: 10.5px; color: var(--muted-2); margin-top: 1px; }

.fin-sims { display: flex; flex-direction: column; gap: 7px; }
.fin-sim { display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 10px;
  background: var(--panel-2); border: 1px solid var(--line); font-size: 12px; color: var(--text-2); }
.fin-sim .ico { font-size: 13px; font-weight: 800; }
.fin-sim.baja .ico { color: var(--success); }
.fin-sim.sube .ico { color: var(--danger); }
.fin-sim .txt { flex: 1; min-width: 0; }
.fin-sim b { font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); }

.fin-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px; }
.fin-form label { display: flex; flex-direction: column; gap: 4px; font-size: 10px; font-weight: 800;
  letter-spacing: .05em; color: var(--muted); }
.fin-form label.full { grid-column: 1 / -1; }
.fin-form input, .fin-form select { border: 1px solid var(--line); border-radius: 9px; padding: 8px 10px;
  font-family: inherit; font-size: 13px; color: var(--text); background: var(--panel); outline: none; }
.fin-form input:focus, .fin-form select:focus { border-color: var(--primary); box-shadow: 0 0 0 3px var(--focus); }
.fin-seg { display: flex; gap: 5px; flex-wrap: wrap; }
.fin-seg button { flex: 1; min-width: 92px; padding: 8px 10px; border-radius: 9px; border: 1px solid var(--line);
  background: var(--panel); font-family: inherit; font-size: 11.5px; font-weight: 650; color: var(--text-2); cursor: pointer; }
.fin-seg button.on { border-color: var(--primary); background: var(--primary-bg); color: var(--primary); font-weight: 750; }

.fin-drop { grid-column: 1 / -1; border: 1.5px dashed var(--line-strong); border-radius: 11px;
  padding: 15px; text-align: center; cursor: pointer; background: var(--panel-2); }
.fin-drop:hover { border-color: var(--primary); }
.fin-drop .ico { font-size: 22px; display: block; margin-bottom: 5px; }
.fin-drop b { display: block; font-size: 12.5px; font-weight: 700; color: var(--text); }
.fin-drop span { font-size: 11px; color: var(--muted-2); }
.fin-drop.has { border-style: solid; border-color: var(--success); background: var(--success-bg); }
.fin-drop img { max-height: 110px; border-radius: 8px; margin-bottom: 6px; }

.fin-btn { padding: 9px 16px; border-radius: 10px; border: 0; background: var(--primary); color: #fff;
  font-family: inherit; font-size: 13px; font-weight: 750; cursor: pointer; }
.fin-btn:disabled { opacity: .55; cursor: not-allowed; }
.fin-btn.ghost { background: var(--panel); color: var(--text-2); border: 1px solid var(--line); font-weight: 650; }
.fin-btn.sm { padding: 5px 11px; font-size: 11.5px; }

.fin-chip { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px;
  font-size: 10.5px; font-weight: 700; }
.fin-chip.ok { background: var(--success-bg); color: var(--success); }
.fin-chip.no { background: var(--danger-bg); color: var(--danger); }
.fin-chip.lock { background: var(--panel-2); color: var(--muted-2); }

.fin-empty { padding: 28px 18px; text-align: center; color: var(--muted-2); font-size: 12.5px; line-height: 1.6; }
.fin-empty .ico { font-size: 26px; display: block; margin-bottom: 7px; }
.fin-empty b { display: block; font-size: 14px; color: var(--text); margin-bottom: 4px; }

.fin-note { font-size: 11px; color: var(--muted-2); line-height: 1.55; padding: 10px 16px;
  border-top: 1px solid var(--line); background: var(--panel-2); }
.fin-note b { color: var(--text-2); font-weight: 750; }

.fin-bar { display: flex; height: 6px; border-radius: 999px; overflow: hidden; background: var(--panel-3); }
.fin-bar i { display: block; height: 100%; }

.fin-cols { display: flex; gap: 14px; align-items: flex-start; flex-wrap: wrap; }
.fin-cols > * { flex: 1; min-width: 300px; }

@media (max-width: 760px) {
  .fin-form { grid-template-columns: 1fr; }
  .fin-cal td { height: 60px; }
  .fin-week { flex-wrap: wrap; }
}
`;

/* ──────────────────────────────────────────────────────────────────────────
 * Utilidades locales de presentación
 * ────────────────────────────────────────────────────────────────────────── */

function Loading({ que }) {
  return <div className="fin-empty">Cargando {que}…</div>;
}

function ErrorBox({ msg, onRetry }) {
  return (
    <div className="fin-alert danger">
      <span className="ico" aria-hidden="true">⚠️</span>
      <div>
        <b className="t">No se pudo cargar</b>
        {msg}
        {onRetry && (
          <>
            {' '}
            <button type="button" className="fin-btn sm ghost" onClick={onRetry}>Reintentar</button>
          </>
        )}
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * 92 · CALENDARIO FINANCIERO
 * ══════════════════════════════════════════════════════════════════════════ */

function Calendario({ toast }) {
  const { dialog, dialogEl } = useDialog();
  const [periodo, setPeriodo] = useState(periodoActual());
  const [data, setData] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const cargar = useCallback(async (p) => {
    setCargando(true);
    setError('');
    try {
      setData(await apiFetch(`/finanzas/calendario?periodo=${p}`));
    } catch (e) {
      setError(e?.message || 'Error de red.');
      setData(null);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => { cargar(periodo); }, [cargar, periodo]);

  const hoy = data?.hoy || hoyISO();
  const grupos = useMemo(() => agrupaCompromisos(data?.compromisos || []), [data]);

  // En el mes en curso la proyección arranca HOY: la caja de hoy ya contiene
  // lo que pasó del 1 hasta ahora, y volver a sumarlo sería contar el pasado
  // dos veces. En un mes futuro arranca el día 1.
  const desdeDia = periodo === hoy.slice(0, 7) ? Number(hoy.slice(8, 10)) : 1;
  const cajaHoy = data?.caja_hoy?.monto ?? null;
  const excedente = data?.ritmo?.excedente_diario ?? null;

  const semanas = useMemo(
    () => proyeccionSemanal({ periodo, cajaInicial: cajaHoy, excedenteDiario: excedente, porFecha: grupos.porFecha, desdeDia }),
    [periodo, cajaHoy, excedente, grupos.porFecha, desdeDia],
  );

  const aviso = useMemo(
    () => primerDiaSinFondos(recorridoDiario({ periodo, cajaInicial: cajaHoy, excedenteDiario: excedente, porFecha: grupos.porFecha, desdeDia })),
    [periodo, cajaHoy, excedente, grupos.porFecha, desdeDia],
  );

  const asignarDia = async (linea) => {
    const total = diasDelMes(periodo) || 31;
    const val = await dialog.prompt({
      title: `Día de pago · ${linea.linea}`,
      text: `¿Qué día del mes se paga esta línea? Del 1 al ${total}. Se guarda el día, no la fecha: sirve para todos los meses.`,
      label: 'Día del mes',
      type: 'number',
      defaultValue: linea.dia_pago ?? '',
    });
    if (val === null) return;
    const dia = Number(String(val).trim());
    if (!Number.isFinite(dia) || dia < 1 || dia > 31) {
      await dialog.alert({ icon: '⚠️', title: 'Día inválido', text: 'El día de pago va del 1 al 31.' });
      return;
    }
    try {
      await apiFetch(`/finanzas/lineas/${linea.id}/dia-pago`, {
        method: 'PUT',
        body: JSON.stringify({ dia }),
      });
      if (typeof toast === 'function') toast(`«${linea.linea}» ya tiene día de pago: el ${dia}.`, 'success');
      cargar(periodo);
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo guardar', text: e?.message || 'Error de red.' });
    }
  };

  if (cargando && !data) return <Loading que="el calendario" />;
  if (error) return <ErrorBox msg={error} onRetry={() => cargar(periodo)} />;
  if (!data) return null;

  const t = data.totales;
  const sinDia = data.sin_dia_pago || [];
  const grid = cuadriculaDelMes(periodo);

  return (
    <div className="fin">
      {dialogEl}

      {/* ── Las dos cifras de cabecera ── */}
      <div className="fin-kpis">
        <div className="fin-kpi main">
          <small>PAGOS DE {mesCorto(periodo).toUpperCase()}</small>
          <strong>{money(t.programado)}</strong>
          <span>
            {t.n_compromisos} compromiso{t.n_compromisos === 1 ? '' : 's'} con fecha
            {t.mayor_dia ? <> · el más grande el <b>{t.mayor_dia}</b></> : null}
          </span>
        </div>
        <div className="fin-kpi">
          <small>EXCEDENTE ESTIMADO DEL MES</small>
          <strong>{data.ritmo.excedente_mes === null ? '—' : money(data.ritmo.excedente_mes)}</strong>
          <span>
            {data.ritmo.excedente_mes === null
              ? 'No calculable: ninguna venta de los últimos 30 días tiene lote enlazado, así que no hay margen real.'
              : <>ventas − reposición de mercadería − gastos no programados, al ritmo de los últimos {data.ritmo.dias} días</>}
          </span>
        </div>
        <div className="fin-kpi">
          <small>CAJA HOY</small>
          <strong>{cajaHoy === null ? '—' : money(cajaHoy)}</strong>
          <span>
            {cajaHoy === null
              ? 'No hay caja abierta: sin ese saldo la proyección no arranca.'
              : 'efectivo esperado de la caja abierta'}
          </span>
        </div>
      </div>

      {/* ── El aviso que justifica la pantalla ── */}
      {aviso && (
        <div className="fin-alert danger">
          <span className="ico" aria-hidden="true">⚠️</span>
          <div>
            <b className="t">Del {aviso.dia} no alcanza</b>
            Con el ritmo de hoy llegas al {aviso.dia} con <b>{money(aviso.saldoAntes)}</b> y ese día
            pagas <b>{money(aviso.pagoDelDia)}</b>. Faltan <b>{money(aviso.faltante)}</b>.
          </div>
        </div>
      )}

      {/* ── El mes ── */}
      <div className="fin-card">
        <header>
          <div className="fin-nav">
            <button type="button" onClick={() => setPeriodo(mueve(periodo, -1))} aria-label="Mes anterior">‹</button>
            <b>{tituloPeriodo(periodo)}</b>
            <button type="button" onClick={() => setPeriodo(mueve(periodo, 1))} aria-label="Mes siguiente">›</button>
          </div>
          <span className="sp" />
          <h3 style={{ textTransform: 'none', letterSpacing: 0, fontSize: 11 }}>
            hoy es {hoy}
          </h3>
        </header>

        <div style={{ padding: '10px 16px 14px' }}>
          <table className="fin-cal">
            <thead>
              <tr>{DIAS_CORTOS.map((d) => <th key={d}>{d}</th>)}</tr>
            </thead>
            <tbody>
              {grid.map((fila, i) => (
                <tr key={i}>
                  {fila.map((c) => {
                    const evs = grupos.porFecha[c.fecha] || [];
                    const corto = aviso && aviso.fecha === c.fecha;
                    return (
                      <td key={c.fecha} className={`${c.delMes ? '' : 'out'} ${c.fecha === hoy ? 'today' : ''}`}>
                        <span className="num">
                          {c.dia}{c.dia === 1 && !c.delMes ? ` ${mesCorto(c.fecha.slice(0, 7))}` : ''}
                        </span>
                        {evs.map((e) => (
                          <span key={e.id} className={`fin-ev ${e.tipo === 'proveedor' ? 'prov' : 'fijo'} ${corto ? 'corto' : ''}`}>
                            {e.etiqueta}
                            <b>{money(e.monto)}</b>
                            {corto && <i>faltan {money(aviso.faltante)}</i>}
                          </span>
                        ))}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="fin-leg">
          <span><i style={{ background: 'var(--primary-bg)' }} /> Factura de proveedor (cuentas por pagar)</span>
          <span><i style={{ background: 'var(--warning-bg)' }} /> Gasto fijo del presupuesto</span>
        </div>
      </div>

      {/* ── Lo que todavía no tiene día ── */}
      {sinDia.length > 0 && (
        <div className="fin-card">
          <header><h3>Requiere captura nueva</h3></header>
          <div className="body" style={{ paddingBottom: 8 }}>
            <div className="fin-alert warn" style={{ marginBottom: 10 }}>
              <span className="ico" aria-hidden="true">🗓️</span>
              <div>
                <b>{sinDia.length} gasto{sinDia.length === 1 ? '' : 's'} fijo{sinDia.length === 1 ? '' : 's'} del
                mes ({money(t.monto_sin_dia_pago)}) no tiene{sinDia.length === 1 ? '' : 'n'} día de pago.</b>{' '}
                El presupuesto guarda el mes, no el día. Mientras no lo tengan, no entran al calendario ni a la
                proyección de caja — colgarlos de una fecha inventada sería peor que no mostrarlos.
              </div>
            </div>
          </div>
          <table className="fin-table">
            <tbody>
              {sinDia.map((l) => (
                <tr key={l.id}>
                  <td>{l.linea}</td>
                  <td className="r">{money(l.monto)}</td>
                  <td className="r" style={{ width: 130 }}>
                    <button type="button" className="fin-btn sm" onClick={() => asignarDia(l)}>Asignar día →</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ── ¿Cuánto efectivo necesito y cuándo? ── */}
      <div className="fin-card">
        <header>
          <h3>¿Cuánto efectivo necesito y cuándo?</h3>
        </header>
        {semanas.length === 0 ? (
          <div className="fin-empty">
            <span className="ico" aria-hidden="true">🧮</span>
            <b>Todavía no se puede proyectar la caja</b>
            {cajaHoy === null
              ? 'Falta el punto de partida: no hay ninguna caja abierta.'
              : 'Falta el margen real: ninguna venta de los últimos 30 días tiene lote enlazado, así que no se sabe cuánto deja un día de operación.'}
          </div>
        ) : (
          <>
            <div className="fin-weeks">
              {semanas.map((s) => (
                <div key={s.n} className={`fin-week ${s.estado}`}>
                  <div className="lbl">
                    <b>Sem. {s.n} · {s.desde}–{s.hasta} {mesCorto(periodo)}</b>
                    <span>
                      {s.paga > 0 ? <>paga <b>{money(s.paga)}</b> · </> : 'sin pagos programados · '}
                      excedente {s.entra >= 0 ? '+' : '−'}{money(Math.abs(s.entra)).replace('S/ ', '')}
                    </span>
                  </div>
                  <div className="val">{s.saldo < 0 ? `− ${money(Math.abs(s.saldo))}` : money(s.saldo)}</div>
                  <div className="tag">{ETIQUETA_ESTADO[s.estado]}</div>
                </div>
              ))}
            </div>
            <div className="fin-note">
              Caja al cierre de cada semana = <b>lo que hay</b> + el excedente de sus días − los pagos de esa
              semana. El excedente diario ({excedente === null ? '—' : money(excedente)}) sale del margen real
              de los últimos {data.ritmo.dias} días ({pct(data.ritmo.margen_pct)}) menos los gastos del mes que
              <b> no</b> están en el calendario ({money(data.ritmo.gastos_no_programados_mes)} ÷ {data.dias_mes} días).
              Los fijos que sí tienen día ya se descuentan en su casilla: restarlos dos veces sería mentir en rojo.
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * 151 · PUNTO DE EQUILIBRIO
 * ══════════════════════════════════════════════════════════════════════════ */

const MOTIVO_ICONO = {
  sin_presupuesto: '📋',
  sin_dias_con_venta: '🗓️',
  sin_margen: '🏷️',
  margen_no_positivo: '📉',
};

function Equilibrio({ onIrAGastos }) {
  const [periodo, setPeriodo] = useState(periodoActual());
  const [data, setData] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [escala, setEscala] = useState('dia');

  const cargar = useCallback(async (p) => {
    setCargando(true);
    setError('');
    try {
      setData(await apiFetch(`/finanzas/punto-equilibrio?periodo=${p}`));
    } catch (e) {
      setError(e?.message || 'Error de red.');
      setData(null);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => { cargar(periodo); }, [cargar, periodo]);

  const base = useMemo(() => (data?.disponible
    ? puntoEquilibrio({
      gastosFijos: data.gastos_fijos.total,
      diasConVenta: data.dias_con_venta,
      margenPct: data.margen.pct,
    })
    : null), [data]);

  const sims = useMemo(() => {
    if (!base) return [];
    const margenMas = Math.round((base.margenPct + 3) * 10) / 10;
    const out = [
      {
        key: 'margen',
        txt: <>Si subes el margen a <b>{margenMas} %</b> (menos descuentos)</>,
        sim: simularEquilibrio(base, { margenPct: margenMas }),
      },
      {
        key: 'sueldo',
        txt: <>Si contratas a alguien más (<b>+{money(1600)}</b> fijos)</>,
        sim: simularEquilibrio(base, { gastosFijos: base.gastosFijos + 1600 }),
      },
    ];
    const totalDias = diasDelMes(periodo);
    if (totalDias && base.diasConVenta < totalDias) {
      out.push({
        key: 'dias',
        txt: <>Si abres los {totalDias - base.diasConVenta} día{totalDias - base.diasConVenta === 1 ? '' : 's'} que
          hoy cierras (<b>{totalDias} días</b>)</>,
        sim: simularEquilibrio(base, { diasConVenta: totalDias }),
      });
    }
    return out.filter((s) => s.sim);
  }, [base, periodo]);

  if (cargando && !data) return <Loading que="el punto de equilibrio" />;
  if (error) return <ErrorBox msg={error} onRetry={() => cargar(periodo)} />;
  if (!data) return null;

  const nav = (
    <div className="fin-nav">
      <button type="button" onClick={() => setPeriodo(mueve(periodo, -1))} aria-label="Mes anterior">‹</button>
      <b>{tituloPeriodo(periodo)}</b>
      <button type="button" onClick={() => setPeriodo(mueve(periodo, 1))} aria-label="Mes siguiente">›</button>
    </div>
  );

  /* ── Sin los insumos, la cifra NO se muestra: se pide lo que falta ────── */
  if (!data.disponible) {
    return (
      <div className="fin">
        <div className="fin-card">
          <header>{nav}<span className="sp" /><h3>Punto de equilibrio</h3></header>
          <div className="fin-empty">
            <span className="ico" aria-hidden="true">{MOTIVO_ICONO[data.motivo] || 'ℹ️'}</span>
            <b>Todavía no hay punto de equilibrio</b>
            {data.mensaje}
            {data.motivo === 'sin_presupuesto' && (
              <div style={{ marginTop: 14 }}>
                <button type="button" className="fin-btn" onClick={onIrAGastos}>Cargar el presupuesto →</button>
              </div>
            )}
            {(data.motivo === 'sin_margen' || data.motivo === 'margen_no_positivo') && data.margen.items_sin_lote > 0 && (
              <div style={{ marginTop: 12, fontSize: 11.5 }}>
                {data.margen.items_sin_lote} ítem{data.margen.items_sin_lote === 1 ? '' : 's'} vendido
                {data.margen.items_sin_lote === 1 ? '' : 's'} sin lote enlazado, en {data.margen.ventas_sin_lote} venta
                {data.margen.ventas_sin_lote === 1 ? '' : 's'}.
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const hoy = data.hoy;
  const dia = estadoDelDia({ vendido: hoy.venta, ventaDiaria: data.venta_diaria, margenPct: data.margen.pct });
  const mensual = escala === 'mes';
  const factor = mensual ? data.dias_con_venta : 1;

  return (
    <div className="fin">
      {/* ── La cifra ── */}
      <div className="fin-kpis">
        <div className="fin-kpi main">
          <small>PARA NO PERDER, VENDE AL DÍA</small>
          <strong>{money(data.venta_diaria)}</strong>
          <span>Debajo de esa línea el día te cuesta plata, aunque hayas vendido.</span>
        </div>
        <div className="fin-kpi">
          <small>{hoy.en_periodo ? 'HOY LLEVAS' : 'ÚLTIMO DÍA DEL PERIODO'}</small>
          <strong style={{ color: dia?.cubierto ? 'var(--success)' : 'var(--danger)' }}>{money(hoy.venta)}</strong>
          <span>
            {dia?.cubierto
              ? <>✅ Cubierto · {money(dia.diferencia)} por encima · ganas <b>{money(dia.utilidad)}</b></>
              : <>🔴 {money(Math.abs(dia?.diferencia ?? 0))} por debajo · el día pierde <b>{money(Math.abs(dia?.utilidad ?? 0))}</b></>}
          </span>
        </div>
        <div className="fin-kpi">
          <small>ESTE MES</small>
          <strong>{data.resumen_dias.encima} <span style={{ fontSize: 14, fontWeight: 700 }}>por encima</span></strong>
          <span>{data.resumen_dias.debajo} por debajo · sobre {data.dias_con_venta} días con venta hasta {data.corte}</span>
        </div>
      </div>

      {/* ── De dónde sale ── */}
      <div className="fin-card">
        <header>
          {nav}
          <span className="sp" />
          <h3>De dónde sale ese {money(data.venta_diaria)}</h3>
          <div className="fin-seg" style={{ flex: '0 0 auto' }}>
            <button type="button" className={escala === 'dia' ? 'on' : ''} onClick={() => setEscala('dia')}>Al día</button>
            <button type="button" className={escala === 'mes' ? 'on' : ''} onClick={() => setEscala('mes')}>Al mes</button>
          </div>
        </header>
        <div className="body">
          <div className="fin-steps">
            <div className="fin-step">
              <small>GASTOS FIJOS DEL MES</small>
              <strong>{money(data.gastos_fijos.total)}</strong>
              <span>{data.gastos_fijos.n_lineas} línea{data.gastos_fijos.n_lineas === 1 ? '' : 's'} del presupuesto</span>
            </div>
            <div className="fin-op" aria-hidden="true">÷</div>
            <div className="fin-step">
              <small>DÍAS QUE ABRES</small>
              <strong>{data.dias_con_venta}</strong>
              <span>días con venta en {mesCorto(periodo)}</span>
            </div>
            <div className="fin-op" aria-hidden="true">=</div>
            <div className="fin-step">
              <small>CUESTA ABRIR {mensual ? 'EL MES' : 'UN DÍA'}</small>
              <strong>{money(data.costo_dia * factor)}</strong>
              <span>antes de comprar nada</span>
            </div>
            <div className="fin-op" aria-hidden="true">÷</div>
            <div className="fin-step">
              <small>TU MARGEN</small>
              <strong>{pct(data.margen.pct)}</strong>
              <span>de cada S/ 100, S/ {Math.round(data.margen.pct)} tuyos</span>
            </div>
            <div className="fin-op" aria-hidden="true">=</div>
            <div className="fin-step fin">
              <small>DEBES VENDER</small>
              <strong>{money(data.venta_diaria * factor)}</strong>
              <span>{mensual ? 'en el mes' : 'al día'}, para quedar en cero</span>
            </div>
          </div>
        </div>
        <div className="fin-note">
          El margen sale de tus ventas reales del periodo con el <b>costo del lote</b> con que salió cada producto
          ({money(data.margen.venta_con_lote)} vendidos contra {money(data.margen.costo_con_lote)} de costo, en{' '}
          {data.margen.ventas_evaluadas} venta{data.margen.ventas_evaluadas === 1 ? '' : 's'}).{' '}
          {data.margen.items_sin_lote > 0 ? (
            <>
              <b>{data.margen.items_sin_lote} ítem{data.margen.items_sin_lote === 1 ? '' : 's'}</b> de{' '}
              <b>{data.margen.ventas_sin_lote} venta{data.margen.ventas_sin_lote === 1 ? '' : 's'}</b> quedaron fuera
              por no tener lote asignado ({money(data.margen.venta_sin_lote)}): el margen está calculado sobre el{' '}
              <b>{data.margen.cobertura_pct} %</b> de las ventas. Nunca se rellena con el costo de la ficha del
              producto — está por caja en buena parte del catálogo y llega a mentir 34×.
            </>
          ) : (
            <>Las {data.margen.ventas_evaluadas} ventas del periodo tienen lote enlazado: el margen cubre el 100 % de lo vendido.</>
          )}
        </div>
      </div>

      <div className="fin-cols">
        {/* ── Las líneas fijas ── */}
        <div className="fin-card">
          <header><h3>Las {data.gastos_fijos.n_lineas} líneas fijas · {mesCorto(periodo)}</h3></header>
          <table className="fin-table">
            <tbody>
              {data.gastos_fijos.lineas.map((l) => (
                <tr key={l.id}>
                  <td>{l.linea}</td>
                  <td className="r">{money(l.monto)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total fijo</td>
                <td className="r">{money(data.gastos_fijos.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* ── Si algo cambia, la línea se mueve ── */}
        <div className="fin-card">
          <header><h3>Si algo cambia, la línea se mueve</h3></header>
          <div className="body">
            <div className="fin-sims">
              {sims.map((s) => (
                <div key={s.key} className={`fin-sim ${s.sim.baja ? 'baja' : 'sube'}`}>
                  <span className="ico" aria-hidden="true">{s.sim.baja ? '↓' : '↑'}</span>
                  <span className="txt">{s.txt}</span>
                  <b>{money(s.sim.ventaDiaria)}</b>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * 149 · GASTO CON FOTO DEL RECIBO
 * ══════════════════════════════════════════════════════════════════════════ */

const FORM_VACIO = { fecha: hoyISO(), concepto: '', budget_id: '', monto: '', medio_pago: 'efectivo_caja' };

function Gastos({ toast }) {
  const { dialog, dialogEl } = useDialog();
  const [periodo, setPeriodo] = useState(periodoActual());
  const [data, setData] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [filtro, setFiltro] = useState('todos');
  const [form, setForm] = useState(FORM_VACIO);
  const [foto, setFoto] = useState(null);
  const [preview, setPreview] = useState('');
  const [guardando, setGuardando] = useState(false);
  const fileRef = useRef(null);
  const adjuntarRef = useRef(null);
  const [adjuntandoA, setAdjuntandoA] = useState(null);

  const cargar = useCallback(async (p) => {
    setCargando(true);
    setError('');
    try {
      setData(await apiFetch(`/finanzas/gastos?periodo=${p}`));
    } catch (e) {
      setError(e?.message || 'Error de red.');
      setData(null);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => { cargar(periodo); }, [cargar, periodo]);

  // La previsualización se libera al cambiar de archivo: si no, cada foto
  // elegida deja un objectURL vivo hasta que se recargue la vista.
  useEffect(() => {
    if (!foto || !String(foto.type || '').startsWith('image/')) { setPreview(''); return undefined; }
    const url = URL.createObjectURL(foto);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [foto]);

  const elegirFoto = (file) => {
    if (!file) { setFoto(null); return; }
    const v = validaFoto(file);
    if (!v.ok) {
      if (typeof toast === 'function') toast(v.error, 'error');
      return;
    }
    setFoto(file);
  };

  const guardar = async (e) => {
    e.preventDefault();
    const monto = Number(form.monto);
    if (!Number.isFinite(monto) || monto <= 0) {
      await dialog.alert({ icon: '⚠️', title: 'Falta el monto', text: 'El monto del gasto debe ser mayor a cero.' });
      return;
    }
    if (!form.concepto.trim()) {
      await dialog.alert({ icon: '⚠️', title: 'Falta el concepto', text: '¿En qué se gastó? Sin concepto el gasto no se puede revisar después.' });
      return;
    }
    setGuardando(true);
    try {
      const fd = new FormData();
      fd.append('fecha', form.fecha);
      fd.append('concepto', form.concepto.trim());
      fd.append('monto', String(monto));
      fd.append('medio_pago', form.medio_pago);
      if (form.budget_id) fd.append('budget_id', String(form.budget_id));
      if (foto) fd.append('foto', foto);
      await apiFetch('/finanzas/gastos', { method: 'POST', body: fd });
      if (typeof toast === 'function') {
        toast(
          form.medio_pago === 'efectivo_caja'
            ? `Gasto guardado · sale de caja ${money(monto)}`
            : 'Gasto guardado.',
          'success',
        );
      }
      setForm({ ...FORM_VACIO, fecha: form.fecha, budget_id: form.budget_id, medio_pago: form.medio_pago });
      setFoto(null);
      if (fileRef.current) fileRef.current.value = '';
      cargar(periodo);
    } catch (err) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo guardar', text: err?.message || 'Error de red.' });
    } finally {
      setGuardando(false);
    }
  };

  const adjuntar = async (gastoId, file) => {
    if (!file) return;
    const v = validaFoto(file);
    if (!v.ok) { if (typeof toast === 'function') toast(v.error, 'error'); return; }
    try {
      const fd = new FormData();
      fd.append('foto', file);
      await apiFetch(`/finanzas/gastos/${gastoId}/foto`, { method: 'POST', body: fd });
      if (typeof toast === 'function') toast('Foto adjuntada.', 'success');
      cargar(periodo);
    } catch (err) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo adjuntar', text: err?.message || 'Error de red.' });
    }
  };

  // La imagen vive en un bucket privado: se trae con la sesión y se abre en
  // una pestaña como blob. No hay URL pública que compartir por error.
  const verFoto = async (g) => {
    try {
      const { blob } = await fetchApiBlob(`/finanzas/gastos/${g.id}/foto`, g.foto_nombre || `recibo-${g.id}`);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo abrir la foto', text: err?.message || 'Error de red.' });
    }
  };

  if (cargando && !data) return <Loading que="los gastos" />;
  if (error) return <ErrorBox msg={error} onRetry={() => cargar(periodo)} />;
  if (!data) return null;

  const rows = filtraGastos(data.rows, filtro);
  const sinFoto = data.totales.sin_foto;
  const lineaSel = data.lineas.find((l) => String(l.id) === String(form.budget_id));

  return (
    <div className="fin">
      {dialogEl}

      {!data.totales.soporte_foto && (
        <div className="fin-alert warn">
          <span className="ico" aria-hidden="true">⚠️</span>
          <div>Esta instancia todavía no tiene la migración de la foto del gasto: se pueden registrar gastos,
          pero no adjuntar el recibo.</div>
        </div>
      )}

      <div className="fin-cols">
        {/* ── El formulario: lo llena quien paga, desde el celular ── */}
        <div className="fin-card" style={{ flex: '0 0 380px' }}>
          <header>
            <h3>Registrar gasto</h3>
            <span className="sp" />
            <h3 style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 600 }}>lo hace quien paga</h3>
          </header>
          <form className="body" onSubmit={guardar}>
            <div className="fin-form">
              <label>
                FECHA
                <input type="date" value={form.fecha} onChange={(e) => setForm({ ...form, fecha: e.target.value })} />
              </label>
              <label>
                MONTO S/
                <input
                  type="number" step="0.01" min="0" inputMode="decimal" placeholder="0.00"
                  value={form.monto} onChange={(e) => setForm({ ...form, monto: e.target.value })}
                />
              </label>
              <label className="full">
                CONCEPTO
                <input
                  type="text" placeholder="Taxi al mayorista" maxLength={200}
                  value={form.concepto} onChange={(e) => setForm({ ...form, concepto: e.target.value })}
                />
              </label>
              <label className="full">
                LÍNEA DEL PRESUPUESTO
                <select value={form.budget_id} onChange={(e) => setForm({ ...form, budget_id: e.target.value })}>
                  <option value="">Sin línea</option>
                  {data.lineas.map((l) => (
                    <option key={l.id} value={l.id}>{l.linea} · {l.tipo}</option>
                  ))}
                </select>
              </label>
              <div className="full">
                <label style={{ marginBottom: 5 }}>CÓMO SE PAGÓ</label>
                <div className="fin-seg">
                  {MEDIOS.map((m) => (
                    <button
                      key={m.id} type="button"
                      className={form.medio_pago === m.id ? 'on' : ''}
                      onClick={() => setForm({ ...form, medio_pago: m.id })}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                {form.medio_pago === 'efectivo_caja' && (
                  <p style={{ margin: '7px 0 0', fontSize: 11, color: 'var(--muted-2)', lineHeight: 1.45 }}>
                    Con «Efectivo de caja» el gasto <b>sale del cajón</b> y ya cuenta en el cuadre del turno —
                    no se digita dos veces. Hace falta una caja abierta.
                  </p>
                )}
              </div>

              <button
                type="button"
                className={`fin-drop ${foto ? 'has' : ''}`}
                onClick={() => fileRef.current?.click()}
                disabled={!data.totales.soporte_foto}
              >
                {preview && <img src={preview} alt="Vista previa del recibo" />}
                {!preview && <span className="ico" aria-hidden="true">📷</span>}
                <b>{foto ? foto.name : 'Tomar foto o subir del celular'}</b>
                <span>
                  {foto
                    ? `${humanBytes(foto.size)} · toca para cambiarla`
                    : 'En el celular abre la cámara directo. Se guarda junto al gasto.'}
                </span>
              </button>
              <input
                ref={fileRef} type="file" accept="image/*,application/pdf" capture="environment"
                style={{ display: 'none' }}
                onChange={(e) => elegirFoto(e.target.files?.[0] || null)}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 13 }}>
              <button type="submit" className="fin-btn" disabled={guardando}>
                {guardando ? 'Guardando…' : 'Guardar gasto'}
              </button>
              {form.medio_pago === 'efectivo_caja' && Number(form.monto) > 0 && (
                <span style={{ fontSize: 11.5, color: 'var(--muted-2)' }}>
                  sale de caja {money(form.monto)}
                </span>
              )}
            </div>

            {lineaSel && (
              <div className="fin-alert info" style={{ marginTop: 13 }}>
                <span className="ico" aria-hidden="true">📊</span>
                <div>
                  <b className="t">Línea {lineaSel.linea}</b>
                  {money(lineaSel.gastado)} de {money(lineaSel.presupuestado)}
                  {lineaSel.presupuestado > 0 && (
                    <> · quedan <b>{money(lineaSel.saldo)}</b></>
                  )}
                  <div className="fin-bar" style={{ marginTop: 6 }}>
                    <i style={{
                      width: `${Math.min(100, lineaSel.avance_pct ?? 0)}%`,
                      background: (lineaSel.avance_pct ?? 0) > 100 ? 'var(--danger)' : 'var(--primary)',
                    }}
                    />
                  </div>
                </div>
              </div>
            )}
          </form>
        </div>

        {/* ── El listado, con el filtro que de verdad se usa ── */}
        <div className="fin-card">
          <header>
            <div className="fin-nav">
              <button type="button" onClick={() => setPeriodo(mueve(periodo, -1))} aria-label="Mes anterior">‹</button>
              <b>Gastos de {tituloPeriodo(periodo).toLowerCase()}</b>
              <button type="button" onClick={() => setPeriodo(mueve(periodo, 1))} aria-label="Mes siguiente">›</button>
            </div>
            <span className="sp" />
            <h3 style={{ textTransform: 'none', letterSpacing: 0 }}>
              {money(data.totales.total)} de {money(data.totales.presupuestado)} presupuestado
            </h3>
          </header>

          <div style={{ padding: '10px 16px' }}>
            <div className="fin-seg">
              <button type="button" className={filtro === 'todos' ? 'on' : ''} onClick={() => setFiltro('todos')}>
                Todos · {data.totales.n}
              </button>
              <button type="button" className={filtro === 'sin_foto' ? 'on' : ''} onClick={() => setFiltro('sin_foto')}>
                Sin foto · {sinFoto}
              </button>
              <button type="button" className={filtro === 'con_foto' ? 'on' : ''} onClick={() => setFiltro('con_foto')}>
                Con foto · {data.totales.n - sinFoto}
              </button>
            </div>
          </div>

          {rows.length === 0 ? (
            <div className="fin-empty">
              <span className="ico" aria-hidden="true">{filtro === 'sin_foto' ? '✅' : '🧾'}</span>
              <b>{filtro === 'sin_foto' ? 'Todos los gastos tienen su recibo' : 'Sin gastos en este mes'}</b>
              {filtro === 'sin_foto'
                ? 'Nada que reclamarle a nadie: el mes cierra con sustento completo.'
                : 'Registra el primero con el formulario de la izquierda.'}
            </div>
          ) : (
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Concepto</th>
                  <th>Respaldo</th>
                  <th className="r">Monto</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((g) => (
                  <tr key={g.id}>
                    <td>
                      {g.concepto}
                      <span className="sub">
                        {g.fecha.slice(8, 10)}/{g.fecha.slice(5, 7)} · {g.linea || 'Sin línea'} ·{' '}
                        {(MEDIOS.find((m) => m.id === g.medio_pago)?.label || g.medio_pago).toLowerCase()}
                        {g.user_name ? ` · ${g.user_name}` : ''}
                        {g.bloqueado ? ' · generado desde Personal' : ''}
                        {g.cash_movement_id ? ` · movimiento de caja #${g.cash_movement_id}` : ''}
                      </span>
                    </td>
                    <td>
                      {g.tiene_foto ? (
                        <>
                          <span className="fin-chip ok">📎 Con foto</span>
                          <span className="sub">
                            <button type="button" className="fin-btn sm ghost" onClick={() => verFoto(g)}>
                              Ver foto grande →
                            </button>
                          </span>
                        </>
                      ) : g.bloqueado ? (
                        <span className="fin-chip lock">🔒 Automático</span>
                      ) : (
                        <>
                          <span className="fin-chip no">Sin foto</span>
                          <span className="sub">
                            <button
                              type="button" className="fin-btn sm"
                              disabled={!data.totales.soporte_foto}
                              onClick={() => { setAdjuntandoA(g.id); adjuntarRef.current?.click(); }}
                            >
                              Adjuntar
                            </button>
                          </span>
                        </>
                      )}
                    </td>
                    <td className="r">{money(g.monto)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <input
            ref={adjuntarRef} type="file" accept="image/*,application/pdf" capture="environment"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0] || null;
              e.target.value = '';
              if (adjuntandoA) adjuntar(adjuntandoA, f);
              setAdjuntandoA(null);
            }}
          />

          <div className="fin-note">
            La foto es el <b>respaldo</b>: cuando el dueño revisa el mes no discute de memoria, abre la imagen.
            El filtro <b>«Sin foto»</b> es lo que de verdad se usa — te dice qué gasto quedó sin sustento y de
            quién. Lo que genera Personal (adelantos y pagos de planilla) queda bloqueado acá: se corrige en su
            módulo y el gasto se mueve solo.
          </div>
        </div>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * El módulo
 * ══════════════════════════════════════════════════════════════════════════ */

export function MicroFinanzasView(props) {
  const [tab, setTab] = useState('calendario');

  return (
    <div>
      <style>{CSS}</style>

      <div className="fin-head" style={{ marginBottom: 12 }}>
        <h2>Finanzas</h2>
        <p>
          Caja te dice cuánto hay. Finanzas te dice <b>cuánto vas a necesitar</b>. Todo sale de lo que ya
          registras: compras a crédito, gastos del presupuesto y ventas del POS.
        </p>
      </div>

      <div className="fin-tabs">
        <button type="button" className={tab === 'calendario' ? 'on' : ''} onClick={() => setTab('calendario')}>
          Calendario
        </button>
        <button type="button" className={tab === 'equilibrio' ? 'on' : ''} onClick={() => setTab('equilibrio')}>
          Punto de equilibrio
        </button>
        <button type="button" className={tab === 'gastos' ? 'on' : ''} onClick={() => setTab('gastos')}>
          Gastos
        </button>
        <span className="sp" />
      </div>

      {tab === 'calendario' && <Calendario {...props} />}
      {tab === 'equilibrio' && <Equilibrio {...props} onIrAGastos={() => setTab('gastos')} />}
      {tab === 'gastos' && <Gastos {...props} />}
    </div>
  );
}

export default MicroFinanzasView;
