import React, { useEffect, useState } from 'react';
import { Badge, Button, money, useToast } from '../core/shared.jsx';
import { ActionPlan, CARD, ImpactHero, Metric, MetricRow, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import { ColumnChart } from '../components/microapps/charts.jsx';
import { fetchOverview } from '../services/staffPlannerService.js';

// ══════════════════════════════════════════════════════════════════════════
// Planificador de Personal (staff-planner)
//
// El mapa de calor día×hora es el corazón: muestra cuándo llega la gente de
// verdad. Las propuestas de turno se presentan como sugerencia, nunca como
// decisión — detrás de cada franja hay personas trabajando.
//
// Esta app NO tiene un número honesto en soles: mide cobertura horaria, no
// plata. El hero usa por eso la unidad real (la hora pico y qué porcentaje de
// la venta se juega ahí). Inventarle un "S/ que pierdes por mala cobertura"
// habría quedado más vistoso y habría sido mentira.
// ══════════════════════════════════════════════════════════════════════════

/**
 * Perfil por hora: cuántos tickets entran a cada hora del día, sumando los 7
 * días. Sale de las columnas del mismo heatmap que ya envía el backend, o sea
 * de las ventas YA FILTRADAS (sin las importadas con hora falsa). No se
 * recalcula nada ni se toca otra fuente: si el backend excluyó una venta del
 * mapa, tampoco entra acá.
 */
function perfilPorHora(hm) {
  const horas = hm?.horas || [];
  const filas = hm?.filas || [];
  if (!horas.length || !filas.length) return { items: [], promedio: 0 };

  const tickets = horas.map((_, i) => filas.reduce((acc, f) => acc + Number(f.celdas?.[i]?.tickets || 0), 0));
  const total = tickets.reduce((a, b) => a + b, 0);
  // El promedio por hora operativa: es la MISMA referencia que usa la columna
  // "carga" de la tabla de turnos (1,0× = hora promedio). Sin esa línea el
  // gráfico solo diría "unas horas son más altas que otras".
  const promedio = horas.length ? total / horas.length : 0;

  const items = horas.map((h, i) => {
    const t = tickets[i];
    const ratio = promedio > 0 ? t / promedio : 0;
    return {
      label: h.slice(0, 2),
      value: t,
      tone: ratio >= 1.5 ? 'var(--danger)' : (ratio >= 1 ? 'var(--warning)' : 'var(--info)'),
    };
  });

  return { items, promedio: Math.round(promedio) };
}

/** Acciones derivadas de lo que el backend ya calculó. Ninguna cifra inventada. */
function accionesDe(k, d, datos, navigate) {
  // Sin datos de hora fiables no se propone nada: un turno mal movido lo paga
  // una persona, no una tabla. Y sin propuesta tampoco hay botón: mandar a
  // alguien a tocar turnos con este dato sería peor que no ofrecerle nada.
  if (!datos.confiable) {
    return [{
      icon: '⏳',
      title: 'Todavía no hay con qué proponer turnos',
      impact: null,
      detail: datos.motivo || 'Faltan ventas con hora real de caja.',
    }];
  }

  const acciones = [];
  const pico = (d.horas_pico || [])[0];
  const muerta = (d.horas_muertas || [])[0];

  if (pico) {
    acciones.push({
      icon: '🔥',
      title: `Refuerza el mostrador a las ${pico.hora}`,
      impact: k.pct_venta_horas_pico, unit: null,
      impact_label: 'Tus 5 horas pico concentran el',
      detail: `${k.dia_pico} es tu día más movido. A las ${pico.hora} entran ${num(pico.tickets)} tickets en el periodo.`,
      // Reforzar el mostrador se ejecuta sobre el equipo: ahí se ve quién hay
      // y con qué acceso entra cada quien.
      cta: 'Ver el equipo',
      view: 'users_roles',
      onClick: navigate ? () => navigate('users_roles') : null,
    });
  }

  if (muerta) {
    acciones.push({
      icon: '🌙',
      title: `Las ${muerta.hora} son tu franja más floja`,
      impact: muerta.tickets, unit: 'tickets',
      impact_label: 'Solo',
      detail: 'Buen momento para inventario, recepción de pedidos o limpieza, que igual hay que hacerlos.',
      // La acción concreta que propone la tarjeta es hacer inventario en esa
      // franja, y eso se hace en la pantalla de inventario.
      cta: 'Ir a inventario',
      view: 'inventory',
      onClick: navigate ? () => navigate('inventory') : null,
    });
  }

  if (datos.excluidas > 0) {
    acciones.push({
      icon: '🧾',
      title: 'Registra las ventas en el punto de venta, no por importación',
      impact: datos.excluidas, unit: 'ventas',
      impact_label: 'Quedaron fuera',
      detail: `Traen la hora por defecto de la importación (${datos.hora_excluida}), no la hora real del cliente. Mientras más ventas pasen por caja, mejor sale este análisis.`,
      // Se arregla registrando en caja, así que el botón lleva al punto de venta.
      cta: 'Ir al punto de venta',
      view: 'pos',
      onClick: navigate ? () => navigate('pos') : null,
    });
  }

  return acciones;
}

/** Verde tenue → verde intenso según la intensidad (0..1) de la celda. */
function colorCelda(i) {
  if (!i) return 'var(--panel-2)';
  const alpha = 0.12 + i * 0.75;
  return `rgba(22, 163, 74, ${alpha.toFixed(2)})`;
}

const NIVEL_TONE = { alta: 'danger', media: 'warning', baja: 'neutral' };

export function StaffPlannerView({ toast: toastProp, navigate }) {
  const fallbackToast = useToast?.();
  const toast = toastProp || fallbackToast?.toast || (() => {});

  const [d, setD] = useState(null);
  const [gate, setGate] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [meses, setMeses] = useState(6);
  const [personas, setPersonas] = useState(2);

  const cargar = async (refresh = 0) => {
    setCargando(true);
    try {
      const r = await fetchOverview({ months: meses, personas, refresh });
      setD(r);
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      toast('No se pudo cargar: ' + e.message, 'warning');
    } finally { setCargando(false); }
  };

  useEffect(() => { cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [meses, personas]);

  if (gate) return <NotInstalled icon="🗓️" title="Planificador de Personal" navigate={navigate} />;
  if (cargando && !d) return <p className="muted" style={{ padding: 16 }}>Analizando tus horarios de venta…</p>;
  if (!d) return null;

  const k = d.kpis || {};
  const hm = d.heatmap || { horas: [], filas: [] };
  const carga = d.carga_personal || {};
  const datos = d.datos || {};
  const perfil = perfilPorHora(hm);

  return (
    <div className="grid-12">
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0 }}>🗓️ Planificador de Personal</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
              Cuándo llega tu gente de verdad, según {num(k.tickets_periodo)} tickets de los últimos {meses} meses.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: 12 }}>Meses{' '}
              <select value={meses} onChange={(e) => setMeses(Number(e.target.value))}
                style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--line-strong,#cbd5e1)' }}>
                {[3, 6, 12, 24].map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <label style={{ fontSize: 12 }}>Personas{' '}
              <select value={personas} onChange={(e) => setPersonas(Number(e.target.value))}
                style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--line-strong,#cbd5e1)' }}>
                {[1, 2, 3, 4, 5, 6].map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
            <Button size="sm" onClick={() => cargar(1)}>↻ Actualizar</Button>
          </div>
        </div>

        {/* Procedencia del dato. Va ANTES del hero a propósito: si el análisis
            no es fiable, el jefe tiene que saberlo antes de leer una hora pico. */}
        {(datos.aviso || datos.motivo) && (
          <div style={{ ...CARD, marginTop: 12,
            background: datos.confiable
              ? 'color-mix(in srgb, var(--info,#0ea5e9) 8%, var(--panel-2))'
              : 'color-mix(in srgb, var(--warning,#f59e0b) 12%, var(--panel-2))' }}>
            <strong style={{ fontSize: 12.5 }}>
              {datos.confiable ? 'ℹ️ De dónde sale este análisis' : '⚠️ Estos datos no alcanzan para mover turnos'}
            </strong>
            {datos.aviso && <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.55 }}>{datos.aviso}</p>}
            {datos.motivo && <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.55 }}>{datos.motivo}</p>}
          </div>
        )}

        <div style={{ marginTop: 14 }}>
          <ImpactHero
            icon="🗓️"
            amount={datos.confiable ? `${k.hora_pico} · ${k.dia_pico}` : 'Sin dato fiable'}
            unit={null}
            label="Cuándo se te llena el local"
            sub={datos.confiable
              ? `Tus 5 horas pico concentran el ${k.pct_venta_horas_pico}% de la venta`
              : 'No hay suficientes ventas con hora real de caja'}
            verdict={d.resumen}
            ai={d.ai && datos.confiable}
            tone={datos.confiable ? 'var(--success)' : 'var(--warning)'}
            explain={{
              title: 'Cuándo se te llena el local',
              formula: 'Se agrupan las ventas no anuladas por día de la semana y hora de reloj, y se ordenan las franjas por número de tickets. '
                + 'ANTES de eso se descartan las ventas cuya hora exacta se repite en más del 10% del total: esa es la hora por defecto de una importación masiva, '
                + 'no la hora en que entró el cliente, y dejarla dentro inventaría un pico que no existe. '
                + 'Si tras el descarte quedan menos de 200 ventas, no se propone ningún turno.',
              data: { ...k, ...datos },
            }}
          />
          <ActionPlan actions={accionesDe(k, d, datos, navigate)} title="🎯 Qué haría con esto" />
          <MetricRow>
            <Metric label="Horas de operación" value={num(k.horas_operacion)} hint="Franjas con actividad" />
            <Metric label="Tickets analizados" value={num(k.tickets_periodo)}
                    hint={datos.excluidas > 0 ? `Solo con hora real (${num(datos.excluidas)} importadas fuera)` : undefined} />
            <Metric label="Venta del periodo" value={money(k.venta_periodo)} />
          </MetricRow>
        </div>
      </section>

      {/* Perfil por hora + mapa de calor: los dos gráficos del "cuándo", juntos.
          El perfil responde "¿a qué hora refuerzo?" de un vistazo; el mapa
          responde "¿qué día?". Se leen mejor uno debajo del otro. */}
      <section className="panel span-12">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>🔥 Cuándo vendes de verdad</h3>

        {/* El aviso de procedencia se repite ACÁ, pegado a los gráficos: arriba
            ya está, pero quien baja directo al mapa no lo vería, y estos
            gráficos son los que llevan a mover el horario de una persona. */}
        {(datos.aviso || datos.motivo) && (
          <div style={{ ...CARD, margin: '8px 0 12px', padding: 10,
            background: datos.confiable
              ? 'color-mix(in srgb, var(--info,#0ea5e9) 8%, var(--panel-2))'
              : 'color-mix(in srgb, var(--warning,#f59e0b) 12%, var(--panel-2))' }}>
            <p style={{ fontSize: 11.5, margin: 0, lineHeight: 1.5 }}>
              <strong>{datos.confiable ? 'ℹ️ ' : '⚠️ '}</strong>
              {datos.aviso}{datos.aviso && datos.motivo ? ' ' : ''}{datos.motivo}
            </p>
          </div>
        )}

        {/* Columnas por hora del día. Solo si el dato es fiable: con pocas
            ventas de hora real, un "pico" de las 11 es ruido con forma de
            gráfico, y alguien podría rearmar turnos sobre eso. */}
        <h4 style={{ margin: '0 0 2px', fontSize: 13 }}>Tickets por hora del día</h4>
        {!datos.confiable ? (
          <p className="muted" style={{ fontSize: 12.5, margin: '4px 0 14px', fontStyle: 'italic' }}>
            No se dibuja el perfil por hora: {datos.motivo
              || 'no hay suficientes ventas con hora real de caja como para que un pico signifique algo.'}
          </p>
        ) : perfil.items.length === 0 ? (
          <p className="muted" style={{ fontSize: 12.5, margin: '4px 0 14px' }}>Sin horas con actividad en el periodo.</p>
        ) : (
          <div style={{ marginBottom: 16 }}>
            <p className="muted" style={{ fontSize: 12, margin: '0 0 6px' }}>
              Suma de los 7 días. La línea marca tu hora promedio: lo que sobresale de ahí es donde conviene reforzar.
            </p>
            <ColumnChart
              items={perfil.items}
              baseline={perfil.promedio}
              baselineLabel={`hora promedio (${num(perfil.promedio)} tickets)`}
              height={160}
            />
            <p className="muted" style={{ fontSize: 10.5, marginTop: 6 }}>
              Rojo = más de 1,5× tu hora promedio · ámbar = por encima del promedio · azul = por debajo.
              Es la misma referencia que la columna «Carga» de la propuesta de turnos.
            </p>
          </div>
        )}

        <h4 style={{ margin: '0 0 2px', fontSize: 13 }}>Día × hora</h4>
        <p className="muted" style={{ fontSize: 12, margin: '0 0 6px' }}>
          Cada celda es un día y una hora. Mientras más verde, más tickets. Pasa el mouse para ver el detalle.
        </p>
        {hm.filas.length === 0 ? (
          <p className="muted" style={{ fontSize: 12.5 }}>Sin datos para el periodo.</p>
        ) : (
          <div style={{ overflowX: 'auto', marginTop: 8 }}>
            <table style={{ borderCollapse: 'collapse', fontSize: 11 }}>
              <thead>
                <tr>
                  <th style={{ padding: '3px 6px', textAlign: 'left', color: 'var(--muted)', position: 'sticky', left: 0, background: 'var(--panel)' }}></th>
                  {hm.horas.map((h) => (
                    <th key={h} style={{ padding: '3px 4px', color: 'var(--muted)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h.slice(0, 2)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {hm.filas.map((f) => (
                  <tr key={f.dia}>
                    <td style={{ padding: '3px 8px 3px 0', whiteSpace: 'nowrap', fontWeight: 600, position: 'sticky', left: 0, background: 'var(--panel)' }}>{f.dia}</td>
                    {f.celdas.map((c, i) => (
                      <td key={i}
                        title={`${f.dia} ${hm.horas[i]} · ${c.tickets} tickets · ${money(c.total)}`}
                        style={{
                          width: 26, height: 24, background: colorCelda(c.intensidad),
                          border: '1px solid var(--line)', textAlign: 'center',
                          color: c.intensidad > 0.55 ? '#fff' : 'var(--muted)', fontSize: 9.5,
                        }}>
                        {c.tickets || ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Propuesta de turnos */}
      <section className="panel span-7">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>👥 Propuesta de cobertura</h3>
        <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
          Con {personas} persona(s) disponibles. Es una sugerencia para cubrir mejor la demanda, no un horario definitivo.
        </p>
        {(d.sugerencia_turnos || []).length === 0 ? (
          <p className="muted" style={{ fontSize: 12.5 }}>
            {datos.motivo || 'Sin datos suficientes para proponer turnos.'}
          </p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                  <th style={{ padding: '5px 6px' }}>Hora</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Tickets</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Carga</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Personas</th>
                </tr>
              </thead>
              <tbody>
                {d.sugerencia_turnos.map((t) => (
                  <tr key={t.hora} style={{ borderTop: '1px solid var(--line)' }}>
                    <td style={{ padding: '5px 6px', fontWeight: 600 }}>{t.hora}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right' }}>{num(t.tickets)}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right' }}>
                      <Badge type={NIVEL_TONE[t.nivel] || 'neutral'}>{t.carga}×</Badge>
                    </td>
                    <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 800 }}>{t.personas}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted" style={{ fontSize: 10.5, marginTop: 6 }}>
          "Carga" compara esa hora contra tu hora promedio: 1,0× es demanda normal.
        </p>
      </section>

      {/* Horas pico y muertas */}
      <section className="panel span-5">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>⏰ Tus extremos</h3>
        <div style={{ display: 'grid', gap: 10 }}>
          <div>
            <strong style={{ fontSize: 12.5, color: '#16a34a' }}>Horas más movidas</strong>
            {(d.horas_pico || []).map((h) => (
              <div key={h.hora} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, padding: '3px 0', borderBottom: '1px solid var(--line)' }}>
                <span>{h.hora}</span>
                <span className="muted">{num(h.tickets)} tickets · {money(h.total)}</span>
              </div>
            ))}
          </div>
          <div>
            <strong style={{ fontSize: 12.5, color: 'var(--muted)' }}>Horas más flojas</strong>
            {(d.horas_muertas || []).map((h) => (
              <div key={h.hora} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, padding: '3px 0', borderBottom: '1px solid var(--line)' }}>
                <span>{h.hora}</span>
                <span className="muted">{num(h.tickets)} tickets</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Carga por persona (se oculta sola si no aporta) */}
      <section className="panel span-12">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>⚖️ Carga de trabajo por persona</h3>
        {carga.disponible ? (
          <>
            <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
              Para <strong>equilibrar la carga</strong>, no para comparar desempeño: refleja quién registró la venta, que no siempre es quien la atendió.
            </p>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                    <th style={{ padding: '5px 6px' }}>Persona</th>
                    <th style={{ padding: '5px 6px', textAlign: 'right' }}>Tickets</th>
                    <th style={{ padding: '5px 6px', textAlign: 'right' }}>Venta registrada</th>
                  </tr>
                </thead>
                <tbody>
                  {(carga.items || []).map((p, i) => (
                    <tr key={i} style={{ borderTop: '1px solid var(--line)' }}>
                      <td style={{ padding: '5px 6px' }}>{p.persona}</td>
                      <td style={{ padding: '5px 6px', textAlign: 'right' }}>{num(p.tickets)}</td>
                      <td style={{ padding: '5px 6px', textAlign: 'right' }}>{money(p.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="muted" style={{ fontSize: 12.5 }}>{carga.motivo}</p>
        )}
      </section>
    </div>
  );
}

export default StaffPlannerView;
