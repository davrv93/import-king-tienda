// Panel principal de INNOMAX: mantenimiento de sistemas de seguridad.
//
// La incidencia de este negocio no nace en un mostrador: la abre el cliente por
// WhatsApp y el bot la registra sola. Por eso el panel no se limita a contar
// tickets: pone al mismo nivel el estado del canal que los produce, porque si
// el bot se cae la cifra de "incidencias abiertas" se congela y el panel
// aparenta un día tranquilo cuando en realidad nadie está recibiendo avisos.
//
// Fuente de datos: SOLO los endpoints del backend (/innomax/*). Lo que la API
// no devuelve se dice en pantalla; no se rellena con cifras de adorno.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, intFmt, useToast } from '../core/shared.jsx';
import { Kpi, Modal, useDialog } from '../components/ui.jsx';

// ── Identidad INNOMAX ──────────────────────────────────────────────────────
const AZUL = '#0d2340';
const VERDE = '#00a651';

// Un color por estado, pero NUNCA solo el color: cada uso lleva su etiqueta al
// lado. Un jefe de operaciones daltónico tiene que poder leer el panel.
const ESTADOS = {
  pendiente:  { label: 'Pendiente',  color: '#e0a109' },
  evaluacion: { label: 'Evaluación', color: '#2b7fd4' },
  proceso:    { label: 'En proceso', color: '#6d34b8' },
  resuelta:   { label: 'Resuelta',   color: '#00a651' },
};
// El backend agrega como clave extra cualquier estado viejo fuera de su lista
// blanca; se pinta en gris en vez de desaparecer del anillo.
const ESTADO_DESCONOCIDO = { label: 'Otro estado', color: '#64748b' };
const estadoInfo = (e) => ESTADOS[e] || { ...ESTADO_DESCONOCIDO, label: e || 'Sin estado' };

const PRIORIDAD_TONO = { alta: 'danger', media: 'warning', baja: 'neutral' };

// Fecha de hoy calculada al vuelo: la constante `today` de lib/format se fija
// al cargar el módulo y una pestaña abierta toda la noche seguiría pidiendo
// los tickets de ayer.
const hoyISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const fechaCorta = (v) => {
  if (!v) return '—';
  const d = new Date(String(v).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short' });
};
const fechaHora = (v) => {
  if (!v) return '—';
  const d = new Date(String(v).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString('es-PE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};
const soloFecha = (v) => {
  if (!v) return '—';
  const d = new Date(String(v).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' });
};
// "hace 3 h" en vez de una marca de tiempo: la pregunta del operador no es
// cuándo llegó el último mensaje, sino cuánto lleva el canal callado.
const hace = (v) => {
  if (!v) return null;
  const d = new Date(String(v).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return null;
  const min = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (min < 1) return 'hace instantes';
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  const dias = Math.round(h / 24);
  return dias === 1 ? 'hace 1 día' : `hace ${dias} días`;
};
const minutosDesde = (v) => {
  if (!v) return null;
  const d = new Date(String(v).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return null;
  return (Date.now() - d.getTime()) / 60000;
};

const esWhatsApp = (canal) => /whats|^wa$/i.test(String(canal || ''));
// El número llega como MSISDN (51999888777); se muestra agrupado para poder
// compararlo de un vistazo con el que el cliente dicta por teléfono.
const telefono = (n) => {
  const s = String(n || '').replace(/\D/g, '');
  if (!s) return '—';
  if (s.length === 11 && s.startsWith('51')) return `+51 ${s.slice(2, 5)} ${s.slice(5, 8)} ${s.slice(8)}`;
  if (s.length === 9) return `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6)}`;
  return `+${s}`;
};

// Cuántos tickets se hidratan con su ficha para conocer canal y número de
// origen. El listado NO devuelve esos campos (solo el detalle), así que el
// panel pide fichas de a poco: sin tope, entrar al panel dispararía cientos de
// llamadas y el bloque del bot tardaría más que todo lo demás junto.
const HIDRATAR_MAX = 24;
const HIDRATAR_CONCURRENCIA = 4;

async function hidratarFichas(numeros) {
  const out = new Map();
  const cola = [...numeros];
  const obrero = async () => {
    for (;;) {
      const numero = cola.shift();
      if (!numero) return;
      try {
        const r = await apiFetch(`/innomax/tickets/${encodeURIComponent(numero)}`);
        if (r?.ticket) out.set(numero, r);
      } catch (e) {
        // Una ficha caída no puede tumbar el panel: ese ticket se queda sin
        // canal conocido y se muestra como tal.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(HIDRATAR_CONCURRENCIA, cola.length) }, obrero));
  return out;
}

// ── Anillo de incidencias por estado (SVG a mano, sin librerías) ───────────
function AnilloEstados({ porEstado }) {
  const datos = useMemo(() => {
    const e = porEstado || {};
    const orden = [...Object.keys(ESTADOS), ...Object.keys(e).filter((k) => !ESTADOS[k])];
    return orden
      .map((k) => ({ key: k, n: Number(e[k] || 0), ...estadoInfo(k) }))
      .filter((d) => d.n > 0 || ESTADOS[d.key]);
  }, [porEstado]);

  const total = datos.reduce((a, d) => a + d.n, 0);
  const R = 62, GROSOR = 20, C = 2 * Math.PI * R;

  if (!total) {
    return (
      <div className="inx-vacio">
        <div style={{ fontSize: 26, color: "var(--muted-2,#94a3b8)" }}>◌</div>
        <p style={{ marginTop: 6, fontWeight: 700 }}>Todavía no hay incidencias registradas.</p>
        <p className="muted" style={{ fontSize: 12.5, maxWidth: 420, margin: '4px auto 0' }}>
          En cuanto un cliente escriba al bot de WhatsApp, su ticket aparecerá aquí repartido por estado.
        </p>
      </div>
    );
  }

  let acumulado = 0;
  return (
    <div className="inx-anillo">
      <svg viewBox="0 0 160 160" width="160" height="160" role="img"
        aria-label={`Incidencias por estado: ${datos.map((d) => `${d.label} ${d.n}`).join(', ')}`}>
        <circle cx="80" cy="80" r={R} fill="none" stroke="var(--line)" strokeWidth={GROSOR} />
        {datos.filter((d) => d.n > 0).map((d) => {
          const frac = d.n / total;
          // Un hueco de 2px entre tramos: sin él, dos estados contiguos de tono
          // parecido se leen como un solo bloque.
          const largo = Math.max(0, C * frac - 2);
          const dash = `${largo} ${C - largo}`;
          const offset = -C * acumulado + 1;
          acumulado += frac;
          return (
            <circle key={d.key} cx="80" cy="80" r={R} fill="none" stroke={d.color}
              strokeWidth={GROSOR} strokeDasharray={dash} strokeDashoffset={offset}
              transform="rotate(-90 80 80)" strokeLinecap="butt">
              <title>{`${d.label}: ${d.n}`}</title>
            </circle>
          );
        })}
        <text x="80" y="75" textAnchor="middle" fontSize="26" fontWeight="800" fill="var(--ink, #16202b)">{intFmt(total)}</text>
        <text x="80" y="93" textAnchor="middle" fontSize="10.5" fill="var(--muted, #64748b)">incidencias</text>
      </svg>

      <ul className="inx-leyenda">
        {datos.map((d) => (
          <li key={d.key}>
            <i style={{ background: d.color }} aria-hidden="true" />
            <span className="l">{d.label}</span>
            <strong>{intFmt(d.n)}</strong>
            <span className="p">{total ? `${Math.round((d.n / total) * 100)}%` : '0%'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Bloque del bot de WhatsApp ─────────────────────────────────────────────
// No existe endpoint de sesión ni de conversaciones del bot: lo que se muestra
// se DEDUCE de las fichas de ticket (canal + numero_origen) y así se dice en
// pantalla. Inventar un "conectado" verde que nadie mide sería peor que no
// tener el bloque: el operador confiaría en un semáforo falso.
function BloqueBot({ bot, cargando, onVerTicket }) {
  if (cargando) return <p className="muted" style={{ padding: 16 }}>Revisando las incidencias del canal…</p>;

  if (!bot || !bot.fichas) {
    return (
      <div className="inx-vacio">
        <div style={{ fontSize: 26, color: "var(--muted-2,#94a3b8)" }}>◌</div>
        <p style={{ marginTop: 6, fontWeight: 700 }}>No se pudo leer el canal de WhatsApp.</p>
        <p className="muted" style={{ fontSize: 12.5, maxWidth: 420, margin: '4px auto 0' }}>
          Las fichas de incidencia no respondieron, así que no hay forma de saber cuáles llegaron por el bot.
          Vuelve a intentarlo con «Actualizar».
        </p>
      </div>
    );
  }

  const min = bot.ultimoMinutos;
  const tono = min == null ? 'neutral' : min <= 60 * 24 ? 'success' : min <= 60 * 72 ? 'warning' : 'danger';
  const rotulo = min == null
    ? 'Sin actividad registrada'
    : min <= 60 * 24 ? 'Canal activo' : min <= 60 * 72 ? 'Sin mensajes recientes' : 'Canal en silencio';

  return (
    <>
      <div className="inx-bot-estado">
        <span className={`inx-punto ${tono}`} aria-hidden="true" />
        <div>
          <strong>{rotulo}</strong>
          <p className="muted">
            {bot.ultimo
              ? <>Última incidencia por WhatsApp {hace(bot.ultimo.created_at)} · <b>{bot.ultimo.numero}</b></>
              : 'Ninguna de las fichas revisadas entró por WhatsApp.'}
          </p>
        </div>
        <Badge type={tono === 'danger' ? 'danger' : tono === 'warning' ? 'warning' : tono === 'success' ? 'success' : 'neutral'}>
          {min == null ? 'sin dato' : hace(bot.ultimo?.created_at)}
        </Badge>
      </div>

      <div className="inx-bot-cifras">
        <div>
          <strong>{intFmt(bot.hoyBot)}</strong>
          <span>tickets del bot hoy</span>
        </div>
        <div>
          <strong>{intFmt(bot.hoyTotal)}</strong>
          <span>incidencias hoy (todo canal)</span>
        </div>
        <div>
          <strong>{intFmt(bot.conversaciones.length)}</strong>
          <span>conversaciones en curso</span>
        </div>
      </div>

      <p className="inx-nota">
        ℹ️ El canal se deduce de la ficha de cada incidencia: se revisaron las {intFmt(bot.revisadas)} más
        recientes{bot.truncado ? ` de ${intFmt(bot.candidatos)} candidatas` : ''}.
        La API no expone el estado de la sesión de WhatsApp ni el hilo de mensajes, así que
        «conversación en curso» = número de origen con al menos una incidencia sin resolver.
      </p>

      {bot.conversaciones.length === 0 ? (
        <div className="inx-vacio" style={{ marginTop: 10 }}>
          <div style={{ fontSize: 26 }}>💬</div>
          <p style={{ marginTop: 6, fontWeight: 700 }}>Ninguna conversación abierta.</p>
          <p className="muted" style={{ fontSize: 12.5, margin: '4px auto 0', maxWidth: 380 }}>
            Todas las incidencias que entraron por WhatsApp están resueltas.
          </p>
        </div>
      ) : (
        <ul className="inx-convs">
          {bot.conversaciones.map((c) => (
            <li key={c.numero_origen}>
              <span className="tel">{telefono(c.numero_origen)}</span>
              <span className="cli">{c.cliente || 'Cliente sin identificar'}</span>
              <span className="ts">{hace(c.ultimo_at) || '—'}</span>
              <Badge type="info">{c.tickets === 1 ? '1 abierta' : `${c.tickets} abiertas`}</Badge>
              <Button size="sm" onClick={() => onVerTicket(c.numero)}>Ver</Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

// ── Vista ──────────────────────────────────────────────────────────────────
export function InnomaxDashboardView({ toast: toastProp }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [resumen, setResumen] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [fichas, setFichas] = useState(null);      // Map numero → {ticket, evidencias, historial}
  const [hoy, setHoy] = useState(null);            // { items, total } del día
  const [candidatos, setCandidatos] = useState(0); // tickets únicos que se podrían hidratar
  const [cargandoBot, setCargandoBot] = useState(true);
  const [detalle, setDetalle] = useState(null);    // ficha abierta en el modal

  // El toast llega por prop desde App.jsx; el de useToast() se queda como red
  // de seguridad. Se guarda en ref porque si entrara en las dependencias de
  // cargar(), el fallback `() => {}` —nuevo en cada render— recrearía el
  // callback y el useEffect se llamaría en bucle.
  const avisoRef = React.useRef(aviso);
  avisoRef.current = aviso;

  const cargar = useCallback(async () => {
    setCargando(true); setCargandoBot(true); setError('');
    const dia = hoyISO();

    let res = null;
    try {
      res = await apiFetch('/innomax/resumen');
      setResumen(res);
    } catch (e) {
      setError(e?.message || 'No se pudo cargar el panel de INNOMAX.');
      setResumen(null);
    } finally {
      setCargando(false);
    }

    // Los tickets del día se piden aparte: el resumen trae los 10 últimos sin
    // importar la fecha, y "hoy" es lo que se compara con la actividad del bot.
    let delDia = null;
    try {
      delDia = await apiFetch(`/innomax/tickets?desde=${dia}&hasta=${dia}&per_page=${HIDRATAR_MAX}`);
      setHoy({ items: asArray(delDia?.items), total: Number(delDia?.total || 0) });
    } catch (e) {
      setHoy(null);
      if (res) avisoRef.current('No se pudieron cargar las incidencias de hoy.', 'warning');
    }

    // Hidratación: el listado no trae canal ni numero_origen, solo la ficha.
    const porHidratar = [];
    const vistos = new Set();
    for (const t of [...asArray(delDia?.items), ...asArray(res?.tickets_recientes)]) {
      if (t?.numero && !vistos.has(t.numero)) { vistos.add(t.numero); porHidratar.push(t.numero); }
    }
    setCandidatos(porHidratar.length);
    try {
      setFichas(await hidratarFichas(porHidratar.slice(0, HIDRATAR_MAX)));
    } catch (e) {
      setFichas(null);
    } finally {
      setCargandoBot(false);
    }
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const k = resumen?.kpis || {};
  const recientes = asArray(resumen?.tickets_recientes);
  const mantenimientos = asArray(resumen?.proximos_mantenimientos);

  // Canal de un ticket ya hidratado. `undefined` = ficha no consultada (se
  // muestra "—", no "otro canal": no es lo mismo no saber que saber que no).
  const canalDe = useCallback((numero) => fichas?.get(numero)?.ticket || null, [fichas]);

  const bot = useMemo(() => {
    if (!fichas) return null;
    const todasFichas = [...fichas.values()].map((f) => f.ticket).filter(Boolean);
    const wa = todasFichas.filter((t) => esWhatsApp(t.canal));

    const dia = hoyISO();
    const esDeHoy = (t) => String(t.created_at || '').slice(0, 10) === dia;

    // Una conversación = un número de origen con incidencias sin resolver.
    const porNumero = new Map();
    for (const t of wa) {
      if (t.estado === 'resuelta' || !t.numero_origen) continue;
      const prev = porNumero.get(t.numero_origen);
      if (!prev) {
        porNumero.set(t.numero_origen, {
          numero_origen: t.numero_origen, cliente: t.cliente, tickets: 1,
          ultimo_at: t.created_at, numero: t.numero,
        });
      } else {
        prev.tickets += 1;
        if (String(t.created_at || '') > String(prev.ultimo_at || '')) {
          prev.ultimo_at = t.created_at; prev.numero = t.numero; prev.cliente = t.cliente || prev.cliente;
        }
      }
    }

    const ultimo = wa.reduce((a, t) => (!a || String(t.created_at || '') > String(a.created_at || '') ? t : a), null);

    return {
      fichas: true,
      revisadas: fichas.size,
      candidatos,
      truncado: candidatos > fichas.size,
      hoyTotal: hoy?.total ?? 0,
      hoyBot: wa.filter(esDeHoy).length,
      ultimo,
      ultimoMinutos: minutosDesde(ultimo?.created_at),
      conversaciones: [...porNumero.values()].sort((a, b) => String(b.ultimo_at || '').localeCompare(String(a.ultimo_at || ''))),
    };
  }, [fichas, hoy, candidatos]);

  const abrirTicket = useCallback(async (numero) => {
    const cacheada = fichas?.get(numero);
    if (cacheada) { setDetalle(cacheada); return; }
    try {
      const r = await apiFetch(`/innomax/tickets/${encodeURIComponent(numero)}`);
      if (!r?.ticket) throw new Error('El ticket no trajo datos.');
      setDetalle(r);
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo abrir la incidencia', text: e?.message || `No se encontró ${numero}.` });
    }
  }, [fichas, dialog]);

  return (
    <section className="panel span-12 inx">
      <style>{CSS}</style>

      <div className="panel-head">
        <div>
          <h2>Centro de operaciones INNOMAX</h2>
          <p className="muted">Incidencias de campo, parque instalado y el canal de WhatsApp que las origina.</p>
        </div>
        <Button size="sm" onClick={cargar} disabled={cargando}>{cargando ? '…' : '↻ Actualizar'}</Button>
      </div>

      {error && (
        <div className="inx-error" role="alert">
          <strong>⚠️ {error}</strong>
          <p className="muted">
            No se muestra nada por debajo hasta que el servicio responda: unas cifras a medias se
            confundirían con el estado real de la operación.
          </p>
          <Button size="sm" variant="primary" onClick={cargar}>Reintentar</Button>
        </div>
      )}

      {cargando && !resumen && <p className="muted" style={{ padding: 22 }}>Cargando el panel…</p>}

      {resumen && (
        <>
          <section className="kpi-grid">
            <Kpi title="Clientes activos" value={intFmt(k.clientes_activos)} detail="con contrato vigente" />
            <Kpi title="Sedes" value={intFmt(k.sedes)} detail="locales bajo mantenimiento" />
            <Kpi title="Equipos" value={intFmt(k.equipos)} detail="parque instalado" />
            <Kpi
              title="Incidencias abiertas"
              value={intFmt(k.incidencias_abiertas)}
              detail={Number(k.incidencias_abiertas) ? 'sin resolver ahora mismo' : 'todo atendido'}
              tone={Number(k.incidencias_abiertas) > 0 ? 'warning' : 'success'}
            />
            <Kpi title="Tickets del mes" value={intFmt(k.tickets_mes)} detail="mes calendario en curso" />
          </section>

          <div className="inx-grid">
            <div className="inx-card">
              <div className="inx-card-head">
                <div className="t">Incidencias por estado</div>
                <div className="s">Reparto de todo el historial de tickets, no solo de los abiertos.</div>
              </div>
              <AnilloEstados porEstado={resumen.por_estado} />
            </div>

            <div className="inx-card">
              <div className="inx-card-head">
                <div className="t">Bot de WhatsApp</div>
                <div className="s">Actividad del canal por el que los clientes reportan sus fallas.</div>
              </div>
              <BloqueBot bot={bot} cargando={cargandoBot} onVerTicket={abrirTicket} />
            </div>
          </div>

          {/* ── Incidencias recientes ── */}
          <div className="inx-card" style={{ marginTop: 14 }}>
            <div className="inx-card-head">
              <div className="t">Incidencias recientes</div>
              <div className="s">Las últimas 10 que entraron, con el canal por el que llegaron.</div>
            </div>

            {recientes.length === 0 ? (
              <div className="inx-vacio">
                <div style={{ fontSize: 30 }}>📭</div>
                <p style={{ marginTop: 6, fontWeight: 700 }}>Sin incidencias registradas.</p>
                <p className="muted" style={{ fontSize: 12.5, maxWidth: 440, margin: '4px auto 0' }}>
                  Cuando un cliente reporte una falla por WhatsApp, el bot creará el ticket y aparecerá aquí.
                </p>
              </div>
            ) : (
              <div className="inx-scroll">
                <table className="std-table inx-table">
                  <thead>
                    <tr>
                      <th>N°</th>
                      <th>Canal / origen</th>
                      <th>Falla</th>
                      <th>Sede</th>
                      <th>Sistema</th>
                      <th>Cliente</th>
                      <th>Prioridad</th>
                      <th>Estado</th>
                      <th>Abierta</th>
                      <th aria-label="Acciones" />
                    </tr>
                  </thead>
                  <tbody>
                    {recientes.map((t) => {
                      const f = canalDe(t.numero);
                      const est = estadoInfo(t.estado);
                      return (
                        <tr key={t.id}>
                          <td><code className="inx-num">{t.numero || '—'}</code></td>
                          <td>
                            {!fichas ? (
                              <span className="muted">{cargandoBot ? 'leyendo…' : 'sin dato'}</span>
                            ) : !f ? (
                              <span className="muted" title="La ficha de este ticket no respondió">—</span>
                            ) : esWhatsApp(f.canal) ? (
                              <span className="inx-wa">
                                <b>💬 WhatsApp</b>
                                <small>{telefono(f.numero_origen)}</small>
                              </span>
                            ) : (
                              <span className="inx-wa">
                                <b>{f.canal || 'Canal no registrado'}</b>
                                {f.numero_origen && <small>{telefono(f.numero_origen)}</small>}
                              </span>
                            )}
                          </td>
                          <td className="inx-falla" title={t.falla || ''}>{t.falla || '—'}</td>
                          <td>{t.sede || <span className="muted">sin sede</span>}</td>
                          <td>{t.sistema || <span className="muted">sin sistema</span>}</td>
                          <td>{t.cliente || <span className="muted">sin cliente</span>}</td>
                          <td><Badge type={PRIORIDAD_TONO[t.prioridad] || 'neutral'}>{t.prioridad || '—'}</Badge></td>
                          <td>
                            <span className="inx-estado">
                              <i style={{ background: est.color }} aria-hidden="true" />
                              {est.label}
                            </span>
                          </td>
                          <td className="inx-num-col">{fechaHora(t.created_at)}</td>
                          <td><Button size="sm" onClick={() => abrirTicket(t.numero)}>Ver</Button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* ── Próximos mantenimientos ── */}
          <div className="inx-card" style={{ marginTop: 14 }}>
            <div className="inx-card-head">
              <div className="t">🛠️ Próximos mantenimientos</div>
              <div className="s">Preventivos programados y aún no realizados. Los vencidos van primero.</div>
            </div>

            {mantenimientos.length === 0 ? (
              <div className="inx-vacio">
                <div style={{ fontSize: 30 }}>📅</div>
                <p style={{ marginTop: 6, fontWeight: 700 }}>No hay mantenimientos pendientes.</p>
                <p className="muted" style={{ fontSize: 12.5, maxWidth: 440, margin: '4px auto 0' }}>
                  Programa las visitas preventivas para que el parque instalado no dependa de la avería.
                </p>
              </div>
            ) : (
              <div className="inx-scroll">
                <table className="std-table inx-table">
                  <thead>
                    <tr>
                      <th>Programado</th>
                      <th>Tipo</th>
                      <th>Descripción</th>
                      <th>Sede</th>
                      <th>Sistema</th>
                      <th>Cliente</th>
                      <th>Técnico</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mantenimientos.map((m) => {
                      // Vencido = fecha pasada y sin realizar. Se marca con texto
                      // ("vencido"), no solo con el rojo.
                      const vencido = m.programado_para && !m.realizado_at
                        && String(m.programado_para).slice(0, 10) < hoyISO();
                      return (
                        <tr key={m.id}>
                          <td className="inx-num-col">
                            {soloFecha(m.programado_para)}
                            {vencido && <><br /><Badge type="danger">vencido</Badge></>}
                            {!m.programado_para && <><br /><span className="muted">sin fecha</span></>}
                          </td>
                          <td><Badge type={m.tipo === 'correctivo' ? 'warning' : 'info'}>{m.tipo || '—'}</Badge></td>
                          <td className="inx-falla" title={m.descripcion || ''}>{m.descripcion || '—'}</td>
                          <td>{m.sede || <span className="muted">sin sede</span>}</td>
                          <td>{m.sistema || <span className="muted">sin sistema</span>}</td>
                          <td>{m.cliente || <span className="muted">sin cliente</span>}</td>
                          <td>{m.tecnico || <span className="muted">sin asignar</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* Ficha de la incidencia: se abre con lo que ya se hidrató, sin pedir de
          nuevo al servidor lo que el panel tiene en memoria. */}
      <Modal
        open={!!detalle}
        title={detalle ? `Incidencia ${detalle.ticket?.numero || ''}` : ''}
        width="lg"
        onClose={() => setDetalle(null)}
        footer={<Button onClick={() => setDetalle(null)}>Cerrar</Button>}
      >
        {detalle && <FichaTicket ficha={detalle} />}
      </Modal>

      {dialogEl}
    </section>
  );
}

// Ficha de una incidencia con su línea de tiempo: el historial es lo que
// sustenta el SLA frente al cliente, así que se muestra completo y en orden.
function FichaTicket({ ficha }) {
  const t = ficha.ticket || {};
  const est = estadoInfo(t.estado);
  const evidencias = asArray(ficha.evidencias);
  const historial = asArray(ficha.historial);

  return (
    <div className="inx-ficha">
      <div className="inx-ficha-top">
        <span className="inx-estado grande">
          <i style={{ background: est.color }} aria-hidden="true" />{est.label}
        </span>
        <Badge type={PRIORIDAD_TONO[t.prioridad] || 'neutral'}>prioridad {t.prioridad || '—'}</Badge>
        {esWhatsApp(t.canal)
          ? <Badge type="success">💬 llegó por WhatsApp · {telefono(t.numero_origen)}</Badge>
          : <Badge type="neutral">canal: {t.canal || 'no registrado'}</Badge>}
      </div>

      <h4 style={{ margin: '10px 0 2px' }}>{t.falla || 'Sin descripción de falla'}</h4>
      {t.descripcion && <p className="muted" style={{ margin: 0 }}>{t.descripcion}</p>}

      <dl className="inx-dl">
        <div><dt>Cliente</dt><dd>{t.cliente || '—'}</dd></div>
        <div><dt>Sede</dt><dd>{t.sede || '—'}</dd></div>
        <div><dt>Sistema</dt><dd>{t.sistema || '—'}</dd></div>
        <div><dt>Técnico</dt><dd>{t.tecnico || 'sin asignar'}</dd></div>
        <div><dt>Abierta</dt><dd>{fechaHora(t.abierto_at || t.created_at)}</dd></div>
        <div><dt>Cerrada</dt><dd>{t.cerrado_at ? fechaHora(t.cerrado_at) : 'sigue abierta'}</dd></div>
      </dl>

      <h5 className="inx-sub">Evidencias ({evidencias.length})</h5>
      {evidencias.length === 0
        ? <p className="muted" style={{ fontSize: 12.5 }}>El cliente no adjuntó fotos ni audios a esta incidencia.</p>
        : (
          <ul className="inx-evid">
            {evidencias.map((e) => (
              <li key={e.id}>
                <b>{e.tipo === 'imagen' ? '🖼️' : e.tipo === 'audio' ? '🎙️' : '📎'} {e.tipo || 'archivo'}</b>
                <span className="muted">{e.descripcion || e.mime || '—'}</span>
                <span className="muted">{fechaCorta(e.created_at)}</span>
              </li>
            ))}
          </ul>
        )}

      <h5 className="inx-sub">Línea de tiempo ({historial.length})</h5>
      {historial.length === 0
        ? <p className="muted" style={{ fontSize: 12.5 }}>Sin cambios de estado desde que se abrió.</p>
        : (
          <ol className="inx-tl">
            {historial.map((h) => {
              const e = estadoInfo(h.estado_nuevo);
              return (
                <li key={h.id}>
                  <i style={{ background: e.color }} aria-hidden="true" />
                  <div>
                    <strong>{h.estado_anterior ? `${estadoInfo(h.estado_anterior).label} → ${e.label}` : e.label}</strong>
                    <span className="muted"> · {fechaHora(h.created_at)}{h.usuario ? ` · ${h.usuario}` : ''}</span>
                    {h.nota && <p className="muted" style={{ margin: '2px 0 0' }}>{h.nota}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
    </div>
  );
}

// Estilos locales del panel. Van con prefijo .inx para no filtrarse a otras
// vistas; el azul y el verde de INNOMAX solo se usan como acento de marca, los
// estados de ticket tienen sus propios colores y siempre con etiqueta.
const CSS = `
.inx .panel-head h2 { border-left: 4px solid ${AZUL}; padding-left: 10px; }
.inx .inx-error { border: 1.5px solid #dc2626; background: color-mix(in srgb, #dc2626 6%, transparent);
  border-radius: 12px; padding: 14px 16px; margin: 10px 0; }
.inx .inx-error p { margin: 4px 0 10px; font-size: 12.5px; }
.inx .inx-grid { display: grid; gap: 14px; grid-template-columns: minmax(0,1fr) minmax(0,1.25fr); margin-top: 14px; }
@media (max-width: 900px) { .inx .inx-grid { grid-template-columns: minmax(0,1fr); } }
.inx .inx-card { border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; min-width: 0; }
.inx .inx-card-head { margin-bottom: 10px; }
.inx .inx-card-head .t { font-weight: 800; font-size: 13.5px; color: ${AZUL}; }
.inx .inx-card-head .s { font-size: 12px; color: var(--muted, #64748b); }

.inx .inx-anillo { display: flex; gap: 18px; align-items: center; flex-wrap: wrap; }
.inx .inx-leyenda { list-style: none; margin: 0; padding: 0; flex: 1; min-width: 190px; }
.inx .inx-leyenda li { display: flex; align-items: center; gap: 8px; padding: 5px 0;
  border-bottom: 1px dashed var(--line); font-size: 12.5px; }
.inx .inx-leyenda li:last-child { border-bottom: 0; }
.inx .inx-leyenda i { width: 11px; height: 11px; border-radius: 3px; flex: 0 0 auto; }
.inx .inx-leyenda .l { flex: 1; }
.inx .inx-leyenda strong { font-variant-numeric: tabular-nums; }
.inx .inx-leyenda .p { width: 42px; text-align: right; color: var(--muted, #64748b); font-variant-numeric: tabular-nums; }

.inx .inx-bot-estado { display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; }
.inx .inx-bot-estado > div { flex: 1; min-width: 180px; }
.inx .inx-bot-estado p { margin: 2px 0 0; font-size: 12px; }
.inx .inx-punto { width: 12px; height: 12px; border-radius: 50%; flex: 0 0 auto; background: #94a3b8; }
.inx .inx-punto.success { background: ${VERDE}; box-shadow: 0 0 0 4px color-mix(in srgb, ${VERDE} 22%, transparent); }
.inx .inx-punto.warning { background: #e0a109; box-shadow: 0 0 0 4px color-mix(in srgb, #e0a109 22%, transparent); }
.inx .inx-punto.danger  { background: #dc2626; box-shadow: 0 0 0 4px color-mix(in srgb, #dc2626 22%, transparent); }

.inx .inx-bot-cifras { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 8px; margin-top: 10px; }
.inx .inx-bot-cifras > div { border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; }
.inx .inx-bot-cifras strong { display: block; font-size: 20px; color: ${AZUL}; font-variant-numeric: tabular-nums; }
.inx .inx-bot-cifras span { font-size: 11.5px; color: var(--muted, #64748b); }

.inx .inx-nota { font-size: 11.5px; color: var(--muted, #64748b); margin: 10px 0 0; line-height: 1.45; }

.inx .inx-convs { list-style: none; margin: 10px 0 0; padding: 0; }
.inx .inx-convs li { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 7px 0; border-top: 1px solid var(--line); font-size: 12.5px; }
.inx .inx-convs .tel { font-weight: 700; font-variant-numeric: tabular-nums; }
.inx .inx-convs .cli { flex: 1; min-width: 120px; color: var(--muted, #64748b); }
.inx .inx-convs .ts { color: var(--muted, #64748b); }

.inx .inx-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
.inx .inx-table { min-width: 900px; }
.inx .inx-num { font-weight: 700; color: ${AZUL}; font-size: 12px; }
.inx .inx-num-col { white-space: nowrap; font-variant-numeric: tabular-nums; }
.inx .inx-falla { max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inx .inx-wa { display: flex; flex-direction: column; line-height: 1.25; }
.inx .inx-wa b { font-size: 12px; }
.inx .inx-wa small { color: var(--muted, #64748b); font-variant-numeric: tabular-nums; }
.inx .inx-estado { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; font-size: 12.5px; }
.inx .inx-estado i { width: 9px; height: 9px; border-radius: 50%; flex: 0 0 auto; }
.inx .inx-estado.grande { font-weight: 700; }

.inx .inx-vacio { text-align: center; padding: 24px 12px; border: 1.5px dashed var(--line); border-radius: 12px; }
.inx .inx-vacio p { margin: 0; }

.inx-ficha .inx-ficha-top { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.inx-ficha .inx-dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px; margin: 12px 0 0; }
.inx-ficha .inx-dl dt { font-size: 11px; color: var(--muted, #64748b); text-transform: uppercase; letter-spacing: .03em; }
.inx-ficha .inx-dl dd { margin: 1px 0 0; font-size: 13px; font-weight: 600; }
.inx-ficha .inx-sub { margin: 16px 0 6px; font-size: 12.5px; color: ${AZUL}; }
.inx-ficha .inx-evid { list-style: none; margin: 0; padding: 0; }
.inx-ficha .inx-evid li { display: flex; gap: 10px; flex-wrap: wrap; padding: 5px 0;
  border-top: 1px solid var(--line); font-size: 12.5px; }
.inx-ficha .inx-tl { list-style: none; margin: 0; padding: 0; }
.inx-ficha .inx-tl li { display: flex; gap: 10px; padding: 6px 0; font-size: 12.5px; }
.inx-ficha .inx-tl i { width: 10px; height: 10px; border-radius: 50%; margin-top: 4px; flex: 0 0 auto; }
`;

export default InnomaxDashboardView;
