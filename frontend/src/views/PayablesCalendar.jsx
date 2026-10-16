import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, Field, money } from '../core/shared.jsx';
import { Kpi, Modal, useDialog } from '../components/ui.jsx';
import {
  ETIQUETA_ESTADO,
  agrupaCompromisos,
  cuadriculaDelMes,
  diasDelMes,
  primerDiaSinFondos,
  proyeccionSemanal,
  recorridoDiario,
} from '../core/finanzas.js';

/* ════════════════════════════════════════════════════════════════════════════
 * Calendario de CUENTAS POR PAGAR — versión COMPLETA.
 *
 * Vive dentro de Compras → Cuentas por pagar, como su tercera pestaña. La
 * tabla dice CUÁNTO debes; el calendario dice CUÁNDO, y —lo que el cliente
 * pidió— avisa antes de que venza.
 *
 * NO duplica nada del calendario del plan micro. Consume el MISMO endpoint
 * (GET /finanzas/calendario) y la MISMA aritmética pura y testeada
 * (core/finanzas.js): compromisos por día, proyección semanal de caja y el
 * primer día en que no alcanza. Lo único propio de esta pantalla es el
 * lenguaje visual —acá se usa el de la versión completa (panel, Kpi, Badge,
 * Modal), no el skin `fin-*` del micro— y las dos cosas que faltaban:
 *
 *   · AGENDAR: arrastrar una cuenta a otro día (o tocarla y elegir la fecha).
 *     PUT /payables/{id}/fecha-pago para las facturas de proveedor y
 *     PUT /finanzas/lineas/{id}/dia-pago para las líneas fijas del presupuesto.
 *   · ALERTAR: el aviso por correo con anticipación, configurable por empresa.
 *     GET/PUT /payables/alertas y POST /payables/alertas/prueba.
 *
 * REGLA QUE NO SE NEGOCIA: lo que no tiene fecha NO se coloca en una casilla.
 * Aparece en «Sin fecha · agendar» hasta que alguien le ponga una. Colgar una
 * factura del día 1 porque hay que dibujarla en algún lado es inventar un dato
 * y hace que la proyección de caja mienta.
 * ══════════════════════════════════════════════════════════════════════════ */

const DIAS_CORTOS = ['LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB', 'DOM'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
  'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];

const hoyISO = () => new Date().toISOString().slice(0, 10);
const periodoActual = () => hoyISO().slice(0, 7);

/** «2026-09» → «Setiembre 2026». */
function tituloPeriodo(p) {
  const m = Number(String(p).slice(5, 7)) - 1;
  const nombre = MESES[m] || '';
  return `${nombre.charAt(0).toUpperCase()}${nombre.slice(1)} ${String(p).slice(0, 4)}`;
}

/** Mueve el periodo n meses. */
function mueve(p, n) {
  const y = Number(String(p).slice(0, 4));
  const m = Number(String(p).slice(5, 7)) - 1 + n;
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

const saldoDe = (r) => Math.round((Number(r?.amount || 0) - Number(r?.paid_amount || 0)) * 100) / 100;

/* ══════════════════════════════════════════════════════════════════════════ */

export function PayablesCalendar({ payables = [], toast, onChanged }) {
  const { dialog, dialogEl } = useDialog();
  const [periodo, setPeriodo] = useState(periodoActual());
  const [data, setData] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);

  // Arrastre: qué compromiso viaja y sobre qué casilla está.
  const [arrastra, setArrastra] = useState(null);
  const [sobre, setSobre] = useState(null);

  const [alertasOpen, setAlertasOpen] = useState(false);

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
  // lo que pasó del 1 hasta ahora y volver a sumarlo contaría el pasado dos
  // veces. En un mes futuro arranca el día 1.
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

  // Cuentas por pagar con saldo y SIN vencimiento cargado. Salen de la tabla
  // que la pestaña hermana ya tiene en memoria: el endpoint del calendario
  // solo devuelve lo que tiene fecha, y con razón.
  const sinFecha = useMemo(() => asArray(payables)
    .filter((r) => r?.status !== 'pagado' && !r?.due_date && saldoDe(r) > 0.004)
    .sort((a, b) => saldoDe(b) - saldoDe(a)), [payables]);

  const montoSinFecha = useMemo(
    () => Math.round(sinFecha.reduce((a, r) => a + saldoDe(r), 0) * 100) / 100,
    [sinFecha],
  );

  const totales = data?.totales || {};
  const vencido = useMemo(() => {
    let monto = 0; let n = 0;
    for (const c of data?.compromisos || []) {
      if (c?.vencido) { monto += Number(c.monto || 0); n += 1; }
    }
    return { monto: Math.round(monto * 100) / 100, n };
  }, [data]);

  /* ── Agendar ──────────────────────────────────────────────────────────── */

  /**
   * Mueve un compromiso a otra fecha. Las dos naturalezas se guardan distinto
   * y no da lo mismo:
   *  · factura de proveedor → una FECHA concreta (vence el 5 de setiembre).
   *  · línea fija del presupuesto → un DÍA del mes (el alquiler es «el 10»,
   *    todos los meses), por eso no se puede arrastrar fuera del mes.
   */
  const reprogramar = useCallback(async (comp, fecha) => {
    if (!comp || !fecha || comp.fecha === fecha) return;
    setGuardando(true);
    try {
      if (comp.tipo === 'fijo') {
        if (fecha.slice(0, 7) !== periodo) {
          toast?.('Un gasto fijo se agenda por día del mes, no por fecha: no se puede mover a otro mes.', 'warning');
          return;
        }
        const dia = Number(fecha.slice(8, 10));
        await apiFetch(`/finanzas/lineas/${comp.ref_id}/dia-pago`, {
          method: 'PUT', body: JSON.stringify({ dia }),
        });
        toast?.(`«${comp.etiqueta}» se paga el ${dia} de cada mes.`, 'success');
      } else {
        await apiFetch(`/payables/${comp.ref_id}/fecha-pago`, {
          method: 'PUT', body: JSON.stringify({ fecha }),
        });
        toast?.(`«${comp.etiqueta}» quedó agendada para el ${fecha}.`, 'success');
      }
      await cargar(periodo);
      onChanged?.();
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo reprogramar', text: e?.message || 'Error de red.' });
    } finally {
      setGuardando(false);
    }
  }, [periodo, cargar, onChanged, toast, dialog]);

  /** Toque/click sobre un compromiso: la alternativa al arrastre. */
  const editarFecha = useCallback(async (comp) => {
    if (comp.tipo === 'fijo') {
      const total = diasDelMes(periodo) || 31;
      const val = await dialog.prompt({
        title: `Día de pago · ${comp.etiqueta}`,
        text: `¿Qué día del mes se paga esta línea? Del 1 al ${total}. Se guarda el día, no la fecha: sirve para todos los meses.`,
        label: 'Día del mes', type: 'number', defaultValue: comp.dia ?? '',
      });
      if (val === null) return;
      const dia = Number(String(val).trim());
      if (!Number.isFinite(dia) || dia < 1 || dia > 31) {
        await dialog.alert({ icon: '⚠️', title: 'Día inválido', text: 'El día de pago va del 1 al 31.' });
        return;
      }
      await reprogramar(comp, `${periodo}-${String(Math.min(dia, total)).padStart(2, '0')}`);
      return;
    }
    const val = await dialog.prompt({
      title: `Fecha de pago · ${comp.etiqueta}`,
      text: comp.detalle ? `Documento ${comp.detalle} · ${money(comp.monto)}` : money(comp.monto),
      label: 'Vence el', type: 'date', defaultValue: comp.fecha || '',
    });
    if (val === null) return;
    const fecha = String(val).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      await dialog.alert({ icon: '⚠️', title: 'Fecha inválida', text: 'Elige una fecha del calendario (AAAA-MM-DD).' });
      return;
    }
    await reprogramar(comp, fecha);
  }, [periodo, dialog, reprogramar]);

  /** Agenda una cuenta que todavía no tiene vencimiento. */
  const agendarCuenta = useCallback(async (ap) => {
    const val = await dialog.prompt({
      title: `Agendar · ${ap.provider_name || 'Proveedor'}`,
      text: `${ap.document ? `Documento ${ap.document} · ` : ''}saldo ${money(saldoDe(ap))}.\n`
        + 'Esta cuenta no tiene vencimiento cargado, así que no aparece en ninguna casilla ni entra al aviso por correo.',
      label: 'Vence el', type: 'date', defaultValue: '',
    });
    if (val === null) return;
    const fecha = String(val).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      await dialog.alert({ icon: '⚠️', title: 'Fecha inválida', text: 'Elige una fecha del calendario (AAAA-MM-DD).' });
      return;
    }
    setGuardando(true);
    try {
      await apiFetch(`/payables/${ap.id}/fecha-pago`, { method: 'PUT', body: JSON.stringify({ fecha }) });
      toast?.(`Agendada para el ${fecha}.`, 'success');
      if (fecha.slice(0, 7) !== periodo) setPeriodo(fecha.slice(0, 7));
      else await cargar(periodo);
      onChanged?.();
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo agendar', text: e?.message || 'Error de red.' });
    } finally {
      setGuardando(false);
    }
  }, [dialog, toast, periodo, cargar, onChanged]);

  /** Devuelve una cuenta a «sin fecha»: hay deudas sin vencimiento pactado. */
  const quitarFecha = useCallback(async (comp) => {
    const ok = await dialog.confirm({
      title: '¿Quitar la fecha?',
      text: `«${comp.etiqueta}» volverá a la lista de «sin fecha» y dejará de avisarse por correo. `
        + 'La deuda no cambia: solo deja de tener vencimiento agendado.',
    });
    if (!ok) return;
    setGuardando(true);
    try {
      await apiFetch(`/payables/${comp.ref_id}/fecha-pago`, { method: 'PUT', body: JSON.stringify({ fecha: null }) });
      toast?.('La cuenta volvió a «sin fecha».', 'info');
      await cargar(periodo);
      onChanged?.();
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo quitar', text: e?.message || 'Error de red.' });
    } finally {
      setGuardando(false);
    }
  }, [dialog, toast, periodo, cargar, onChanged]);

  /* ── Render ───────────────────────────────────────────────────────────── */

  if (cargando && !data) {
    return <p className="muted" style={{ padding: '20px 0' }}>Cargando el calendario…</p>;
  }
  if (error) {
    return (
      <div className="panel" style={{ padding: 18, textAlign: 'center' }}>
        <p style={{ margin: '0 0 10px' }}>No se pudo cargar el calendario: {error}</p>
        <Button onClick={() => cargar(periodo)}>Reintentar</Button>
      </div>
    );
  }
  if (!data) return null;

  const grid = cuadriculaDelMes(periodo);
  const sinDia = data.sin_dia_pago || [];

  return (
    <>
      {dialogEl}

      {/* ── Cabecera: navegación del mes y el acceso a la alerta ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '4px 0 10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Button size="sm" onClick={() => setPeriodo(mueve(periodo, -1))} title="Mes anterior">‹</Button>
          <strong style={{ fontSize: 15, minWidth: 150, textAlign: 'center' }}>{tituloPeriodo(periodo)}</strong>
          <Button size="sm" onClick={() => setPeriodo(mueve(periodo, 1))} title="Mes siguiente">›</Button>
          {periodo !== periodoActual() && (
            <Button size="sm" onClick={() => setPeriodo(periodoActual())}>Hoy</Button>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {guardando && <span className="muted" style={{ fontSize: 12 }}>Guardando…</span>}
          <Button size="sm" variant="primary" onClick={() => setAlertasOpen(true)} title="Avisarme por correo antes de que venza">
            🔔 Alertas de vencimiento
          </Button>
        </div>
      </div>

      {/* ── Las cifras del mes ── */}
      <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12, marginBottom: 12 }}>
        <Kpi title={`Programado en ${tituloPeriodo(periodo).split(' ')[0].toLowerCase()}`}
          value={money(totales.programado || 0)}
          detail={`${totales.n_compromisos || 0} compromiso(s) con fecha`}
          tone={(totales.programado || 0) > 0 ? 'warning' : 'success'} />
        <Kpi title="Vencido en el mes" value={money(vencido.monto)}
          detail={`${vencido.n} compromiso(s)`} tone={vencido.n > 0 ? 'danger' : 'neutral'} />
        <Kpi title="Sin fecha · agendar" value={money(montoSinFecha)}
          detail={sinFecha.length ? `${sinFecha.length} cuenta(s) sin vencimiento` : 'Todas tienen fecha'}
          tone={sinFecha.length ? 'warning' : 'success'} />
        <Kpi title="Caja hoy" value={cajaHoy === null ? '—' : money(cajaHoy)}
          detail={cajaHoy === null ? 'No hay caja abierta: la proyección no arranca' : 'efectivo esperado de la caja abierta'}
          tone="neutral" />
      </section>

      {/* ── El aviso que justifica la pantalla ── */}
      {aviso && (
        <div style={{
          display: 'flex', gap: 10, alignItems: 'flex-start', padding: '12px 14px', marginBottom: 12,
          background: 'var(--danger-bg)', border: '1px solid var(--danger-border)', borderRadius: 'var(--radius-sm)',
        }}>
          <span aria-hidden="true" style={{ fontSize: 18 }}>⚠️</span>
          <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
            <b style={{ display: 'block', color: 'var(--danger)' }}>Del {aviso.dia} no alcanza</b>
            Con el ritmo de hoy llegas al {aviso.dia} con <b>{money(aviso.saldoAntes)}</b> y ese día
            pagas <b>{money(aviso.pagoDelDia)}</b>. Faltan <b>{money(aviso.faltante)}</b>.
          </div>
        </div>
      )}

      {/* ── El mes ── */}
      <div className="panel" style={{ padding: 0, overflow: 'hidden', marginBottom: 12 }}>
        <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 13 }}>Calendario de pagos</strong>
          <span className="muted" style={{ fontSize: 11.5 }}>
            Arrastra un pago a otro día para reprogramarlo, o tócalo para escribir la fecha. Hoy es {hoy}.
          </span>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', minWidth: 720, borderCollapse: 'collapse', tableLayout: 'fixed' }}>
            <thead>
              <tr>
                {DIAS_CORTOS.map((d) => (
                  <th key={d} style={{ padding: '7px 6px', fontSize: 10.5, fontWeight: 700, letterSpacing: '.06em', color: 'var(--muted)', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>{d}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grid.map((fila, i) => (
                <tr key={i}>
                  {fila.map((c) => {
                    const evs = grupos.porFecha[c.fecha] || [];
                    const corto = aviso && aviso.fecha === c.fecha;
                    const activo = sobre === c.fecha && arrastra;
                    return (
                      <td
                        key={c.fecha}
                        onDragOver={(e) => { if (arrastra) { e.preventDefault(); setSobre(c.fecha); } }}
                        onDragLeave={() => setSobre((s) => (s === c.fecha ? null : s))}
                        onDrop={(e) => {
                          e.preventDefault();
                          const comp = arrastra;
                          setArrastra(null); setSobre(null);
                          if (comp) reprogramar(comp, c.fecha);
                        }}
                        style={{
                          verticalAlign: 'top', height: 92, padding: 5, width: `${100 / 7}%`,
                          border: '1px solid var(--line)',
                          background: activo ? 'var(--primary-bg)'
                            : c.fecha === hoy ? 'var(--info-bg)'
                              : c.delMes ? 'transparent' : 'var(--bg-soft)',
                          outline: activo ? '2px dashed var(--primary)' : 'none',
                          outlineOffset: -2,
                          opacity: c.delMes ? 1 : 0.55,
                        }}
                      >
                        <div style={{ fontSize: 11, fontWeight: c.fecha === hoy ? 800 : 600, color: c.fecha === hoy ? 'var(--info)' : 'var(--muted)', marginBottom: 3 }}>
                          {c.dia}{c.dia === 1 && !c.delMes ? ` ${MESES[Number(c.fecha.slice(5, 7)) - 1].slice(0, 3)}` : ''}
                        </div>
                        {evs.map((e) => {
                          const prov = e.tipo === 'proveedor';
                          const tone = corto ? 'danger' : e.vencido ? 'danger' : prov ? 'primary' : 'warning';
                          return (
                            <button
                              key={e.id}
                              type="button"
                              draggable
                              onDragStart={() => setArrastra(e)}
                              onDragEnd={() => { setArrastra(null); setSobre(null); }}
                              onClick={() => editarFecha(e)}
                              title={`${e.etiqueta}${e.detalle ? ` · ${e.detalle}` : ''} · ${money(e.monto)}${e.vencido ? ' · VENCIDO' : ''}\nArrastra a otro día o haz clic para cambiar la fecha.`}
                              style={{
                                display: 'block', width: '100%', textAlign: 'left', marginBottom: 3,
                                padding: '3px 5px', borderRadius: 'var(--radius-xs)', cursor: 'grab',
                                background: `var(--${tone}-bg)`, border: `1px solid var(--${tone}-border)`,
                                color: `var(--${tone})`, fontSize: 10.5, lineHeight: 1.3, overflow: 'hidden',
                              }}
                            >
                              <span style={{ display: 'block', fontWeight: 600, whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>
                                {e.vencido ? '⚠ ' : ''}{e.etiqueta}
                              </span>
                              <b style={{ fontSize: 11 }}>{money(e.monto)}</b>
                            </button>
                          );
                        })}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', padding: '8px 14px', borderTop: '1px solid var(--line)', fontSize: 11, color: 'var(--muted)' }}>
          <span><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: 'var(--primary-bg)', border: '1px solid var(--primary-border)', marginRight: 5 }} />Factura de proveedor</span>
          <span><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: 'var(--warning-bg)', border: '1px solid var(--warning-border)', marginRight: 5 }} />Gasto fijo del presupuesto</span>
          <span><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: 'var(--danger-bg)', border: '1px solid var(--danger-border)', marginRight: 5 }} />Vencido</span>
        </div>
      </div>

      {/* ── Sin fecha: lo que el sistema NO puede programar ni avisar ── */}
      {(sinFecha.length > 0 || sinDia.length > 0) && (
        <div className="panel" style={{ marginBottom: 12 }}>
          <h3 style={{ margin: '0 0 4px' }}>Sin fecha · agendar</h3>
          <p className="muted" style={{ margin: '0 0 10px', fontSize: 12 }}>
            Nada de esto entra al calendario, a la proyección de caja ni al aviso por correo.
            Ponerle una fecha inventada sería peor que no mostrarlo.
          </p>
          <table className="std-table">
            <tbody>
              {sinFecha.map((r) => (
                <tr key={`ap-${r.id}`}>
                  <td><strong>{r.provider_name || 'Proveedor'}</strong>{r.document ? <small className="muted"> · {r.document}</small> : null}</td>
                  <td style={{ width: 60 }}><Badge type="neutral">Cuenta</Badge></td>
                  <td style={{ width: 110, textAlign: 'right' }}><strong>{money(saldoDe(r))}</strong></td>
                  <td style={{ width: 130, textAlign: 'right' }}>
                    <Button size="sm" onClick={() => agendarCuenta(r)}>🗓 Agendar</Button>
                  </td>
                </tr>
              ))}
              {sinDia.map((l) => (
                <tr key={`eb-${l.id}`}>
                  <td><strong>{l.linea}</strong><small className="muted"> · gasto fijo del presupuesto</small></td>
                  <td style={{ width: 60 }}><Badge type="warning">Fijo</Badge></td>
                  <td style={{ width: 110, textAlign: 'right' }}><strong>{money(l.monto)}</strong></td>
                  <td style={{ width: 130, textAlign: 'right' }}>
                    <Button size="sm" onClick={() => editarFecha({ tipo: 'fijo', ref_id: l.id, etiqueta: l.linea, monto: l.monto, dia: null })}>
                      🗓 Asignar día
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ── ¿Cuánto efectivo necesito y cuándo? ── */}
      <div className="panel">
        <h3 style={{ margin: '0 0 4px' }}>¿Cuánto efectivo necesito y cuándo?</h3>
        {semanas.length === 0 ? (
          <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
            {cajaHoy === null
              ? 'Todavía no se puede proyectar: falta el punto de partida, no hay ninguna caja abierta.'
              : 'Todavía no se puede proyectar: ninguna venta de los últimos 30 días tiene lote enlazado, así que no se sabe cuánto deja un día de operación. El costo de la ficha del producto no sirve acá — está por caja en buena parte del catálogo.'}
          </p>
        ) : (
          <>
            <table className="std-table" style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th>Semana</th><th style={{ textAlign: 'right' }}>Paga</th>
                  <th style={{ textAlign: 'right' }}>Excedente</th>
                  <th style={{ textAlign: 'right' }}>Caja al cierre</th><th style={{ width: 120 }}>Estado</th>
                </tr>
              </thead>
              <tbody>
                {semanas.map((s) => (
                  <tr key={s.n}>
                    <td><strong>Sem. {s.n}</strong> <small className="muted">{s.desde}–{s.hasta}</small></td>
                    <td style={{ textAlign: 'right' }}>{s.paga > 0 ? money(s.paga) : <span className="muted">—</span>}</td>
                    <td style={{ textAlign: 'right' }}>{s.entra >= 0 ? '+' : '−'}{money(Math.abs(s.entra))}</td>
                    <td style={{ textAlign: 'right', color: s.saldo < 0 ? 'var(--danger)' : 'inherit' }}>
                      <strong>{s.saldo < 0 ? `− ${money(Math.abs(s.saldo))}` : money(s.saldo)}</strong>
                    </td>
                    <td>
                      <Badge type={s.estado === 'alcanza' ? 'success' : s.estado === 'justo' ? 'warning' : 'danger'}>
                        {ETIQUETA_ESTADO[s.estado]}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted" style={{ margin: '10px 0 0', fontSize: 11.5, lineHeight: 1.6 }}>
              Caja al cierre de cada semana = lo que hay + el excedente de sus días − los pagos de esa semana.
              El excedente diario ({excedente === null ? '—' : money(excedente)}) sale del margen real de los
              últimos {data.ritmo?.dias} días menos los gastos del mes que <b>no</b> están en el calendario
              ({money(data.ritmo?.gastos_no_programados_mes || 0)} ÷ {data.dias_mes} días). Los fijos que sí
              tienen día ya se descuentan en su casilla: restarlos dos veces sería mentir en rojo.
            </p>
          </>
        )}
      </div>

      <AlertasModal
        open={alertasOpen}
        onClose={() => setAlertasOpen(false)}
        toast={toast}
        dialog={dialog}
      />
    </>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * La alerta — el corazón del pedido.
 *
 * Contrato (GET/PUT /payables/alertas, POST /payables/alertas/prueba). La
 * configuración vive en system_settings bajo payables.c{companyId}.*, mismo
 * patrón que el botón de pánico y el antifraude.
 * ══════════════════════════════════════════════════════════════════════════ */

function AlertasModal({ open, onClose, toast, dialog }) {
  const [cfg, setCfg] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [days, setDays] = useState(3);
  const [contacts, setContacts] = useState([]);
  const [guardando, setGuardando] = useState(false);
  const [probando, setProbando] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError('');
    try {
      const r = await apiFetch('/payables/alertas');
      setCfg(r);
      setEnabled(!!r.enabled);
      setDays(Number(r.days) || 3);
      setContacts(asArray(r.contacts));
    } catch (e) {
      setError(e?.message || 'Error de red.');
      setCfg(null);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => { if (open) cargar(); }, [open, cargar]);

  const setContact = (i, key, val) => setContacts((cs) => cs.map((c, idx) => (idx === i ? { ...c, [key]: val } : c)));
  const addContact = () => setContacts((cs) => [...cs, { name: '', email: '', phone: '' }]);
  const delContact = (i) => setContacts((cs) => cs.filter((_, idx) => idx !== i));

  const guardar = async () => {
    setGuardando(true);
    try {
      const r = await apiFetch('/payables/alertas', {
        method: 'PUT',
        body: JSON.stringify({ enabled, days: Number(days) || 3, contacts }),
      });
      toast?.(enabled ? 'Aviso de vencimientos activado.' : 'Aviso de vencimientos apagado.', 'success');
      if (r?.message) await dialog.alert({ icon: '🔔', title: 'Aviso configurado', text: r.message });
      await cargar();
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo guardar', text: e?.message || 'Error de red.' });
    } finally {
      setGuardando(false);
    }
  };

  const probar = async () => {
    setProbando(true);
    try {
      const r = await apiFetch('/payables/alertas/prueba', { method: 'POST' });
      await dialog.alert({ icon: '📧', title: 'Correo de prueba', text: r?.message || 'Enviado.' });
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo enviar', text: e?.message || 'Error de red.' });
    } finally {
      setProbando(false);
    }
  };

  const max = cfg?.max_contacts || 3;

  return (
    <Modal
      open={open}
      width="lg"
      title="🔔 Avisarme antes de que venza"
      onClose={onClose}
      footer={<>
        <Button onClick={onClose}>Cerrar</Button>
        <Button onClick={probar} disabled={probando || !contacts.length}>
          {probando ? 'Enviando…' : '📧 Enviar prueba'}
        </Button>
        <Button variant="primary" onClick={guardar} disabled={guardando || cargando || !!error}>
          {guardando ? 'Guardando…' : 'Guardar'}
        </Button>
      </>}
    >
      {cargando && <p className="muted">Cargando la configuración…</p>}

      {error && (
        <div style={{ padding: '12px 14px', background: 'var(--warning-bg)', border: '1px solid var(--warning-border)', borderRadius: 'var(--radius-sm)', fontSize: 12.5, lineHeight: 1.55 }}>
          <b>No se pudo abrir la configuración.</b><br />{error}<br />
          <span className="muted">Configurar a quién le escribe el servidor es una acción de administrador.</span>
        </div>
      )}

      {!cargando && !error && cfg && (
        <div style={{ display: 'grid', gap: 14 }}>
          <p className="muted" style={{ margin: 0, fontSize: 12.5, lineHeight: 1.6 }}>
            El servidor revisa una vez al día qué cuentas por pagar están por vencer y manda
            <b> un solo correo</b> con todas: «esta semana pagas S/ 4,703 en 6 compromisos».
            Nunca un correo por factura.
          </p>

          <label style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13.5, cursor: 'pointer' }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span><b>Avisarme por correo</b> antes de cada vencimiento</span>
            {cfg.active ? <Badge type="success">Activo</Badge>
              : cfg.enabled ? <Badge type="warning">Sin destinatarios</Badge>
                : <Badge type="neutral">Apagado</Badge>}
          </label>

          <Field label="Con cuántos días de anticipación"
            hint={`Del ${cfg.defaults?.min_days ?? 1} al ${cfg.defaults?.max_days ?? 30}. De fábrica ${cfg.defaults?.days ?? 3}: es el plazo mínimo para que una transferencia interbancaria llegue a tiempo si el vencimiento cae un lunes.`}>
            <input type="number" min={cfg.defaults?.min_days ?? 1} max={cfg.defaults?.max_days ?? 30}
              value={days} onChange={(e) => setDays(e.target.value)} style={{ width: 110 }} />
          </Field>

          {/* Destinatarios */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
              <strong style={{ fontSize: 12.5 }}>¿A quién le aviso?</strong>
              <span className="muted" style={{ fontSize: 11.5 }}>máximo {max}</span>
            </div>
            <table className="std-table">
              <thead><tr><th>Nombre</th><th>Correo *</th><th style={{ width: 130 }}>Celular</th><th style={{ width: 36 }} /></tr></thead>
              <tbody>
                {contacts.map((c, i) => (
                  <tr key={i}>
                    <td><input value={c.name || ''} onChange={(e) => setContact(i, 'name', e.target.value)} placeholder="Dueño" style={{ width: '100%' }} /></td>
                    <td><input value={c.email || ''} onChange={(e) => setContact(i, 'email', e.target.value)} placeholder="dueño@botica.pe" style={{ width: '100%' }} /></td>
                    <td><input value={c.phone || ''} onChange={(e) => setContact(i, 'phone', e.target.value)} placeholder="999 888 777" style={{ width: '100%' }} /></td>
                    <td><button className="remove-btn" onClick={() => delContact(i)} title="Quitar">✕</button></td>
                  </tr>
                ))}
                {!contacts.length && <tr><td colSpan={4} className="empty">Sin destinatarios: el aviso no le llegaría a nadie.</td></tr>}
              </tbody>
            </table>
            {contacts.length < max && (
              <Button size="sm" onClick={addContact} style={{ marginTop: 6 }}>＋ Agregar destinatario</Button>
            )}
            <p className="muted" style={{ margin: '8px 0 0', fontSize: 11.5, lineHeight: 1.55 }}>
              El <b>correo</b> lo envía el servidor solo. El celular es opcional: por WhatsApp no hay proveedor
              contratado, así que el sistema arma el enlace <i>wa.me</i> y tú lo mandas en un tap. No se simula
              un envío que no ocurre.
            </p>
          </div>

          {/* Qué se avisaría hoy — sin promesas de más */}
          <div style={{ padding: '11px 13px', background: 'var(--bg-soft)', borderRadius: 'var(--radius-sm)', fontSize: 12.5, lineHeight: 1.6 }}>
            <b>Con estos {cfg.days} día(s), hoy entrarían al aviso:</b>{' '}
            {cfg.ventana?.length
              ? <>{cfg.ventana.length} compromiso(s) por <b>{money(cfg.ventana_total || 0)}</b>.</>
              : <>ninguno. No tienes pagos en esa ventana.</>}
            {cfg.sin_fecha?.n > 0 && (
              <><br /><span style={{ color: 'var(--warning)' }}>
                {cfg.sin_fecha.n} cuenta(s) por {money(cfg.sin_fecha.monto)} no tienen fecha y por eso no se
                pueden avisar. Agéndalas en el calendario.
              </span></>
            )}
          </div>

          {/* Cómo se controla el ruido */}
          <div style={{ padding: '11px 13px', border: '1px solid var(--line)', borderRadius: 'var(--radius-sm)', fontSize: 11.5, lineHeight: 1.6, color: 'var(--muted)' }}>
            <b style={{ color: 'var(--text)' }}>Para que no se vuelva ruido:</b> un solo correo agrupa todo;
            cada compromiso se avisa <b>una vez</b> (si le cambias la fecha, vuelve a avisarse con la nueva);
            no salen dos correos con menos de {cfg.noise?.min_hours ?? 12} h de diferencia; y hay un tope
            de {cfg.noise?.daily_cap ?? 2} correos al día — lo que quede fuera igual se registra y se ve acá.
            {cfg.seeded_on
              ? <><br />Al encender el aviso el {cfg.seeded_on} se marcó como histórico todo lo que ya estaba
                vencido o dentro de la ventana: no se manda un correo con el atraso del semestre.</>
              : <><br />Todavía no se ha sembrado el marcador: al encenderlo, lo ya vencido se marca como
                histórico y los avisos empiezan con el próximo vencimiento.</>}
          </div>

          {/* Bitácora */}
          {cfg.recientes?.length > 0 && (
            <div>
              <strong style={{ fontSize: 12.5 }}>Últimos avisos registrados</strong>
              <table className="std-table" style={{ marginTop: 6 }}>
                <tbody>
                  {cfg.recientes.slice(0, 10).map((a) => (
                    <tr key={a.id}>
                      <td><strong>{a.etiqueta}</strong>{a.detalle ? <small className="muted"> · {a.detalle}</small> : null}</td>
                      <td style={{ width: 100 }}>{a.due_date || '—'}</td>
                      <td style={{ width: 90, textAlign: 'right' }}>{money(a.monto)}</td>
                      <td style={{ width: 130 }}>
                        {a.notified ? <Badge type="success">Enviado</Badge>
                          : a.notified_at ? <Badge type="neutral" >No enviado</Badge>
                            : <Badge type="warning">En cola</Badge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted" style={{ margin: '6px 0 0', fontSize: 11 }}>
                «No enviado» no es un fallo silencioso: la razón queda guardada (histórico al encender,
                tope diario o error del correo) y el compromiso sigue en el calendario.
              </p>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export default PayablesCalendar;
