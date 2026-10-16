import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, DataTable, Kpi, Modal, apiFetch, apiStream, useToast } from '../core/shared.jsx';
import BarChart from '../components/charts/BarChart.jsx';
import DonutChart from '../components/charts/DonutChart.jsx';
import RadialGauge from '../components/charts/RadialGauge.jsx';
import { QaPlayback } from '../components/QaPlayback.jsx';
import '../styles/qa.css';

// Pruebas por módulo (QA Hub) en tres pestañas:
//   · Salud    — la foto: donas de resultado, ratio de error y salud en el tiempo.
//   · APIs     — el consumo de todos los servicios (lo dispara la clave maestra).
//   · Casos    — la matriz de 48 casos de navegador y unidad.
// Un caso pendiente nunca se muestra como correcto.

const ESTADO = {
  ok:        { tipo: 'success', label: 'Correcto',  icono: '✓' },
  falla:     { tipo: 'danger',  label: 'Falla',     icono: '✗' },
  error:     { tipo: 'danger',  label: 'Error',     icono: '⚠' },
  pendiente: { tipo: 'warning', label: 'Pendiente', icono: '•' },
  // «No ejecutado» NO es «pendiente». Pendiente es un caso sin escribir;
  // no ejecutado es uno escrito al que la corrida no llegó, porque la mataron
  // el tope de tiempo, la memoria o un kill. Sin esta fila caía en
  // `pendiente` por el fallback de abajo, y una corrida cortada a la mitad se
  // veía igual que una matriz a medio escribir.
  no_ejecutado: { tipo: 'neutral', label: 'No ejecutado', icono: '○' },
  // «Defecto conocido» es un caso que CORRE y sale en rojo porque el producto
  // tiene un fallo ya identificado y anotado, no porque haya una regresión
  // nueva. Lo marca el propio spec (`caso(..., { fixme: true, motivo })`) y el
  // runner lo respeta. Se separa de `falla` para que el panel pueda decir «esto
  // ya lo sabemos»: una matriz en rojo permanente deja de mirarse, y entonces
  // el rojo que sí es nuevo pasa desapercibido.
  defecto_conocido: { tipo: 'warning', label: 'Defecto conocido', icono: '◦' },
};

// El backend (ApiServiceSmoke::consumir/armar) todavía no manda un campo que
// distinga un caso de escritura de uno de solo lectura: recorre únicamente
// rutas GET. Los casos que sí ejecutan y deshacen una escritura (F1–F2 de
// PLAN_TRABAJO_SMOKE_ESCRITURAS_API.md) se reconocen por su `id`, que
// SIEMPRE termina en «-ESCRITURA»: API-LOTES-ESCRITURA, API-VENTA-ESCRITURA,
// API-COMPRA-ESCRITURA, API-TRASPASO-ESCRITURA, API-CLIENTE-ESCRITURA,
// API-MOVIMIENTO-CAJA-ESCRITURA, API-SERIE-ESCRITURA. Si el backend llega a
// mandar un campo propio (p. ej. `escritura: true`), se usa ese en vez de
// adivinar por el id.
function esCasoDeEscritura(c) {
  return typeof c?.id === 'string' && /ESCRITURA$/.test(c.id);
}

const FILTROS = [
  { id: 'todos', label: 'Todos' },
  { id: 'falla', label: 'Con fallas' },
  { id: 'defecto_conocido', label: 'Defectos conocidos' },
  { id: 'pendiente', label: 'Pendientes' },
];

const TABS = [
  { id: 'salud', label: 'Salud', icono: '💚' },
  { id: 'apis', label: 'APIs', icono: '🔌' },
  { id: 'casos', label: 'Casos de prueba', icono: '🧪' },
];

// Fases que deja el vigilante del host en `matriz.estado.json`. El modal las
// pinta como pasos: el trabajo ocurre en el servidor, aquí solo se observa.
const PASOS_MATRIZ = [
  { id: 'seed', label: 'Sembrar los datos de prueba (botica-qa)' },
  { id: 'run', label: 'Correr la matriz en el navegador del servidor' },
  { id: 'import', label: 'Publicar el resultado en el panel' },
];

const card = { border: '1.5px solid var(--line)', borderRadius: 'var(--radius-sm)', padding: 14, background: 'var(--panel)' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Columnas del modal de resultados: el servicio, su estado HTTP, lo que tardó
// y el veredicto. El motivo solo aparece cuando algo falla.
const COLS_SERVICIOS = [
  { key: 'servicio', label: 'Servicio', render: (r) => <span style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 11.5 }}>{r.servicio}</span> },
  // El botón dejó de ser «solo GET» el 21-09-2026: ahora también ejecuta y
  // deshace escrituras reales (POST/DELETE). Sin esta columna, un GET y un
  // POST se veían igual en la misma tabla — el método era la única pregunta
  // que la fila no contestaba. Los casos de solo lectura (rutas resueltas,
  // llamadas internas, las dos listas de clasificación) no ejecutan ninguna
  // petición: 'metodo' llega null desde el backend y se pinta un guion.
  { key: 'metodo', label: 'Método', width: 90, render: (r) => (
    <span style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 11, color: 'var(--muted)' }}>{r.metodo || '—'}</span>
  ) },
  { key: 'http', label: 'HTTP', width: 70 },
  { key: 'ms', label: 'ms', width: 70 },
  { key: 'resultado', label: 'Resultado', width: 110, render: (r) => { const e = ESTADO[r.resultado] || ESTADO.pendiente; return <Badge type={e.tipo}>{e.label}</Badge>; } },
  { key: 'motivo', label: 'Motivo', render: (r) => (r.motivo ? <span className="muted" style={{ fontSize: 11.5 }}>{r.motivo}</span> : '—') },
];

function fmt(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  // Hora peruana SIEMPRE, sin importar la zona del navegador.
  return isNaN(d.getTime()) ? '—' : d.toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Lima' });
}

function fmtCorto(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', timeZone: 'America/Lima' });
}

function tonoRatio(r) {
  return r <= 0.02 ? 'var(--success)' : r <= 0.10 ? 'var(--warning)' : 'var(--danger)';
}

export function TestResultsView({ toast: tp }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [loading, setLoading] = useState(true);
  const [snap, setSnap] = useState(null);
  const [ejecutable, setEjecutable] = useState(false);
  const [servicios, setServicios] = useState(null);
  const [hist, setHist] = useState([]);
  const [running, setRunning] = useState(false);
  const [engine, setEngine] = useState('lightpanda');
  const [filtro, setFiltro] = useState('todos');
  const [tab, setTab] = useState('salud');
  const [cfg, setCfg] = useState(null);
  const [autoCfg, setAutoCfg] = useState(false);
  const [minCfg, setMinCfg] = useState(60);
  const [guardando, setGuardando] = useState(false);
  const [runModal, setRunModal] = useState(null);
  const [play, setPlay] = useState(null);
  const [matriz, setMatriz] = useState(null);
  const [matrizAbierta, setMatrizAbierta] = useState(false);
  // Minimizado: la corrida sigue y el avance se ve en una píldora, para poder
  // mirar los resultados de antes mientras la matriz trabaja.
  const [matrizMinimizada, setMatrizMinimizada] = useState(false);
  // Cuándo arrancó y cuándo terminó la corrida que se está viendo. Se guarda
  // aparte del estado del servidor para que siga en pantalla cuando el modal se
  // cierra: es lo primero que se pregunta al volver («¿esto es de ahora?»).
  const [ultimaEjecucion, setUltimaEjecucion] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiFetch('/qa/results');
      setSnap(r?.snapshot || null);
      setEjecutable(!!r?.ejecutable);
      try { const h = await apiFetch('/qa/history'); setHist(h?.items || []); } catch { setHist([]); }
      try { const s = await apiFetch('/qa/services'); setServicios(s?.servicio || null); } catch { setServicios(null); }
      try { const c = await apiFetch('/qa/services/config'); setCfg(c?.config || null); } catch { setCfg(null); }
    } catch (e) {
      toast(e?.message || 'No se pudieron cargar las pruebas.', 'warning');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (cfg) { setAutoCfg(!!cfg.auto); setMinCfg(Number(cfg.intervalo_minutos) || 60); }
  }, [cfg]);

  const resumen = snap?.resumen || {};
  const payload = snap?.payload || {};
  const modulos = payload.modulos || [];
  // El porcentaje que se enseña en el modal y en la píldora. Sale del progreso
  // que publica el vigilante; en las fases sin casos (sembrado, importación) no
  // hay número que dar, así que se muestra lo último conocido.
  const pctMatriz = Math.max(0, Math.min(100, Math.round(Number(matriz?.progreso?.pct ?? (matriz?.fase === 'done' ? 100 : 0)) || 0)));
  const enCurso = !!matriz && matriz.fase !== 'done' && matriz.fase !== 'error';
  const conFallas = (resumen.falla || 0) + (resumen.error || 0) > 0;
  const casosQueFallan = useMemo(() => {
    const out = [];
    for (const m of modulos) for (const c of m.casos || []) {
      if (c.resultado === 'falla' || c.resultado === 'error') out.push({ ...c, modulo: m.label });
    }
    return out;
  }, [modulos]);
  // Los defectos conocidos se listan APARTE y en ámbar. Mezclarlos con las
  // fallas los volvía invisibles —siempre están, siempre en rojo— y sacarlos
  // del panel los habría hecho desaparecer, que es peor: son deuda del
  // producto que alguien decidió aceptar, no ruido.
  const casosDefectoConocido = useMemo(() => {
    const out = [];
    for (const m of modulos) for (const c of m.casos || []) {
      if (c.resultado === 'defecto_conocido') out.push({ ...c, modulo: m.label });
    }
    return out;
  }, [modulos]);

  // Consumo de servicios: lo dispara la clave maestra y aquí solo se muestra.
  const servResumen = servicios?.resumen || {};
  const servModulos = servicios?.modulos || [];

  const totalE2e = resumen.total || 0;
  const malE2e = (resumen.falla || 0) + (resumen.error || 0);
  const ratioE2e = totalE2e ? malE2e / totalE2e : 0;
  const okE2e = resumen.ok || 0;
  const saludE2e = (okE2e + malE2e) > 0 ? okE2e / (okE2e + malE2e) : 0;
  const totalServ = servResumen.total || 0;
  const malServ = servResumen.error || 0;
  const ratioServ = totalServ ? malServ / totalServ : 0;
  const okServ = servResumen.ok || 0;
  const saludServ = (okServ + malServ) > 0 ? okServ / (okServ + malServ) : 0;

  const donaE2e = [
    { label: 'Correctos', value: resumen.ok || 0, color: 'var(--success)' },
    { label: 'Pendientes', value: resumen.pendiente || 0, color: 'var(--warning)' },
    { label: 'Fallas y errores', value: malE2e, color: 'var(--danger)' },
  ];
  const donaServ = [
    { label: 'Responden', value: servResumen.ok || 0, color: 'var(--success)' },
    { label: 'Pendientes', value: servResumen.pendiente || 0, color: 'var(--warning)' },
    { label: 'Con error', value: servResumen.error || 0, color: 'var(--danger)' },
  ];

  const seriesTiempo = useMemo(() => {
    const rows = Array.isArray(hist) ? [...hist].reverse() : [];
    return rows.map((h) => ({
      label: fmtCorto(h.generado),
      Correctos: h.resumen?.ok || 0,
      'Fallas y errores': (h.resumen?.falla || 0) + (h.resumen?.error || 0),
    }));
  }, [hist]);

  // La matriz (navegador) NO corre en el contenedor: el backend la deja
  // encolada y el vigilante del host la ejecuta (siembra botica-qa, corre los
  // specs y publica el reporte). Si la respuesta trae `encolado`, se sigue el
  // avance por /qa/run/progress hasta que termina.
  /**
   * Sigue la corrida hasta que termina. Primero en vivo (SSE); si el flujo no
   * llega o se corta antes de la fase final, cae al sondeo de siempre.
   *
   * Devuelve si la corrida llegó a terminar. Que devuelva `false` NO significa
   * que haya fallado: significa que el panel dejó de mirar, y la matriz sigue
   * en el servidor.
   */
  const seguirEnVivo = useCallback(async ({ onProgreso, onFin }) => {
    const TOPE_MS = 20 * 60 * 1000;
    const arranque = Date.now();
    let terminada = false;

    // SE RECONECTA, porque cada conexión dura poco a propósito: retiene un
    // worker de PHP-FPM y la instancia sólo tiene cinco. El servidor corta a los
    // 45 s con un evento `timeout` y aquí se vuelve a abrir mientras la corrida
    // siga, que sale mucho más barato que un worker retenido diez minutos.
    while (!terminada && Date.now() - arranque < TOPE_MS) {
    try {
      await new Promise((resolve, reject) => {
        let parar = null;
        let vivo = true;
        const cerrar = (fn) => { if (!vivo) return; vivo = false; try { parar?.(); } catch { /* ya cerrado */ } fn(); };

        // ABRIR EL FLUJO TAMBIÉN TIENE TOPE. `fetch` no resuelve hasta que
        // llegan las cabeceras, y si el servidor no tiene un worker libre se
        // queda colgado SIN lanzar error: el respaldo por sondeo no llegaba a
        // arrancar nunca y el modal se quedaba en «En cola» mientras la matriz
        // avanzaba en el servidor. Ocho segundos y, si no, al sondeo.
        const abortarApertura = setTimeout(() => cerrar(() => reject(new Error('el flujo no abrió a tiempo'))), 8000);

        apiStream('/qa/run/stream', {
          onEvent: (evento, datos) => {
            const pr = datos?.progreso;
            if ((evento === 'progreso' || evento === 'fin') && pr?.fase) onProgreso?.(pr);
            if (evento === 'fin' && pr?.fase) { terminada = true; onFin?.(pr); cerrar(resolve); }
            // `timeout` es del servidor soltando el worker, no el final de la
            // matriz: se cierra y el sondeo de abajo sigue desde donde iba.
            if (evento === 'timeout') cerrar(resolve);
          },
        }).then((fn) => {
          clearTimeout(abortarApertura);
          parar = fn;
          if (!vivo) { try { fn(); } catch { /* ya cerrado */ } }
        }).catch((e) => { clearTimeout(abortarApertura); reject(e); });

        setTimeout(() => cerrar(resolve), TOPE_MS);
      });
    } catch {
      // Sin flujo (proxy que amortigua, 502, sin workers libres): se deja de
      // insistir y se cae al sondeo, que cuesta un worker durante milisegundos.
      break;
    }
    }

    while (!terminada && Date.now() - arranque < TOPE_MS) {
      await sleep(2500);
      let p;
      try { p = await apiFetch('/qa/run/progress', { requireNetwork: true }); } catch { continue; }
      const pr = p?.progreso;
      if (!pr || !pr.fase) continue;
      onProgreso?.(pr);
      if (pr.fase === 'done' || pr.fase === 'error') { terminada = true; onFin?.(pr); break; }
    }

    return terminada;
  }, []);

  const ejecutar = useCallback(async () => {
    setRunning(true);
    setMatriz(null);
    setMatrizAbierta(true);
    setMatrizMinimizada(false);
    try {
      // SI YA HAY UNA CORRIENDO, NO SE LANZA OTRA: EL BOTÓN SE ACOPLA A ELLA.
      //
      // Se mira ANTES de pedir nada. Antes se disparaba el POST siempre y se
      // atrapaba el 409 del backend, que funciona pero deja al usuario con un
      // aviso de error por hacer algo razonable —pulsar el botón mientras algo
      // corre— y con el modal en 0 % «Preparando…» mientras la matriz iba por
      // la mitad. Ahora se consulta el estado, y si hay algo vivo simplemente
      // se abre el modal sobre esa corrida.
      let r;
      let yaEnCurso = false;
      try {
        const actual = await apiFetch('/qa/run/progress', { requireNetwork: true });
        const fase = String(actual?.progreso?.fase || '');
        yaEnCurso = fase !== '' && fase !== 'done' && fase !== 'error';
        if (yaEnCurso) {
          setMatriz(actual.progreso);
          toast('Ya hay una corrida en marcha: te muestro su avance.', 'info');
        }
      } catch { /* si no se puede consultar, se intenta lanzar y ya dirá el backend */ }

      if (!yaEnCurso) {
        try {
          r = await apiFetch('/qa/run', { method: 'POST', body: { engine } });
        } catch (e) {
          // Carrera: alguien la lanzó entre la consulta y el POST.
          if (/en curso/i.test(e?.message || '')) { yaEnCurso = true; toast('Ya había una corrida en marcha: te muestro su avance.', 'info'); }
          else throw e;
        }
      }
      if (r?.encolado || yaEnCurso) {
        if (!yaEnCurso) setMatriz({ fase: 'encolado', detalle: 'En cola en el servidor…' });
        // Si la corrida venía de antes, su hora de inicio la dice el servidor;
        // poner «ahora» sería mentir sobre cuándo arrancó.
        if (!yaEnCurso) setUltimaEjecucion({ inicio: new Date().toISOString(), fin: null, motor: engine });

        // EL AVANCE LLEGA EN VIVO. Antes se preguntaba cada 2,5 s: entre
        // pregunta y pregunta la barra se quedaba quieta y una corrida de cinco
        // minutos costaba 120 peticiones para enterarse de 48 cambios. Ahora el
        // servidor manda cada cambio por SSE en cuanto ocurre.
        //
        // EL SONDEO SIGUE AHÍ COMO RESPALDO, y no por costumbre: si un proxy
        // amortigua los trozos o la conexión se corta, el flujo no llega y sin
        // respaldo el panel se quedaría mirando una barra muerta mientras la
        // matriz avanza en el servidor.
        const anotaFin = (pr) => {
          setUltimaEjecucion((u) => ({ ...(u || {}), inicio: pr?.inicio || u?.inicio || null, fin: pr?.fin || new Date().toISOString(), motor: engine }));
        };
        const terminada = await seguirEnVivo({
          onProgreso: (pr) => {
            setMatriz(pr);
            if (pr?.inicio) setUltimaEjecucion((u) => ({ ...(u || {}), inicio: pr.inicio, motor: engine }));
          },
          onFin: (pr) => {
            anotaFin(pr);
            const bien = pr.fase === 'done' && pr.ok !== false;
            toast(bien ? 'Matriz terminada.' : 'La matriz terminó con problemas.', bien ? 'success' : 'warning');
          },
        });
        if (!terminada) toast('La matriz sigue corriendo en el servidor; recarga con ↻ en un momento.', 'warning');
        await load();
      } else {
        toast(r?.ok ? 'Corrida terminada.' : 'La corrida terminó con fallos.', r?.ok ? 'success' : 'warning');
        await load();
      }
    } catch (e) {
      toast(e?.message || 'No se pudo ejecutar el runner.', 'warning');
      setMatriz((m) => ({ ...(m || {}), fase: 'error', detalle: e?.message || 'No se pudo ejecutar.' }));
    } finally {
      setRunning(false);
    }
  }, [engine, load, toast, seguirEnVivo]);

  const guardarCfg = useCallback(async () => {
    setGuardando(true);
    try {
      const r = await apiFetch('/qa/services/config', { method: 'PUT', body: { auto: autoCfg, intervalo_minutos: Number(minCfg) } });
      setCfg(r?.config || null);
      toast(r?.config?.auto ? `Consumo automático cada ${r.config.intervalo_minutos} min.` : 'Consumo automático apagado.', 'success');
    } catch (e) {
      toast(e?.message || 'No se pudo guardar el intervalo.', 'warning');
    } finally {
      setGuardando(false);
    }
  }, [autoCfg, minCfg, toast]);

  // Dispara el consumo de servicios y abre el modal de progreso. Lo autoriza el
  // rol admin y lo acota el tenant del usuario: no hace falta la clave maestra
  // (que jamás entra al navegador). El POST sigue corriendo ~1 min mientras el
  // modal consulta el avance; al terminar pinta la tabla de resultados.
  const ejecutarServicios = useCallback(async () => {
    setRunModal({ fase: 'running', pct: 0, hechos: 0, total: 0, ok: 0, error: 0, pendiente: 0, actual: null, reporte: null, errorMsg: null });

    let vivo = true;
    (async () => {
      while (vivo) {
        await sleep(700);
        if (!vivo) return;
        try {
          const p = await apiFetch('/qa/services/progress', { requireNetwork: true });
          const pr = p?.progreso;
          if (vivo && pr && pr.total) {
            setRunModal((m) => (m ? {
              ...m,
              hechos: pr.hechos || 0,
              total: pr.total || m.total,
              ok: pr.ok || 0,
              error: pr.error || 0,
              pendiente: pr.pendiente || 0,
              actual: pr.actual || null,
              pct: Math.min(1, (pr.hechos || 0) / pr.total),
            } : m));
          }
        } catch { /* el avance es cosmético: si falla, sigue esperando el POST */ }
      }
    })();

    try {
      const r = await apiFetch('/qa/services/run', { method: 'POST' });
      vivo = false;
      const rs = r?.resumen || {};
      setRunModal((m) => (m ? {
        ...m,
        fase: 'done',
        pct: 1,
        hechos: rs.total ?? m.hechos,
        total: rs.total ?? m.total,
        ok: rs.ok || 0,
        error: rs.error || 0,
        pendiente: rs.pendiente || 0,
        actual: null,
        reporte: r,
      } : m));
      await load();
    } catch (e) {
      vivo = false;
      setRunModal((m) => (m ? { ...m, fase: 'error', errorMsg: e?.data?.motivo || e?.message || 'No se pudo ejecutar el consumo.' } : m));
    }
  }, [load]);

  const cerrarModal = useCallback(() => setRunModal(null), []);

  const filasServicios = useMemo(() => {
    const rep = runModal?.reporte;
    if (!rep?.modulos) return [];
    const out = [];
    for (const m of rep.modulos) for (const c of m.casos || []) {
      out.push({
        id: c.id,
        servicio: c.vista || c.titulo,
        metodo: c.metodo || null,
        http: c.http ?? '—',
        ms: c.duracion_ms ?? '—',
        resultado: c.resultado,
        motivo: c.motivo || '',
      });
    }
    return out;
  }, [runModal?.reporte]);

  const renderModulo = (m, prefijo = 'e2e') => {
    // «Con fallas» NO incluye los defectos conocidos: quien filtra por fallas
    // busca lo que hay que arreglar hoy, y un defecto ya anotado sólo le haría
    // ruido. Tiene su propio filtro al lado.
    const casos = (m.casos || []).filter((c) => filtro === 'todos'
      || (filtro === 'falla' && (c.resultado === 'falla' || c.resultado === 'error'))
      || (filtro === 'defecto_conocido' && c.resultado === 'defecto_conocido')
      || (filtro === 'pendiente' && c.resultado === 'pendiente'));
    if (!casos.length) return null;
    return (
      <div key={`${prefijo}-${m.id}`} style={{ ...card, marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <strong style={{ fontSize: 14 }}>{m.icono} {m.label}</strong>
          <span style={{ display: 'flex', gap: 6 }}>
            <Badge type="success">{m.resumen?.ok || 0} ok</Badge>
            {(m.resumen?.falla || 0) + (m.resumen?.error || 0) > 0 && <Badge type="danger">{(m.resumen?.falla || 0) + (m.resumen?.error || 0)} fallan</Badge>}
            <Badge type="warning">{m.resumen?.pendiente || 0} pend.</Badge>
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
          {casos.map((c) => {
            const e = ESTADO[c.resultado] || ESTADO.pendiente;
            const falla = c.resultado === 'falla' || c.resultado === 'error';
            return (
              <div key={c.id} style={{ borderLeft: `4px solid var(--${e.tipo === 'neutral' ? 'line' : e.tipo})`, borderRadius: 'var(--radius-xs)', background: 'var(--panel-2)', padding: '8px 10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13 }}>
                    <strong>{e.icono} {c.id}</strong> · {c.titulo}
                  </span>
                  <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {Array.isArray(c.pasos) && c.pasos.length > 0 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setPlay(c)}
                        title="Reproduce este caso sobre la aplicación, paso a paso y sin tocar nada."
                      >
                        ▶
                      </Button>
                    )}
                    {esCasoDeEscritura(c) && (
                      <span title="Este caso ejecuta una escritura real (POST/PUT/DELETE) dentro de una transacción y la deshace al terminar.">
                        <Badge type="neutral">escribe y deshace</Badge>
                      </span>
                    )}
                    <Badge type={e.tipo}>{e.label}</Badge>
                  </span>
                </div>
                {c.explicacion && <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>{c.explicacion}</p>}
                <p className="muted" style={{ margin: '2px 0 0', fontSize: 11 }}>
                  Cubre {c.cubre || '—'} · capa {c.capa || '—'} · motor {c.runner || '—'}
                  {c.vista && c.vista !== '-' ? ` · vista ${c.vista}` : ''}
                </p>
                {falla && c.motivo && <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--danger)' }}>Motivo: {c.motivo}</p>}
                {falla && Array.isArray(c.asserts) && c.asserts.length > 0 && (
                  <details style={{ marginTop: 4 }}>
                    <summary style={{ cursor: 'pointer', fontSize: 11.5 }} className="muted">Ver aserciones</summary>
                    <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 11.5 }}>
                      {c.asserts.map((a, i) => (
                        <li key={i} style={{ color: a.ok ? 'var(--success)' : 'var(--danger)' }}>
                          {a.ok ? '✓' : '✗'} {a.nombre}{a.detalle ? ` — ${a.detalle}` : ''}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const barraFiltros = (
    <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
      {FILTROS.map((f) => (
        <Button key={f.id} size="sm" variant={filtro === f.id ? 'primary' : 'ghost'} onClick={() => setFiltro(f.id)}>
          {f.label}
        </Button>
      ))}
    </div>
  );

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>🧪 Pruebas por módulo</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Salud del sistema, consumo de servicios y la matriz de casos. Un pendiente nunca se muestra como correcto.
          </p>
        </div>
        {/* DOS ACCIONES DISTINTAS, AGRUPADAS COMO TALES. «Consumir servicios»
            recorre la API y no necesita motor; «Preparar y correr matriz» sí.
            Estaban en una fila plana junto a un `select` sin etiqueta que la
            regla global de `input { width: 100% }` estiraba a todo el ancho,
            así que el motor parecía el control principal de la pantalla. */}
        <div className="qa-acciones">
          <Button
            size="sm"
            variant="primary"
            onClick={ejecutarServicios}
            disabled={runModal?.fase === 'running'}
            title="El servidor recorre todos los servicios GET de la API. No escribe nada y tarda alrededor de un minuto."
          >
            {runModal?.fase === 'running' ? 'Consumiendo…' : '▶ Consumir servicios'}
          </Button>
          <span className="qa-acciones-sep" aria-hidden="true" />
          <label className="qa-motor">
            <span className="qa-motor-label">Motor</span>
            <select value={engine} onChange={(e) => setEngine(e.target.value)} disabled={!ejecutable || running} title="Motor de la matriz E2E">
              <option value="lightpanda">Lightpanda (rápido)</option>
              <option value="puppeteer">Puppeteer (Chrome)</option>
              <option value="playwright">Playwright</option>
            </select>
          </label>
          <Button size="sm" variant="ghost" onClick={ejecutar} disabled={!ejecutable || running} title="Siembra los datos de prueba en el servidor, corre la matriz en la EC2 e importa el resultado.">
            {running ? 'Ejecutando…' : '▶ Preparar y correr matriz'}
          </Button>
          <Button size="sm" variant="ghost" onClick={load} disabled={loading} title="Volver a leer el último reporte">{loading ? '…' : '↻'}</Button>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 8, margin: '14px 0 12px', flexWrap: 'wrap' }}>
        {TABS.map((t) => (
          <Button key={t.id} size="sm" variant={tab === t.id ? 'primary' : 'ghost'} onClick={() => setTab(t.id)}>
            {t.icono} {t.label}
          </Button>
        ))}
      </div>

      {!ejecutable && (
        <p className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
          La matriz E2E (navegador) está apagada en esta instancia; para correrla,
          sube su reporte con <code>php artisan qa:import &lt;archivo&gt;</code>. El consumo
          de servicios sí se ejecuta desde aquí con <strong>Consumir servicios</strong>.
        </p>
      )}
      {ejecutable && (
        <p className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
          <strong>Preparar y correr matriz</strong> siembra la empresa de prueba
          (<code>botica-qa</code>), corre la matriz en el servidor e importa el
          resultado. Entra como <code>admin@qa.local</code> para reproducir los
          casos con sus datos.
        </p>
      )}

      {/* ── SALUD ────────────────────────────────────────────────────────── */}
      {tab === 'salud' && (
        loading && !snap && !servicios ? (
          <p className="muted" style={{ marginTop: 16 }}>Cargando resultados…</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14 }}>
            <div style={{ ...card, gridColumn: '1 / -1' }}>
              {/* COLUMNAS IGUALES, NO `auto-fit`. Con cuatro tarjetas y una
                  pantalla ancha, `auto-fit` las repartía en dos filas de dos y
                  cada una quedaba del ancho de media pantalla para enseñar un
                  número de dos cifras. Cinco columnas fijas que bajan a dos en
                  móvil dicen lo mismo y dejan sitio a lo que viene debajo. */}
              <div className="qa-kpi-row">
                <Kpi title="Correctos" value={resumen.ok || 0} tone="success" />
                <Kpi title="Fallas" value={resumen.falla || 0} tone={resumen.falla ? 'danger' : 'neutral'} />
                <Kpi title="Errores" value={resumen.error || 0} tone={resumen.error ? 'danger' : 'neutral'} />
                <Kpi title="Defectos conocidos" value={resumen.defecto_conocido || 0} tone={resumen.defecto_conocido ? 'warning' : 'neutral'} />
                <Kpi title="Sin escribir" value={resumen.pendiente || 0} tone={resumen.pendiente ? 'warning' : 'neutral'} />
              </div>
              {/* CUÁNDO se corrió es lo primero que se mira: un 100 % de hace
                  cinco días no dice que el sistema esté sano, dice que nadie ha
                  probado. Estaba en gris de 12,5px al pie de los KPI. */}
              <p className="qa-corrida">
                {snap
                  ? <>Última corrida: <strong>{fmt(snap.generado)}</strong> · motor {snap.motor || '—'} · {snap.base || '—'}</>
                  : 'Aún no hay una corrida de la matriz importada.'}
              </p>

              {/* LA EJECUCIÓN QUE SE ACABA DE LANZAR, DETRÁS DEL MODAL. El
                  reporte de arriba es el ÚLTIMO IMPORTADO, que no es lo mismo:
                  mientras la matriz corre siguen viéndose las cifras de la
                  anterior, y sin esta línea no hay forma de saber si lo que hay
                  en pantalla es de ahora o de hace tres días. Se queda aunque se
                  cierre el modal. */}
              {ultimaEjecucion && (
                <p className="qa-corrida qa-corrida-viva">
                  {ultimaEjecucion.fin
                    ? <>Esta ejecución: <strong>{fmt(ultimaEjecucion.inicio)}</strong> → <strong>{fmt(ultimaEjecucion.fin)}</strong>{ultimaEjecucion.motor ? ` · motor ${ultimaEjecucion.motor}` : ''}</>
                    : <>Ejecución en curso desde <strong>{fmt(ultimaEjecucion.inicio)}</strong>{ultimaEjecucion.motor ? ` · motor ${ultimaEjecucion.motor}` : ''} · {pctMatriz}%</>}
                  {matrizAbierta && matrizMinimizada && (
                    <> · <button type="button" className="qa-link" onClick={() => setMatrizMinimizada(false)}>ver el detalle</button></>
                  )}
                </p>
              )}
              {/* Una corrida sin casos no se pinta como buena. La #4 de
                  boticalima2 importó 0 ok · 0 falla · 0 pendiente y el panel la
                  enseñaba como la última: en verde, porque no había nada rojo. */}
              {snap && Number(snap.resumen?.total || 0) === 0 && (
                <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--warning)' }}>
                  ⚠️ Esa corrida <strong>no ejecutó ningún caso</strong>. No está en verde: está vacía.
                </p>
              )}
              {/* EL CONSUMO DE SERVICIOS ES OTRA CORRIDA, Y HASTA HOY NO SE VEÍA
                  AQUÍ. El 18-09-2026 el panel decía «última corrida: 17/09»
                  mientras alguien acababa de consumir 417 servicios a las 07:42
                  de ese mismo día. Las dos cosas eran ciertas —la matriz llevaba
                  sin completarse desde el 17, porque al runner lo mataron en el
                  EC2— pero leídas por separado parecía que el panel mentía.
                  El dato sale tal cual del fichero que dejó la corrida; si nunca
                  se corrió se dice, no se rellena el hueco con una fecha. */}
              {servicios?.generado ? (
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                  Servicios consumidos: {fmt(servicios.generado)}
                  {servicios.resumen ? ` · ${servicios.resumen.total} servicio(s) · ${servicios.resumen.ok} responden` : ''}
                  {Number(servicios.resumen?.falla || 0) > 0 ? ` · ${servicios.resumen.falla} fallan` : ''}
                </p>
              ) : (
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                  Servicios: aún no se han consumido en esta instancia.
                </p>
              )}
              {conFallas && (
                <div className="state-card danger" style={{ marginTop: 12 }}>
                  {/* EL TÍTULO Y LA LISTA TIENEN QUE CONTAR LO MISMO. Decía
                      «12 caso(s) con falla» y enseñaba ocho, sin avisar de los
                      otros cuatro: quien lee cuenta ocho, no encuentra los que
                      faltan y deja de fiarse del bloque entero. Ahora dice
                      cuántos enseña de cuántos, y de dónde salen las dos
                      cifras que los KPI muestran por separado. */}
                  <strong>
                    ⚠ {casosQueFallan.length} caso(s) por revisar
                    {' '}({resumen.falla || 0} {(resumen.falla || 0) === 1 ? 'falla' : 'fallas'} · {resumen.error || 0} {(resumen.error || 0) === 1 ? 'error' : 'errores'})
                  </strong>
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5 }}>
                    {casosQueFallan.slice(0, 8).map((c) => (
                      <li key={c.id}><strong>{c.id}</strong> · {c.titulo}{c.motivo ? ` — ${c.motivo}` : ''}</li>
                    ))}
                  </ul>
                  {casosQueFallan.length > 8 && (
                    <p style={{ margin: '6px 0 0', fontSize: 12.5 }}>
                      Se muestran 8 de {casosQueFallan.length}.{' '}
                      <button type="button" className="qa-link" onClick={() => { setTab('casos'); setFiltro('falla'); }}>
                        Ver los {casosQueFallan.length} en «Casos de prueba»
                      </button>
                    </p>
                  )}
                </div>
              )}

              {casosDefectoConocido.length > 0 && (
                <div className="state-card warning" style={{ marginTop: 12 }}>
                  <strong>◦ {casosDefectoConocido.length} defecto(s) conocido(s) del producto</strong>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                    Estos casos están en rojo a propósito: la prueba es correcta y el
                    producto todavía no. No cuentan como falla.
                  </p>
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5 }}>
                    {casosDefectoConocido.map((c) => (
                      <li key={c.id}><strong>{c.id}</strong> · {c.titulo}{c.motivo ? ` — ${c.motivo}` : ''}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* La rejilla ya iguala la ALTURA de las tres tarjetas; lo que
                sobraba era aire dentro de las donas, que quedaban pegadas
                arriba con media tarjeta en blanco debajo. */}
            <div style={card} className="qa-card-chart">
              <DonutChart title="Matriz de pruebas" segments={donaE2e} centerLabel="casos" emptyText="Sin corrida de la matriz importada." />
            </div>

            <div style={card} className="qa-card-chart">
              <DonutChart title="Consumo de servicios (API)" segments={donaServ} centerLabel="servicios" emptyText="Aún no se han consumido los servicios." />
            </div>

            <div style={card}>
              <strong style={{ fontSize: 14 }}>⚡ Salud y error</strong>
              <p className="muted" style={{ margin: '2px 0 10px', fontSize: 11.5 }}>
                Salud = pasan ÷ los que corrieron · Error = fallas ÷ total. Verde: salud ≥ 98 % (error ≤ 2 %).
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, justifyItems: 'center' }}>
                <RadialGauge value={saludE2e} label="Salud matriz" sublabel={`${okE2e} / ${okE2e + malE2e}`} color="var(--success)" />
                <RadialGauge value={saludServ} label="Salud APIs" sublabel={`${okServ} / ${okServ + malServ}`} color="var(--success)" />
                <RadialGauge value={ratioE2e} label="Error matriz" sublabel={`${malE2e} / ${totalE2e}`} color={tonoRatio(ratioE2e)} />
                <RadialGauge value={ratioServ} label="Error APIs" sublabel={`${malServ} / ${totalServ}`} color={tonoRatio(ratioServ)} />
              </div>
            </div>

            <div style={{ ...card, gridColumn: '1 / -1' }}>
              <BarChart
                title="Salud a través del tiempo"
                data={seriesTiempo}
                series={[{ key: 'Correctos', label: 'Correctos' }, { key: 'Fallas y errores', label: 'Fallas y errores' }]}
                colors={['var(--viz-3)', 'var(--viz-2)']}
                valueFormat={(v) => String(v)}
                emptyText="Aún no hay histórico: cada corrida importada añade un punto."
              />
            </div>
          </div>
        )
      )}

      {/* ─ APIs ──────────────────────────────────────────────────────────── */}
      {tab === 'apis' && (
        <>
          <div style={{ ...card, marginBottom: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>⏱ Consumo automático</strong>
              <span className="muted" style={{ fontSize: 11.5 }}>
                {cfg?.ultima_corrida
                  ? `Última: ${fmt(cfg.ultima_corrida)}`
                  : 'Nunca se ha corrido automáticamente.'}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
                <input type="checkbox" checked={autoCfg} onChange={(e) => setAutoCfg(e.target.checked)} /> Automático
              </label>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
                cada
                <input type="number" min="5" max="1440" step="5" value={minCfg} onChange={(e) => setMinCfg(e.target.value)} style={{ width: 90 }} />
                minutos
              </label>
              <Button size="sm" variant="primary" onClick={guardarCfg} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
            </div>
            <p className="muted" style={{ margin: '6px 0 0', fontSize: 11.5 }}>
              El servidor lo corre solo (revisa cada minuto) cuando se cumple el intervalo. Recarga con ↻ para ver el último reporte.
            </p>
          </div>
          {barraFiltros}
          <div style={{ maxHeight: '64vh', overflowY: 'auto', paddingRight: 6 }}>
            {!servicios ? (
              <div className="state-card info">
                <strong>Aún no se ha consumido ningún servicio.</strong>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                  Pulsa <strong>Consumir servicios</strong> y el servidor recorre todos los
                  servicios GET de la API. No escribe nada y tarda alrededor de un minuto.
                </p>
                <div style={{ marginTop: 10 }}>
                  <Button size="sm" variant="primary" onClick={ejecutarServicios} disabled={runModal?.fase === 'running'}>
                    {runModal?.fase === 'running' ? 'Consumiendo…' : '▶ Consumir servicios'}
                  </Button>
                </div>
              </div>
            ) : servicios.ok === false ? (
              <div className="state-card danger">
                <strong>No se pudo consumir.</strong>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>{servicios.motivo || 'Motivo desconocido.'}</p>
              </div>
            ) : (
              <>
                <p className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
                  {servResumen.total || 0} servicios · {servicios.http?.['2xx'] || 0} 2xx · {servicios.http?.['3xx'] || 0} 3xx · {servicios.http?.['4xx'] || 0} 4xx · {servicios.http?.['5xx'] || 0} 5xx
                  {servicios.empresa?.slug ? ` · empresa ${servicios.empresa.slug}` : ''}
                  {servicios.generado ? ` · ${fmt(servicios.generado)}` : ''}
                </p>
                {servModulos.map((m) => renderModulo(m, 'serv'))}
              </>
            )}
          </div>
        </>
      )}

      {/* ── CASOS ─────────────────────────────────────────────────────────── */}
      {tab === 'casos' && (
        <>
          {barraFiltros}
          <div style={{ maxHeight: '64vh', overflowY: 'auto', paddingRight: 6 }}>
            {loading && !snap ? (
              <p className="muted" style={{ marginTop: 16 }}>Cargando resultados…</p>
            ) : !snap ? (
              <div className="state-card info">
                <strong>Aún no hay corridas registradas.</strong>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                  Corre la matriz y este panel mostrará el resultado por módulo.
                </p>
              </div>
            ) : (
              <>
                <p className="muted" style={{ fontSize: 12.5, margin: '0 0 10px' }}>
                  Última corrida: {fmt(snap.generado)} · motor {snap.motor || '—'} · {snap.base || '—'} · host {snap.host || '—'}
                </p>
                {modulos.map((m) => renderModulo(m, 'e2e'))}
              </>
            )}
          </div>
        </>
      )}

      {/* EL HISTÓRICO SE VE SIEMPRE QUE HAYA ALGO QUE VER.
          Estaba condicionado a `hist.length > 1` Y a estar en la pestaña
          «salud»: con una sola corrida importada no aparecía, y desde cualquier
          otra pestaña tampoco. El 18-09-2026 alguien preguntó por qué no veía
          sus corridas teniendo cuatro guardadas — estaban ahí, detrás de una
          pestaña y de un plegable. */}
      {hist.length > 0 && (
        <details style={{ marginTop: 10 }} open={hist.length <= 5}>
          <summary style={{ cursor: 'pointer' }} className="muted">Histórico de corridas ({hist.length})</summary>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12 }}>
            {hist.map((h) => {
              // Una corrida de CERO casos no es una corrida en verde: es una que
              // no ejecutó nada. El panel la enseñaba igual que las demás y como
              // era la más reciente se convertía en «la última», tapando una de
              // 36 de 48 del mismo día. Se dice lo que es.
              const total = Number(h.resumen?.total || 0);
              return (
                <li key={h.id}>
                  #{h.id} · {fmt(h.generado)} · {h.motor || '—'} ·{' '}
                  {total === 0
                    ? <strong style={{ color: 'var(--warning, #b45309)' }}>no ejecutó ningún caso</strong>
                    : <>{h.resumen?.ok || 0} ok · {h.resumen?.falla || 0} fallan de {total}</>}
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {runModal && (
        <Modal
          open
          title="Consumo de servicios"
          width="xl"
          onClose={cerrarModal}
          footer={(
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, width: '100%', flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: 11.5 }}>
                La mayoría son lecturas GET; los que dicen POST o DELETE se ejecutan y deshacen dentro de una transacción propia — la columna Método dice cuál es cuál.
              </span>
              <Button size="sm" onClick={cerrarModal}>Cerrar</Button>
            </div>
          )}
        >
          {runModal.fase === 'running' && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <strong style={{ fontSize: 13.5 }}>Ejecutando…</strong>
                <span className="muted" style={{ fontSize: 12.5 }}>
                  <strong style={{ color: 'var(--text)' }}>{Math.round(runModal.pct * 100)}%</strong> · {runModal.hechos}/{runModal.total || '…'}
                </span>
              </div>
              <div style={{ height: 8, borderRadius: 999, background: 'var(--line)', overflow: 'hidden', margin: '8px 0' }}>
                <div style={{ width: `${Math.round(runModal.pct * 100)}%`, height: '100%', background: 'var(--primary)', transition: 'width .3s ease' }} />
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Badge type="success">{runModal.ok} ok</Badge>
                {runModal.error > 0 && <Badge type="danger">{runModal.error} con error</Badge>}
                {runModal.pendiente > 0 && <Badge type="warning">{runModal.pendiente} pendientes</Badge>}
              </div>
              {runModal.actual && (
                <p className="muted" style={{ fontSize: 11.5, margin: '8px 0 0', fontFamily: 'ui-monospace, Menlo, monospace' }}>{runModal.actual}</p>
              )}
              <p className="muted" style={{ fontSize: 12, margin: '10px 0 0' }}>
                Tarda alrededor de un minuto. Puedes cerrar: la corrida sigue en el servidor.
              </p>
            </div>
          )}

          {runModal.fase === 'done' && (
            <div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
                <Badge type="success">{runModal.ok} ok</Badge>
                <Badge type={runModal.error ? 'danger' : 'neutral'}>{runModal.error} con error</Badge>
                <Badge type="warning">{runModal.pendiente} pendientes</Badge>
                <span className="muted" style={{ fontSize: 12 }}>de {runModal.total} servicios</span>
              </div>
              {filasServicios.length
                ? <DataTable
                    movil={{ tituloCol: 'servicio', subCol: 'motivo', valorCol: 'ms', valorEtiqueta: 'ms', bordeCol: 'resultado' }} rows={filasServicios} columns={COLS_SERVICIOS} pageSize={10} />
                : <div className="state-card info"><strong>La corrida terminó sin resultados.</strong></div>}
            </div>
          )}

          {runModal.fase === 'error' && (
            <div className="state-card danger">
              <strong>No se pudo ejecutar el consumo.</strong>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>{runModal.errorMsg}</p>
              <div style={{ marginTop: 10 }}>
                <Button size="sm" variant="primary" onClick={ejecutarServicios}>Reintentar</Button>
              </div>
            </div>
          )}
        </Modal>
      )}

      {/* Píldora del minimizado: el avance sigue a la vista sin tapar la
          pantalla. Se pulsa y vuelve el modal. */}
      {matriz && matrizAbierta && matrizMinimizada && (
        <button type="button" className="qa-minipanel" onClick={() => setMatrizMinimizada(false)}>
          <span className="qa-minipanel-aro" aria-hidden="true">
            <span className="qa-minipanel-relleno" style={{ width: `${pctMatriz}%` }} />
          </span>
          <span className="qa-minipanel-txt">
            <strong>{pctMatriz}%</strong>
            <span className="muted"> · {matriz.fase === 'done' ? 'terminada' : matriz.fase === 'error' ? 'con problemas' : 'matriz en curso'}</span>
          </span>
        </button>
      )}

      {matriz && matrizAbierta && !matrizMinimizada && (
        <Modal
          open
          title="Matriz de pruebas en el servidor"
          width="xl"
          onClose={() => setMatrizAbierta(false)}
          footer={(
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, width: '100%', flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: 11.5 }}>
                Corre en el servidor: puedes cerrar y seguirá.
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                {/* MINIMIZAR NO ES CERRAR: la corrida sigue y su avance queda en
                    una píldora, para poder leer los resultados de la corrida
                    anterior mientras esta trabaja. */}
                <Button size="sm" onClick={() => setMatrizMinimizada(true)}>— Minimizar</Button>
                <Button size="sm" onClick={() => setMatrizAbierta(false)}>Cerrar</Button>
                {(matriz.fase === 'done' || matriz.fase === 'error') && (
                  <Button size="sm" variant="primary" onClick={() => { setMatrizAbierta(false); load(); }}>Ver resultados</Button>
                )}
              </div>
            </div>
          )}
        >
          {/* LA CIFRA PRIMERO. El avance estaba escondido en una línea de texto
              bajo los pasos y sólo aparecía en dos de las fases; lo que se
              quiere saber al abrir esto es «cuánto falta», así que va arriba,
              grande, y se queda durante toda la corrida. */}
          <div className="qa-run-cabecera">
            <div className="qa-run-cifra">
              <strong>{pctMatriz}</strong><span>%</span>
            </div>
            <div className="qa-run-datos">
              <div className="qa-run-barra">
                <div
                  className={`qa-run-relleno${matriz.fase === 'error' ? ' es-error' : ''}${enCurso ? ' es-viva' : ''}`}
                  style={{ width: `${pctMatriz}%` }}
                />
              </div>
              <p className="qa-run-linea">
                {/* EL TEXTO TIENE QUE CUADRAR CON LA CIFRA. Una corrida
                    terminada enseña 100 % y no trae detalle de casos: decía
                    «100 % · Preparando…», que es decir dos cosas contrarias a la
                    vez. */}
                {matriz.progreso?.total
                  ? <><strong>{matriz.progreso.hechos}</strong> de <strong>{matriz.progreso.total}</strong> casos</>
                  : (
                    <span className="muted">
                      {matriz.fase === 'done' ? 'Corrida terminada.'
                        : matriz.fase === 'error' ? 'La corrida terminó con problemas.'
                        : matriz.fase === 'encolado' ? 'En cola: el vigilante la toma en menos de un minuto.'
                        : matriz.fase === 'seed' ? 'Sembrando los datos de prueba…'
                        : 'Preparando…'}
                    </span>
                  )}
                {ultimaEjecucion?.inicio && <span className="muted"> · desde {fmtCorto(ultimaEjecucion.inicio)}</span>}
              </p>
              {matriz.progreso?.total > 0 && (
                <div className="qa-run-marcas">
                  <Badge type="success">{matriz.progreso.ok || 0} ok</Badge>
                  {matriz.progreso.falla > 0 && <Badge type="danger">{matriz.progreso.falla} fallan</Badge>}
                  {matriz.progreso.error > 0 && <Badge type="danger">{matriz.progreso.error} error</Badge>}
                  {matriz.progreso.no_ejecutado > 0 && <Badge type="neutral">{matriz.progreso.no_ejecutado} sin ejecutar</Badge>}
                </div>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {(() => {
              const idx = PASOS_MATRIZ.findIndex((p) => p.id === matriz.fase);
              const fin = matriz.fase === 'done';
              const roto = matriz.fase === 'error';
              return PASOS_MATRIZ.map((p, i) => {
                const hecho = fin || (idx >= 0 && i < idx);
                const activo = !fin && !roto && i === idx;
                const falla = roto && i === idx;
                const icono = falla ? '✗' : hecho ? '✓' : activo ? '⏳' : '•';
                const color = falla ? 'var(--danger)' : hecho ? 'var(--success)' : activo ? 'var(--primary)' : 'inherit';
                return (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, opacity: hecho || activo || falla ? 1 : 0.55 }}>
                    <span style={{ color, width: 16 }}>{icono}</span>
                    <span>{p.label}</span>
                  </div>
                );
              });
            })()}
          </div>

          {matriz.detalle && (
            <p className="muted" style={{ fontSize: 12, margin: '10px 0 0' }}>{matriz.detalle}</p>
          )}

          {matriz.fase === 'done' && matriz.resumen && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
              <Badge type="success">{matriz.resumen.ok || 0} ok</Badge>
              {matriz.resumen.falla > 0 && <Badge type="danger">{matriz.resumen.falla} fallan</Badge>}
              {matriz.resumen.error > 0 && <Badge type="danger">{matriz.resumen.error} errores</Badge>}
              {matriz.resumen.pendiente > 0 && <Badge type="warning">{matriz.resumen.pendiente} pendientes</Badge>}
            </div>
          )}

          {hist.length > 0 && (
            <details style={{ marginTop: 14 }} open={hist.length <= 5}>
              <summary className="muted" style={{ cursor: 'pointer' }}>Histórico de corridas ({hist.length})</summary>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12 }}>
                {hist.slice(0, 12).map((h) => {
                  const t = Number(h.resumen?.total || 0);
                  return (
                    <li key={h.id}>
                      #{h.id} · {fmt(h.generado)} · {h.motor || '—'} ·{' '}
                      {t === 0
                        ? <strong style={{ color: 'var(--warning, #b45309)' }}>no ejecutó ningún caso</strong>
                        : <>{h.resumen?.ok || 0} ok · {h.resumen?.falla || 0} fallan de {t}</>}
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
        </Modal>
      )}

      {play && <QaPlayback caso={play} onClose={() => setPlay(null)} />}
    </section>
  );
}