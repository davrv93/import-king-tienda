// ═══════════════════════════════════════════════════════════════════════════
// «Motor Go frente a PHP» — Configuración › ⚙ Motor, debajo del interruptor.
//
// Para qué existe: para que la decisión de dejar encendido el motor nuevo —o
// de apagarlo— se tome mirando números y no sensaciones. Vive pegada al
// interruptor a propósito: quien está a punto de tocarlo es justo quien
// necesita esto delante.
//
// ── LA REGLA QUE GOBIERNA ESTE FICHERO ────────────────────────────────────
// Un cero no es un dato.
//
// Si una cifra todavía no se puede calcular, esta pantalla lo dice con
// palabras. Nunca pinta 0. «Ventas por Go: 0» se lee como «el motor nuevo no
// vendió» cuando lo cierto es «nadie sabe todavía quién vendió qué», y las dos
// frases llevan a decisiones opuestas. Toda la lógica de esa decisión está en
// `core/motorContrato.js`, en un solo sitio.
//
// ── GLOBAL CONTRA LOCAL, Y NUNCA MEZCLADOS ────────────────────────────────
// Hay dos mediciones y NO valen lo mismo:
//
//   GLOBAL  · lo que le pasa a TODA la botica. Ventas: la columna `sales.motor`,
//             que escriben los dos motores. Peticiones: los contadores del pod,
//             que ve todo lo que se le enruta venga del cajero que venga.
//   LOCAL   · la sonda de este navegador (core/motorSonda.js). Mide una pestaña.
//
// La local NO se presenta nunca como si fuera global, ni se suma a la otra. Se
// usa sólo cuando la global no está disponible, y entonces la pantalla lo dice
// en la cara. Una medición que parece de toda la botica y es de una pestaña es
// peor que no medir: lleva a decidir con una muestra que no representa nada.
//
// ── LA SEGUNDA REGLA ──────────────────────────────────────────────────────
// Esta pantalla comparte pestaña con el botón de apagar el motor. Por eso:
//   · va envuelta en su propio límite de error — si revienta, se pinta un
//     aviso y el interruptor de arriba sigue ahí;
//   · cada bloque pide sus datos por separado y falla por separado: que el
//     registro de peticiones no conteste no puede borrar el bloque de ventas,
//     ni al revés;
//   · no hace ninguna llamada de la que dependa el interruptor.
// ═══════════════════════════════════════════════════════════════════════════
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, money, useDialog } from '../core/shared.jsx';
import {
  MARCA, ETIQUETA_MOTOR, COLOR_MOTOR,
  hayMarcaEnRespuesta, wilson, compararRatios, pct, pp,
  estadoDeCorreccion,
} from '../core/motorContrato.js';
import {
  leerSonda, sondaActiva, activarSonda, borrarMediciones, instalarSonda,
} from '../core/motorSonda.js';
import '../styles/motor-comparativa.css';

// Las dos rutas del backend. Las dos son GLOBALES.
const RUTA_VENTAS = '/reports/motor/ventas';
const RUTA_PETICIONES = '/reports/motor/peticiones';

// Por debajo de esto, una diferencia de ratio no se interpreta: se avisa de
// que la muestra es corta. 30 es el suelo clásico; para el bloque de ventas
// se exige más (ver AVISO_MUESTRA_VENTAS) porque ahí cada unidad pesa mucho.
const MIN_MUESTRA = 30;
const MIN_MUESTRA_VENTAS = 200;

const hoyISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const n0 = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('es-PE') : '—');

/* Un 404 aquí no es una avería: es que la ruta todavía no está montada. Se
   distingue a propósito, porque manda a preguntar a sitios distintos — a quien
   despliega el backend, o a quien mira por qué se cayó algo que sí existía. */
const fmtForma = (v, formato) => {
  if (v == null) return <span className="muted">—</span>;
  if (formato === 'moneda') return money(v);
  if (formato === 'pct') return pct(v, 1);
  return String(v).replace('.', ',');
};

const esRutaAusente = (msg) => /404|not found|no encontrad/i.test(String(msg || ''));

/* ── Barra con el intervalo de confianza ──────────────────────────────────
   Un punto y una banda. La banda es el margen; el punto, el ratio medido.
   Se dibuja sobre una escala que SIEMPRE se rotula, porque estas barras viven
   recortadas (nadie quiere ver el 0-100 % cuando todo pasa entre el 95 y el
   100) y una escala recortada sin rótulo exagera cualquier diferencia. */
function BarraRatio({ etiqueta, w, color, min, max }) {
  if (!w) {
    return (
      <div className="mc-whisk">
        <span>{etiqueta}</span>
        <span className="mc-track" />
        <span className="muted">sin intentos</span>
      </div>
    );
  }
  const rango = Math.max(1e-9, max - min);
  const x = (v) => Math.max(0, Math.min(100, ((v - min) / rango) * 100));
  return (
    <div className="mc-whisk">
      <span>{etiqueta}</span>
      <span className="mc-track">
        <i className="mc-band" style={{ left: `${x(w.bajo)}%`, width: `${Math.max(0.8, x(w.alto) - x(w.bajo))}%`, background: color }} />
        <i className="mc-dot" style={{ left: `${x(w.p)}%`, background: color }} />
      </span>
      <span>
        {pct(w.p)}{' '}
        <span className="muted" style={{ fontSize: 10.5 }}>
          {`${pp((w.bajo - w.p) * 100, 1)} / ${pp((w.alto - w.p) * 100, 1)}`}
        </span>
      </span>
    </div>
  );
}

/* ── Columnas agrupadas por hora ──────────────────────────────────────────
   No se reutiliza components/charts/BarChart.jsx a propósito: aquel arranca
   la escala en 0, y aquí todo el interés vive entre el 92 % y el 100 % — con
   base 0 las doce horas salen iguales y el bajón no se ve. A cambio, la
   escala recortada se rotula en el eje y en el pie, y las horas con muestra
   corta salen atenuadas y con su n encima, que es lo que impide leer un
   92 % sacado de seis peticiones como si fuera una avería. */
function RatioPorHora({ horas }) {
  const [hover, setHover] = useState(null);
  const filas = asArray(horas);
  if (!filas.length) return <p className="muted" style={{ fontSize: 12.5, margin: '8px 0' }}>Sin peticiones en la franja.</p>;

  const ratios = filas.flatMap((f) => [f.go?.ratio, f.php?.ratio]).filter((v) => Number.isFinite(v));
  const piso = Math.min(0.95, Math.floor(Math.min(1, ...ratios, 1) * 20) / 20);
  const W = 780, H = 232, PL = 46, PR = 12, PT = 26, PB = 56;
  const plotH = H - PT - PB, plotW = W - PL - PR;
  const grupo = plotW / filas.length;
  const barra = Math.min(13, Math.max(5, (grupo * 0.64) / 2));
  const y = (r) => PT + plotH - ((Math.max(piso, Math.min(1, r)) - piso) / (1 - piso)) * plotH;
  const ticks = [1, piso + (1 - piso) * 0.75, piso + (1 - piso) * 0.5, piso];

  return (
    <div className="viz-root" onMouseLeave={() => setHover(null)}>
      <div className="viz-head">
        <strong className="viz-title">Ratio de éxito por hora</strong>
        <div className="viz-legend">
          <span><i style={{ background: COLOR_MOTOR.go }} />Go</span>
          <span><i style={{ background: COLOR_MOTOR.php }} />PHP</span>
        </div>
      </div>
      <div className="viz-scroll">
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ width: '100%', height: 'auto' }} role="img" aria-label="Ratio de éxito por hora de cada motor">
          {ticks.map((t) => (
            <g key={t}>
              <line className="viz-grid" x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} />
              <text className="viz-axis" x={PL - 6} y={y(t) + 3} textAnchor="end">{pct(t, 1)}</text>
            </g>
          ))}
          {filas.map((f, i) => {
            const base = PL + i * grupo + (grupo - (barra * 2 + 2)) / 2;
            const corta = (f.go?.intentos || 0) > 0 && (f.go?.intentos || 0) < MIN_MUESTRA;
            return ['go', 'php'].map((m, j) => {
              const d = f[m];
              if (!d || !d.intentos) return null;
              const yy = y(d.ratio), alto = Math.max(1, PT + plotH - yy);
              const x = base + j * (barra + 2);
              const activo = hover && hover.i === i && hover.m === m;
              return (
                <g key={`${i}-${m}`} onMouseEnter={() => setHover({ i, m })}>
                  <rect x={x - 1} y={PT} width={barra + 2} height={plotH} fill="transparent" />
                  <rect x={x} y={yy} width={barra} height={alto} rx={Math.min(4, barra / 2)}
                    fill={COLOR_MOTOR[m]}
                    opacity={m === 'go' && corta ? 0.42 : (hover && !activo ? 0.55 : 1)} />
                  {m === 'go' && corta && <text className="viz-axis" x={x + barra / 2} y={yy - 4} textAnchor="middle">n={d.intentos}</text>}
                  <title>{`${f.hora} · ${ETIQUETA_MOTOR[m]}: ${pct(d.ratio)} (${n0(d.exitos)}/${n0(d.intentos)})`}</title>
                </g>
              );
            });
          })}
          <line className="viz-baseline" x1={PL} x2={W - PR} y1={PT + plotH} y2={PT + plotH} />
          {filas.map((f, i) => (
            <text key={f.hora} className="viz-axis" x={PL + i * grupo + grupo / 2} y={PT + plotH + 15} textAnchor="middle">{f.hora}</text>
          ))}
          <text className="viz-axis" x={PL} y={H - 24}>
            Eje recortado a {pct(piso, 0)}–100 %. Las horas con menos de {MIN_MUESTRA} peticiones a Go salen atenuadas y con su n.
          </text>
        </svg>
        {hover && filas[hover.i] && (
          <div className="viz-tooltip" role="status">
            <strong>{filas[hover.i].hora}</strong>
            {['go', 'php'].map((m) => filas[hover.i][m] && (
              <span key={m} className={hover.m === m ? 'on' : ''}>
                <i style={{ background: COLOR_MOTOR[m] }} />{ETIQUETA_MOTOR[m]}:{' '}
                <b>{pct(filas[hover.i][m].ratio)}</b>{' '}
                <span className="muted">({n0(filas[hover.i][m].exitos)}/{n0(filas[hover.i][m].intentos)})</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Veredicto de una comparación ────────────────────────────────────────── */
function Veredicto({ cmp, minimo, contexto }) {
  if (cmp.veredicto === 'sin_datos') {
    return (
      <div className="state-card" style={{ marginTop: 12 }}>
        <strong>Todavía no hay con qué comparar</strong>
        <p>Uno de los dos motores no recibió ni un intento en esta franja. Amplía las horas o espera a que haya tráfico.</p>
      </div>
    );
  }
  if (cmp.veredicto === 'muestra_corta') {
    return (
      <div className="state-card warning" style={{ marginTop: 12 }}>
        <strong>No concluyente — la muestra de Go es corta</strong>
        <p>
          Go sale {pp(cmp.diferencia_pp)} respecto a PHP, pero su margen va de {pct(cmp.a.bajo)} a {pct(cmp.a.alto)}:
          esa diferencia todavía cabe dentro del azar. Hacen falta al menos <b>{minimo}</b> {contexto} por Go
          antes de leer este número como un veredicto.
        </p>
      </div>
    );
  }
  if (cmp.veredicto === 'go_peor') {
    return (
      <div className="state-card danger" style={{ marginTop: 12 }}>
        <strong>Go va {pp(Math.abs(cmp.diferencia_pp)).replace('+', '')} por debajo, y la diferencia se sostiene</strong>
        <p>
          Los dos márgenes del 95 % no se tocan (Go llega hasta {pct(cmp.a.alto)}; PHP empieza en {pct(cmp.b.bajo)}).
          Con estas muestras no es azar: hay algo que mirar. Empieza por la tabla de fallos.
        </p>
      </div>
    );
  }
  if (cmp.veredicto === 'go_mejor') {
    return (
      <div className="state-card success" style={{ marginTop: 12 }}>
        <strong>Go va {pp(cmp.diferencia_pp).replace('+', '')} por encima</strong>
        <p>Los márgenes no se solapan. Sigue mirando el resto de la pantalla antes de dar nada por bueno.</p>
      </div>
    );
  }
  return (
    <div className="state-card" style={{ marginTop: 12 }}>
      <strong>No concluyente — los márgenes se solapan</strong>
      <p>
        La diferencia es de {pp(cmp.diferencia_pp)}, pero los intervalos del 95 % se pisan
        ({pct(cmp.a.bajo)}–{pct(cmp.a.alto)} contra {pct(cmp.b.bajo)}–{pct(cmp.b.alto)}).
        Eso no demuestra que sean iguales: demuestra que con estos datos no se puede decidir.
      </p>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   BLOQUE 1 · PETICIONES
   ═══════════════════════════════════════════════════════════════════════════ */
function TablaHoras({ horas }) {
  const filas = asArray(horas).filter((f) => f.go || f.php);
  if (!filas.length) return null;
  return (
    <>
      <div className="mc-tabla-wrap" style={{ marginTop: 12 }}>
        <table className="std-table mc-tabla">
          <thead><tr>
            <th>Hora</th>
            <th className="r">Go: enrut.</th><th className="r">Go: 2xx</th><th className="r">Go: ratio</th>
            <th className="r">Rebotes</th>
            <th className="r">PHP: pet.</th><th className="r">PHP: 2xx</th><th className="r">PHP: ratio</th>
          </tr></thead>
          <tbody>
            {filas.map((f) => (
              <tr key={f.hora}>
                <td>{f.hora}:00</td>
                <td className="r">{f.go ? n0(f.go.intentos) : '—'}</td>
                <td className="r">{f.go ? n0(f.go.exitos) : '—'}</td>
                <td className="r">{f.go ? <strong>{pct(f.go.ratio)}</strong> : '—'}</td>
                <td className="r">{f.go ? n0(f.go.intentos - f.go.exitos) : '—'}</td>
                <td className="r">{f.php ? n0(f.php.intentos) : '—'}</td>
                <td className="r">{f.php ? n0(f.php.exitos) : '—'}</td>
                <td className="r">{f.php ? pct(f.php.ratio) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Los denominadores, hora por hora. Están aquí porque un ratio sin su
          denominador no se puede auditar: un 95 % sacado de 22 peticiones y
          otro sacado de 1 200 no significan lo mismo. */}
      <p className="mc-nota">
        Los denominadores, hora por hora. Un ratio sin su denominador no se puede auditar: el mismo
        porcentaje sacado de 22 peticiones o de 1 200 no quiere decir lo mismo.
      </p>
    </>
  );
}

function BloquePeticiones({ datos, error, alcance, motivoGlobal }) {
  const cmp = useMemo(() => compararRatios(datos?.total?.go, datos?.total?.php, MIN_MUESTRA), [datos]);
  const go = datos?.total?.go, php = datos?.total?.php;
  const wGo = wilson(go?.exitos, go?.intentos), wPhp = wilson(php?.exitos, php?.intentos);
  const piso = Math.min(wGo?.bajo ?? 1, wPhp?.bajo ?? 1, 0.99) - 0.005;

  return (
    <section className="panel" style={{ marginTop: 12 }}>
      <div className="mc-tit">
        <div>
          <h3>1 · ¿Aguanta el motor? — peticiones atendidas</h3>
          <p className="mc-sub">
            Qué motor contestó cada petición y con qué código. Mide si el motor nuevo se sostiene, no si
            vende bien.
          </p>
        </div>
        <Badge type={alcance === 'global' ? 'success' : alcance === 'local' ? 'warning' : 'neutral'}>
          {alcance === 'global' ? 'medición global' : alcance === 'local' ? 'sólo este navegador' : 'sin medición'}
        </Badge>
      </div>

      {/* LA FRESCURA VA ANTES QUE LOS NÚMEROS.
          Un recolector muerto deja los ficheros del día donde estaban, así que
          la pantalla pintaría una gráfica de hace horas como si fuera de ahora.
          «No pasa nada» y «no me estoy enterando» no se parecen. */}
      {alcance === 'global' && datos?.frescura && !datos.frescura.vigente && (
        <div className="state-card danger" style={{ marginTop: 4 }}>
          <strong>⚠ La medición está parada: lo de abajo puede estar viejo</strong>
          <p>
            {datos.frescura.hace_minutos != null
              ? <>El recolector no da señales desde hace <b>{n0(datos.frescura.hace_minutos)} minutos</b>.</>
              : <>El recolector no ha dejado ningún latido.</>}
            {datos.frescura.error ? <> Último error: <code>{datos.frescura.error}</code>.</> : null}
          </p>
          <p className="mc-nota">{datos.frescura.motivo}</p>
        </div>
      )}

      {alcance === 'global' && datos?.frescura?.vigente && (
        <p className="mc-nota" style={{ marginTop: 2 }}>
          Medición al día: última pasada del recolector hace{' '}
          <b>{datos.frescura.hace_minutos === 0 ? 'menos de un minuto' : `${n0(datos.frescura.hace_minutos)} min`}</b>
          {datos.frescura.reinicio ? <> · aviso: {datos.frescura.reinicio}</> : null}.
        </p>
      )}

      {/* EL ALCANCE VA DELANTE DE CUALQUIER CIFRA.
          Una medición de una pestaña presentada como si fuera de la botica
          entera es peor que no medir: lleva a decidir con una muestra que no
          representa a nadie más que al administrador que está mirando. */}
      {alcance === 'local' && (
        <div className="state-card warning" style={{ marginTop: 4 }}>
          <strong>⚠ Esto NO es la botica entera: es sólo este navegador</strong>
          <p>
            La medición global no está disponible ({motivoGlobal || 'sin motivo'}), así que lo de abajo
            sale de la sonda de esta pestaña. Sirve para hacerse una idea, <b>no para decidir</b>: no ve lo
            que les pasa a los demás cajeros, y un administrador no usa la aplicación como ellos.
          </p>
        </div>
      )}

      {alcance === null && (
        <div className="state-card">
          <strong>No hay ninguna medición de peticiones</strong>
          <p>{motivoGlobal || 'La medición global no está disponible y la sonda local está apagada.'}</p>
          <p>
            No se enseñan ceros: un 0 diría «no hubo peticiones», y lo cierto es que no hay con qué
            contarlas. El bloque de ventas de abajo es independiente y sí es global.
          </p>
        </div>
      )}

      {alcance === 'local' && error === 'apagada' && (
        <div className="state-card">
          <strong>La medición está apagada</strong>
          <p>
            La sonda no se enciende sola: mide en este navegador y sólo cuando un administrador lo pide.
            Enciéndela desde la barra de arriba, usa la aplicación con normalidad un rato, y vuelve.
          </p>
          <p>El bloque de ventas de abajo no depende de la sonda y se pinta igual.</p>
        </div>
      )}

      {error && error !== 'apagada' && error !== 'sin-datos' && (
        <div className="state-card danger">
          <strong>No se pudo leer lo medido</strong>
          <p>{error}</p>
          <p>El bloque de ventas de abajo no depende de la sonda y se pinta igual.</p>
        </div>
      )}

      {alcance === 'local' && error === 'sin-datos' && (
        <div className="state-card">
          <strong>Todavía no hay nada medido en esta franja</strong>
          <p>
            La sonda está encendida pero no ha visto ninguna petición entre esas horas — puede que la
            acabes de encender, o que la franja sea de antes. No se enseña un cero porque no lo es:
            es que no hay medida.
          </p>
        </div>
      )}

      {/* EL ESTADO QUE MÁS IMPORTA HOY: hay tráfico, pero NINGUNA respuesta
          trajo la cabecera del interruptor. Eso no es «Go falló todas»: es que
          el interruptor no está aplicado en el borde y nada se le enruta. */}
      {datos && !datos.respuestas_con_cabecera && (
        <div className="state-card danger">
          <strong>Ninguna petición ha ido al motor Go</strong>
          <p>
            De las <b>{n0(datos.total?.peticiones)}</b> respuestas observadas en esta franja,
            <b> 0</b> traían la cabecera <code>X-Pjg-Motor</code>. Esa cabecera la pone el bloque del
            interruptor, así que su ausencia total significa que no está aplicado: el pod puede estar
            levantado, pero no le llega nada.
          </p>
          <p>
            Por eso abajo verás una <b>raya</b> y no un cero en las casillas de Go. Un 0 diría «Go falló
            todas»; la raya dice «a Go no se le pidió ninguna». Son situaciones opuestas.
          </p>
        </div>
      )}

      {datos && (
        <>
          <div className="agenda-reporte-kpis" style={{ marginTop: 10 }}>
            <div className="agenda-kpi">
              <span>Peticiones en la franja</span><strong>{n0(datos.total?.peticiones)}</strong>
              <small className="muted">{n0(datos.total?.por_hora)} / hora</small>
            </div>
            <div className="agenda-kpi mc-go">
              <span>Enrutadas al motor Go</span>
              <strong style={go?.intentos ? undefined : { color: 'var(--muted-2)' }}>{go?.intentos ? n0(go.intentos) : '—'}</strong>
              <small className="muted">{go?.intentos ? `${pct(datos.total?.cuota_go, 1)} del tráfico` : 'sin una sola respuesta'}</small>
            </div>
            <div className="agenda-kpi mc-php">
              <span>Directas a PHP</span><strong>{n0(php?.intentos)}</strong>
              <small className="muted">{pct(datos.total?.cuota_php, 1)}</small>
            </div>
            <div className={`agenda-kpi${datos.total?.respaldo ? ' mc-huerfanas' : ''}`}>
              <span>Rebotó a PHP de respaldo</span>
              <strong style={go?.intentos ? undefined : { color: 'var(--muted-2)' }}>{go?.intentos ? n0(datos.total?.respaldo) : '—'}</strong>
              <small className="muted">
                {go?.intentos
                  ? `${pct(datos.total?.cuota_respaldo, 1)} de lo enrutado a Go`
                  : 'no hay rama que rebotar'}
              </small>
            </div>
            <div className="agenda-kpi">
              <span>Lo que vio el cajero</span><strong>{pct(datos.total?.visto_por_el_usuario, 1)}</strong>
              <small className="muted">{datos.total?.respaldo ? 'el respaldo tapó los rebotes' : 'sin respaldo de por medio'}</small>
            </div>
          </div>

          {/* El número que de verdad decide. Un rebote es un fallo de Go que
              el cajero no vio porque PHP lo rescató: por eso «no ha habido
              quejas» no prueba que el motor funcione. */}
          {datos.total?.respaldo > 0 && (
            <div className="state-card danger" style={{ marginTop: 12 }}>
              <strong>Go falló {pct(datos.total.cuota_respaldo, 1)} de las veces y nadie se enteró</strong>
              <p>
                Los {n0(datos.total.respaldo)} rebotes son peticiones que el motor nuevo <b>no supo
                contestar</b> y que nginx reenvió a PHP. El cajero recibió su respuesta buena, un poco más
                tarde. Por eso «no ha habido quejas» no significa que el motor funcione: significa que el
                respaldo está trabajando. Éste es el número que hay que mirar.
              </p>
            </div>
          )}

          <div className="mc-dos">
            <div className="hc-card">
              <RatioPorHora horas={datos.horas} />
              <TablaHoras horas={datos.horas} />
            </div>

            <div className="hc-card">
              <h3 style={{ margin: '0 0 2px', fontSize: 13.5, fontWeight: 800 }}>Ratio de la franja, con su margen</h3>
              <p className="mc-sub" style={{ marginBottom: 0 }}>
                <b>Ratio de éxito de un motor</b> = peticiones que ese motor contestó con 2xx ÷ peticiones
                que se le enrutaron. <b>El rebote cuenta como fallo</b>: que PHP lo rescatara no lo
                convierte en un acierto de Go.
              </p>
              {/* El denominador se enseña siempre. Un ratio sin denominador no se
                  puede auditar: 99 % puede ser 99/100 o 990/1000, y no significan
                  lo mismo a la hora de decidir. */}
              <div className="mc-den">
                <span>Denominador Go: <b>{go?.intentos ? n0(go.intentos) : '—'}</b></span>
                <span>Denominador PHP: <b>{n0(php?.intentos)}</b></span>
                {datos.total?.descartadas != null && <span>Descartadas (401 de sesión): <b>{n0(datos.total.descartadas)}</b></span>}
              </div>

              <BarraRatio etiqueta="Go" w={wGo} color={COLOR_MOTOR.go} min={piso} max={1} />
              <BarraRatio etiqueta="PHP" w={wPhp} color={COLOR_MOTOR.php} min={piso} max={1} />
              <div className="mc-escala"><span>{pct(piso, 1)}</span><span>100 %</span></div>

              {datos.lado_php && !datos.lado_php.disponible ? (
                <div className="state-card warning" style={{ marginTop: 12 }}>
                  <strong>Hay ratio de Go, pero no hay con qué compararlo</strong>
                  <p>{datos.lado_php.motivo}</p>
                  <p className="mc-nota">
                    Lo que sí se puede leer sin el lado de PHP: <b>el ratio de Go en términos absolutos</b>
                    {' '}y, sobre todo, los <b>rebotes</b> — ésos son fallos de Go medidos por Go, y no
                    necesitan comparación con nadie.
                  </p>
                </div>
              ) : (
                <Veredicto cmp={cmp} minimo={MIN_MUESTRA} contexto="peticiones" />
              )}

              <p className="mc-nota">
                <b>Por qué no se comparan los totales.</b> A Go se le enrutaron {n0(go?.intentos)} peticiones
                y a PHP {n0(php?.intentos)}: los brutos sólo dicen a quién se le mandó más trabajo. Lo
                comparable es el ratio de cada motor <b>con su propio denominador</b>, y al lado su margen,
                porque una muestra pequeña se mueve sola.
              </p>
              {/* El sesgo que queda, y que ninguna estadística arregla. Se
                  escribe en pantalla en vez de callarlo: quien decide tiene que
                  saber que la comparación no es del todo limpia. */}
              <p className="mc-nota">
                <b>Y aun así la comparación no es limpia del todo.</b> Los dos motores no sirven las mismas
                rutas: a Go sólo se le enrutan las de la lista blanca (catálogo, informes, consultorio) y a
                PHP le queda el resto (punto de venta, compras, cobranzas). Si una familia de rutas falla más
                que la otra por su cuenta, parte de la diferencia no es del motor. El cruce de la tabla de
                abajo —ruta por ruta, mismo código en los dos— es lo que sí compara peras con peras.
              </p>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   BLOQUE 2 · VENTAS
   Aquí es donde el cero falso tenía su oportunidad. No la tiene.
   ═══════════════════════════════════════════════════════════════════════════ */
/* ═══════════════════════════════════════════════════════════════════════════
   BLOQUE 2 · VENTAS — GLOBAL
   Cada venta la marca el motor que la creó, así que esto es toda la botica sin
   depender de nada más. Lo que NO hay todavía es denominador: en `sales` sólo
   viven los éxitos.
   ═══════════════════════════════════════════════════════════════════════════ */
function RelojDesfasado({ reloj }) {
  if (!reloj?.pod_escribe_en_utc) return null;
  return (
    <div className="state-card danger" style={{ marginTop: 10 }}>
      <strong>⚠ Los dos motores escriben la hora con relojes distintos</strong>
      <p>{reloj.explicacion}</p>
      <p className="mc-nota" style={{ marginTop: 4 }}>
        Corrección aplicada para poder cortar por horas: <code>{reloj.correccion_aplicada}</code>.
        Está dicho aquí y no escondido porque <b>es un parche de lectura</b>: la base sigue guardando dos
        relojes distintos en la misma columna, y cualquier otro informe que corte por fecha —arqueos,
        cierres, exportaciones a SUNAT— sigue mezclándolos sin avisar. El arreglo va en el pod.
      </p>
      <p className="mc-nota">
        Además se lleva por delante «anuladas en la primera hora»: esa cifra resta dos timestamps y, con
        cinco horas de desfase, la condición se cumpliría siempre. Mientras dure, se enseña el total de
        anuladas y no la ventana.
      </p>
      <p className="mc-nota">
        Última venta de Go: <b>{reloj.ultima_venta_go || '—'}</b> · última de PHP:{' '}
        <b>{reloj.ultima_venta_php || '—'}</b> · reloj de la aplicación: <b>{reloj.ahora_lima}</b>.
      </p>
    </div>
  );
}

function BloqueVentas({ datos, cargando, error }) {
  const hayMarca = hayMarcaEnRespuesta(datos);
  const hayDenominador = !!datos?.denominador?.disponible;

  return (
    <section className="panel" style={{ marginTop: 12 }}>
      <div className="mc-tit">
        <div>
          <h3>2 · ¿Vendió bien? — ventas por motor</h3>
          <p className="mc-sub">
            Columna <code>sales.motor</code>. <b>Toda la botica</b>: la escriben los dos motores en cada
            venta, venga del cajero que venga.
          </p>
        </div>
        <Badge type={hayMarca ? 'success' : 'neutral'}>{hayMarca ? 'medición global' : 'sin datos todavía'}</Badge>
      </div>

      {cargando && <p className="muted" style={{ padding: '10px 0' }}>Contando ventas…</p>}

      {!cargando && !hayMarca && (
        <div className="state-card" style={{ marginTop: 4, background: 'var(--panel-2)' }}>
          <strong>Aún no hay ventas marcadas por motor en esta franja</strong>
          <p>
            Y no es que salgan cero: es que <b>la pregunta todavía no se puede responder</b>. Un cero aquí
            significaría «ningún motor vendió», y eso es falso.
          </p>
          {/* El dato que convierte el vacío en información: CUÁNTAS ventas hay,
              y que están todas sin atribuir. Sin esta línea, alguien podría
              pensar que en la franja no se vendió nada. */}
          {datos?.sin_marcar > 0 && (
            <div className="mc-den" style={{ marginTop: 6 }}>
              <span>Ventas en la franja: <b>{n0(datos.sin_marcar)}</b></span>
              <span>Marcadas por motor: <b>0</b></span>
              <span>Sí se vendió — lo que falta es saber <b>quién</b>.</span>
            </div>
          )}
          {datos?.motivo && <p className="mc-nota">{datos.motivo}</p>}
          {error && (
            <p className="mc-nota">
              {esRutaAusente(error)
                ? <>Además, falta montar <code>GET {RUTA_VENTAS}</code> en el backend.</>
                : <>Además, la consulta falló: {error}</>}
            </p>
          )}
          <p className="mc-nota">
            <b>La trampa del contrato.</b> Una venta con la marca a <b>NULL</b> no es una venta de PHP: es
            una venta de la que no se sabe nada — el histórico anterior a la migración y las cargas de los
            importadores, que no marcan a propósito. Sumarlas a PHP arrastraría años de ventas al motor
            viejo. Van aparte, en «Sin marcar», y no entran en ningún ratio.
          </p>
          <p className="mc-nota">
            Hoy eso es <b>todo el histórico</b>: la columna existe pero las ventas antiguas nacieron antes
            que ella, y el motor Go todavía no ha emitido ninguna. En cuanto emita la primera, esta pantalla
            empieza a contar — y sólo contará las marcadas.
          </p>
        </div>
      )}

      {!cargando && hayMarca && (
        <>
          <div className="agenda-reporte-kpis" style={{ marginTop: 10 }}>
            <div className="agenda-kpi mc-go"><span>Ventas de Go</span><strong>{n0(datos.go?.exitos)}</strong>
              <small className="muted">{money(datos.go?.importe || 0)}</small></div>
            <div className="agenda-kpi mc-php"><span>Ventas de PHP</span><strong>{n0(datos.php?.exitos)}</strong>
              <small className="muted">{money(datos.php?.importe || 0)}</small></div>
            <div className={`agenda-kpi${datos.sin_marcar ? ' mc-huerfanas' : ''}`}>
              <span>Sin marcar (NULL)</span><strong>{n0(datos.sin_marcar)}</strong>
              <small className="muted">{datos.sin_marcar ? 'no son de PHP: no se sabe' : 'ninguna venta huérfana'}</small>
            </div>
            {datos.reloj?.anuladas_1h_no_calculable ? (
              <>
                <div className="agenda-kpi"><span>Anuladas · Go</span><strong>{n0(datos.go?.anuladas)}</strong>
                  <small className="muted">{pct(datos.go?.tasa_anulacion_total, 1)} de sus ventas</small></div>
                <div className="agenda-kpi"><span>Anuladas · PHP</span><strong>{n0(datos.php?.anuladas)}</strong>
                  <small className="muted">{pct(datos.php?.tasa_anulacion_total, 1)}</small></div>
                {/* «Anulada en la primera hora» resta dos timestamps escritos con
                    relojes distintos: con el desfase, esa resta sale en −5 h y la
                    condición se cumpliría SIEMPRE. Saldrían todas las ventas de Go
                    como anuladas al instante: un dato falso y alarmante. */}
                <div className="agenda-kpi mc-huerfanas">
                  <span>Anuladas &lt; 1 h</span><strong style={{ color: 'var(--muted-2)' }}>—</strong>
                  <small className="muted">no se puede: relojes distintos</small>
                </div>
              </>
            ) : (
              <>
                <div className="agenda-kpi"><span>Anuladas &lt; 1 h · Go</span><strong>{n0(datos.go?.anuladas_1h)}</strong>
                  <small className="muted">{pct(datos.go?.tasa_anulacion, 1)} de sus ventas</small></div>
                <div className="agenda-kpi"><span>Anuladas &lt; 1 h · PHP</span><strong>{n0(datos.php?.anuladas_1h)}</strong>
                  <small className="muted">{pct(datos.php?.tasa_anulacion, 1)}</small></div>
              </>
            )}
          </div>

          <RelojDesfasado reloj={datos.reloj} />

          <div className="mc-dos mc-iguales">
            {/* ── El ratio NO se pinta sin denominador ────────────────────────
                Calcularlo sobre el propio numerador daría 100 % siempre, que es
                la mentira más cómoda de todas. Se explica qué falta y cómo se
                consigue, en vez de enseñar un número que no significa nada. */}
            <div className="hc-card">
              <h3 style={{ margin: '0 0 2px', fontSize: 13.5, fontWeight: 800 }}>Ratio de éxito de venta</h3>
              {hayDenominador ? (
                <p className="mc-sub" style={{ marginBottom: 0 }}>
                  <b>Ratio</b> = ventas creadas ÷ intentos de venta.
                </p>
              ) : (
                <>
                  <div className="state-card warning" style={{ marginTop: 6 }}>
                    <strong>No hay denominador, así que no hay ratio</strong>
                    <p>{datos.denominador?.motivo}</p>
                  </div>
                  <div className="mc-den">
                    <span>Ventas creadas · Go: <b>{n0(datos.go?.exitos)}</b></span>
                    <span>PHP: <b>{n0(datos.php?.exitos)}</b></span>
                    <span>Intentos: <b>no se registran</b></span>
                  </div>
                  <p className="mc-nota">
                    <b>Cómo se consigue.</b> {datos.denominador?.como_se_consigue}
                  </p>
                  <p className="mc-nota">
                    Mientras tanto, <b>comparar {n0(datos.go?.exitos)} contra {n0(datos.php?.exitos)} no dice
                    nada</b> sobre la calidad de ningún motor: dice cuánto tráfico le tocó a cada uno. Lo que
                    sí se puede leer hoy es la tabla de al lado.
                  </p>
                </>
              )}
            </div>

            {/* Lo que un ratio no ve. HOY es la comparación principal del bloque,
                y es la que atrapa el fallo más caro: la venta que se completa mal. */}
            <div className="hc-card">
              <h3 style={{ margin: '0 0 2px', fontSize: 13.5, fontWeight: 800 }}>En qué se diferencian las ventas</h3>
              <p className="mc-sub">
                Dos ventas pueden completarse las dos y no ser la misma venta. Esto no necesita denominador:
                compara la <b>forma</b> del ticket, no cuántos salieron bien.
              </p>
              <table className="std-table mc-tabla">
                <thead><tr><th></th><th className="r">Go</th><th className="r">PHP</th><th className="r">Diferencia</th></tr></thead>
                <tbody>
                  {asArray(datos.forma).map((f) => (
                    <tr key={f.clave}>
                      <td>{f.etiqueta}</td>
                      <td className="r">{fmtForma(f.go, f.formato)}</td>
                      <td className="r">{fmtForma(f.php, f.formato)}</td>
                      <td className="r">
                        {f.variacion_pct == null
                          ? <span className="muted" title="Falta uno de los dos lados">—</span>
                          : <Badge type={Math.abs(f.variacion_pct) < 5 ? 'success' : Math.abs(f.variacion_pct) < 15 ? 'warning' : 'danger'}>
                              {`${f.variacion_pct > 0 ? '+' : ''}${Math.round(f.variacion_pct)} %`}
                            </Badge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mc-nota">
                Una venta que se completa con el carrito incompleto, o sin aplicar la promoción, no falla ni
                una vez y aun así rompe el negocio. No sale en ningún ratio de éxito: sale aquí.
              </p>
              <p className="mc-nota">
                <b>Ojo con las muestras cortas.</b> Con pocas ventas de Go, un «−26 %» de ticket promedio
                puede ser un cliente que compró poco. Mira los recuentos de arriba antes de creerte el
                porcentaje.
              </p>
            </div>
          </div>

          {asArray(datos.horas).length > 0 && (
            <div className="hc-card" style={{ marginTop: 12 }}>
              <h3 style={{ margin: '0 0 2px', fontSize: 13.5, fontWeight: 800 }}>Ventas por hora</h3>
              <p className="mc-sub">Los recuentos crudos, para poder auditar la franja.</p>
              <div className="mc-tabla-wrap">
                <table className="std-table mc-tabla">
                  <thead><tr><th>Hora</th><th className="r">Go</th><th className="r">PHP</th><th className="r">Sin marcar</th></tr></thead>
                  <tbody>
                    {asArray(datos.horas).map((h) => (
                      <tr key={h.hora}>
                        <td>{h.hora}:00</td>
                        <td className="r">{h.go ? n0(h.go) : <span className="muted">—</span>}</td>
                        <td className="r">{h.php ? n0(h.php) : <span className="muted">—</span>}</td>
                        <td className="r">{h.sin_marcar ? n0(h.sin_marcar) : <span className="muted">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
function BloqueFallos({ datos, franja }) {
  const filas = asArray(datos?.fallos);
  const soloGo = filas.filter((f) => !f.en_php);

  return (
    <section className="panel" style={{ marginTop: 12 }}>
      <div className="mc-tit">
        <div>
          <h3>3 · ¿Hay algo roto? — fallos que sólo le pasan a Go</h3>
          <p className="mc-sub">
            Misma franja, mismas rutas. Si una fila tiene <b>0</b> en PHP, el motor nuevo es la causa.
          </p>
        </div>
        <Badge type={soloGo.length ? 'danger' : 'success'}>
          {soloGo.length ? `${soloGo.length} ruta${soloGo.length === 1 ? '' : 's'}` : 'ninguna'}
        </Badge>
      </div>

      {!filas.length && (
        <div className="state-card success">
          <strong>Ningún error exclusivo del motor Go en esta franja</strong>
          <p>
            No significa que Go esté bien: significa que no falló de una forma que se pueda ver desde fuera.
            Un 200 con la lista vacía no aparece aquí, y es el fallo más peligroso que tiene el motor nuevo.
          </p>
        </div>
      )}

      {filas.length > 0 && (
        <>
          <div className="mc-tabla-wrap">
            <table className="std-table mc-tabla">
              <thead><tr>
                <th>Ruta</th><th>Código de Go</th><th className="r">En Go</th><th className="r">En PHP</th>
                <th className="r">Horas</th><th>Estado</th><th>Qué significa</th>
              </tr></thead>
              <tbody>
                {filas.map((f, i) => {
                  const arreglo = estadoDeCorreccion(f, franja);
                  return (
                  <tr key={i} className={f.en_php ? '' : 'mc-solo-go'}>
                    <td><code>{f.ruta}</code></td>
                    <td><Badge type={f.rebote ? 'warning' : Number(f.codigo) >= 500 ? 'danger' : 'warning'}>
                      {f.rebote ? 'rebote' : f.codigo}
                    </Badge></td>
                    <td className="r"><strong>{n0(f.en_go)}</strong></td>
                    <td className="r">{f.en_php ? n0(f.en_php) : <span className="muted">0</span>}</td>
                    <td className="r">{f.horas || '—'}</td>
                    <td>
                      {!arreglo && <span className="muted">—</span>}
                      {arreglo?.estado === 'corregido' && (
                        <Badge type="success" title={arreglo.correccion.detalle}>
                          ✓ Ya corregido
                        </Badge>
                      )}
                      {arreglo?.estado === 'sin-desplegar' && (
                        <Badge type="warning" title={arreglo.correccion.detalle}>
                          Arreglado · falta desplegar
                        </Badge>
                      )}
                      {arreglo?.estado === 'reaparece' && (
                        <Badge type="danger" title={arreglo.correccion.detalle}>
                          ⚠ Vuelve tras el arreglo
                        </Badge>
                      )}
                    </td>
                    <td className={f.en_php || arreglo?.estado === 'corregido' ? 'muted' : ''}>
                      {arreglo?.estado === 'corregido'
                        ? `Ya no pasa: ${arreglo.correccion.titulo}, desplegado el ${arreglo.correccion.desplegado.fecha} a las ${String(arreglo.correccion.desplegado.hora).padStart(2, '0')}:00. Esta franja es anterior.`
                        : arreglo?.estado === 'reaparece'
                          ? `Se desplegó el arreglo de «${arreglo.correccion.titulo}» y SIGUE apareciendo. Mirar antes que nada.`
                          : arreglo?.estado === 'sin-desplegar'
                            ? `Arreglado en el código (${arreglo.correccion.titulo}), pero el pod de producción todavía no lo lleva.`
                            : f.en_php
                              ? 'También pasa en PHP. No es del motor.'
                              : f.rebote
                                ? 'Go no supo contestar; lo sirvió PHP. El cajero no vio nada.'
                                : 'Sólo falla en Go, y el error llegó al navegador.'}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mc-nota">
            Un error que también aparece en PHP es un fallo de la aplicación y no cuenta como argumento para
            apagar el interruptor. Por eso está la columna «En PHP»: sin ella, esta tabla acusaría al motor
            nuevo de todo lo que ya estaba roto. Y ésta es la única comparación del panel que enfrenta a los
            dos motores <b>en la misma ruta</b>.
          </p>
          <p className="mc-nota">
            <b>Lo que esta tabla NO puede ver:</b> una respuesta <code>200</code> con la lista vacía. El pod
            tiene decenas de rutas que contestan bien y sin datos; ni nginx las puede interceptar ni la
            sonda las distingue de una respuesta buena. Contra eso sólo hay lista blanca.
          </p>
        </>
      )}
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════ */
function Panel({ toast }) {
  const { dialog, dialogEl } = useDialog();
  const [fecha, setFecha] = useState(hoyISO);
  const [desde, setDesde] = useState('08:00');
  const [hasta, setHasta] = useState('20:00');
  const [franja, setFranja] = useState({ fecha: hoyISO(), desde: '08:00', hasta: '20:00' });

  // `alcance` NUNCA se deduce de los datos: lo fija quien los trajo. Así no hay
  // forma de que una medición local acabe pintada como global por un descuido.
  const [pet, setPet] = useState({ datos: null, error: null, alcance: null, motivoGlobal: null });
  const [ven, setVen] = useState({ datos: null, cargando: true, error: null });
  const [midiendo, setMidiendo] = useState(sondaActiva);

  // Las dos fuentes son INDEPENDIENTES a propósito, y no se parecen en nada:
  // el bloque 1 lo mide este navegador (síncrono, sin red) y el bloque 2 lo
  // pregunta al backend. Que una falle no puede borrar la otra.
  const cargar = useCallback((f) => {
    const qs = `?fecha=${encodeURIComponent(f.fecha)}&desde=${encodeURIComponent(f.desde)}&hasta=${encodeURIComponent(f.hasta)}`;

    // ── Bloque 1 · primero lo GLOBAL, y sólo si no hay, lo local ──
    // El orden importa y no es negociable: la sonda de este navegador es un
    // sucedáneo, y presentarla cuando existe la buena sería cambiar la muestra
    // sin avisar.
    const local = () => {
      try {
        if (!sondaActiva()) return { datos: null, error: 'apagada', alcance: null };
        const d = leerSonda(f);
        return d
          ? { datos: d, error: null, alcance: 'local' }
          : { datos: null, error: 'sin-datos', alcance: null };
      } catch (e) {
        return { datos: null, error: e?.message || 'no se pudo leer la medición', alcance: null };
      }
    };

    apiFetch(`${RUTA_PETICIONES}${qs}`)
      .then((d) => {
        if (d?.disponible) { setPet({ datos: d, error: null, alcance: 'global', motivoGlobal: null }); return; }
        setPet({ ...local(), motivoGlobal: d?.motivo || 'el backend no la publica todavía' });
      })
      .catch((e) => {
        const motivo = esRutaAusente(e?.message)
          ? 'la ruta /reports/motor/peticiones todavía no está montada en el backend'
          : (e?.message || 'sin respuesta');
        setPet({ ...local(), motivoGlobal: motivo });
      });

    // ── Bloque 2 · ventas, siempre global ──
    setVen({ datos: null, cargando: true, error: null });
    apiFetch(`${RUTA_VENTAS}${qs}`)
      .then((d) => setVen({ datos: d || null, cargando: false, error: null }))
      .catch((e) => setVen({ datos: null, cargando: false, error: e?.message || 'sin respuesta' }));
  }, []);

  /* Encender y apagar la medición.
     Se pide confirmación al encender —y no al apagar— porque encender cambia
     algo en el navegador y apagar sólo lo deshace: la salida siempre tiene que
     ser más fácil que la entrada. */
  const alternarSonda = useCallback(async () => {
    if (!midiendo) {
      const ok = await dialog.confirm({
        title: '¿Empezar a medir en este navegador?',
        text: 'Se anotará, de cada respuesta de la API, la ruta, el código y qué motor contestó. '
            + 'Nada más: ni datos de clientes, ni de ventas, ni cabeceras de sesión. Se guarda en este '
            + 'navegador, se conservan tres días y no sale de aquí.\n\n'
            + 'Para que la medición valga, usa la aplicación con normalidad un rato antes de volver.',
      });
      if (!ok) return;
    }
    const nuevo = !midiendo;
    if (!activarSonda(nuevo)) {
      await dialog.alert({
        icon: '⚠️',
        title: 'El navegador no guardó la preferencia',
        text: 'No se pudo escribir en el almacenamiento local (puede estar bloqueado para este sitio). '
            + 'No se ha cambiado nada.',
      });
      return;
    }
    setMidiendo(nuevo);
    toast?.(nuevo ? 'Midiendo. Vuelve dentro de un rato.' : 'Medición detenida.', 'success');
    cargar(franja);
  }, [midiendo, dialog, toast, cargar, franja]);

  const limpiar = useCallback(async () => {
    const ok = await dialog.confirm({
      title: '¿Borrar lo medido?',
      text: 'Se borran los contadores de este navegador. No se puede deshacer, y no afecta a nada más.',
      danger: true,
    });
    if (!ok) return;
    borrarMediciones();
    toast?.('Mediciones borradas.', 'success');
    cargar(franja);
  }, [dialog, toast, cargar, franja]);

  useEffect(() => { try { instalarSonda(); } catch { /* medir nunca estorba */ } }, []);
  useEffect(() => { cargar(franja); }, [cargar, franja]);

  const aplicar = useCallback(async () => {
    if (hasta <= desde) {
      await dialog.alert({
        icon: '⏱',
        title: 'La franja está al revés',
        text: `«Hasta» (${hasta}) tiene que ser posterior a «Desde» (${desde}). No se ha cambiado nada.`,
      });
      return;
    }
    setFranja({ fecha, desde, hasta });
    toast?.(`Franja: ${fecha} de ${desde} a ${hasta}.`, 'success');
  }, [fecha, desde, hasta, dialog, toast]);

  const atajo = useCallback((d, h, dia) => {
    const f = dia || hoyISO();
    setFecha(f); setDesde(d); setHasta(h);
    setFranja({ fecha: f, desde: d, hasta: h });
  }, []);

  const ayer = () => {
    const d = new Date(); d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const activo = (d, h, dia) => franja.desde === d && franja.hasta === h && franja.fecha === (dia || hoyISO());

  return (
    <>
      {dialogEl}

      <section className="panel" style={{ marginTop: 14 }}>
        <div className="mc-tit" style={{ alignItems: 'flex-start' }}>
          <div>
            <span className="eyebrow">Migración</span>
            <h2 style={{ margin: '2px 0 0', fontSize: 17, letterSpacing: '-.02em' }}>Motor Go frente a PHP</h2>
            <p className="mc-sub" style={{ marginTop: 3 }}>
              Con qué datos se decide si el motor nuevo se puede dejar encendido.
            </p>
          </div>
          <div className="mc-franja">
            <div className="field mc-dia"><label>Día</label>
              <input type="date" value={fecha} max={hoyISO()} onChange={(e) => setFecha(e.target.value)} /></div>
            <div className="field mc-h"><label>Desde</label>
              <input type="time" value={desde} onChange={(e) => setDesde(e.target.value)} /></div>
            <span className="mc-sep">→</span>
            <div className="field mc-h"><label>Hasta</label>
              <input type="time" value={hasta} onChange={(e) => setHasta(e.target.value)} /></div>
            <Button variant="primary" onClick={aplicar}>Ver franja</Button>
          </div>
        </div>
        <div className="cash-scope-bar" style={{ marginTop: 10 }}>
          <span className="cash-scope-label">Atajos</span>
          <button type="button" className={`cash-scope-btn${activo('08:00', '20:00') ? ' on' : ''}`} onClick={() => atajo('08:00', '20:00')}>Hoy 08–20</button>
          <button type="button" className={`cash-scope-btn${activo('08:00', '20:00', ayer()) ? ' on' : ''}`} onClick={() => atajo('08:00', '20:00', ayer())}>Ayer</button>
          <button type="button" className={`cash-scope-btn${activo('00:00', '23:59') ? ' on' : ''}`} onClick={() => atajo('00:00', '23:59')}>Día completo</button>
          <button type="button" className={`cash-scope-btn${activo('11:00', '14:00') ? ' on' : ''}`} onClick={() => atajo('11:00', '14:00')}>Hora punta 11–14</button>
        </div>

        <div className="mc-sonda-bar">
          <Badge type={midiendo ? 'success' : 'neutral'}>{midiendo ? '● Midiendo' : '○ Medición apagada'}</Badge>
          <span className="muted" style={{ fontSize: 11.5 }}>
            Sonda <b>local</b>, de reserva: mide sólo esta computadora leyendo la cabecera
            <code> X-Pjg-Motor</code>. Se usa únicamente si la medición global no está disponible, y
            entonces la pantalla lo avisa. Apagada por omisión.
          </span>
          <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
            <Button size="sm" variant={midiendo ? 'ghost' : 'primary'} onClick={alternarSonda}>
              {midiendo ? 'Detener medición' : 'Empezar a medir'}
            </Button>
            <Button size="sm" onClick={limpiar}>Borrar lo medido</Button>
          </div>
        </div>
      </section>

      {/* El aviso que manda. Mientras no llegue ni un intento de venta a Go,
          cualquier lectura del bloque 2 como «Go vende poco» sería falsa, y este
          recuadro es lo que lo impide.

          Se pinta a partir de lo MEDIDO —cero intentos observados— y no de una
          afirmación fija sobre la configuración de nginx. La diferencia importa:
          el día que alguien abra las escrituras en el borde, este aviso
          desaparece solo. Un aviso escrito a mano seguiría ahí, mintiendo. */}
      {!ven.cargando && !(Number(ven.datos?.go?.intentos) > 0) && pet.datos?.respuestas_con_cabecera > 0 && (
        <div className="state-card warning" style={{ marginTop: 12 }}>
          <strong>⚠ No ha llegado ni un intento de venta al motor Go en esta franja</strong>
          <p>
            Hoy el interruptor sólo deja pasar <b>GET</b> y <b>HEAD</b>, y <code>/api/sales</code> ni siquiera
            está en la lista blanca de rutas: las escrituras van todas a PHP por construcción. Lo que se
            compara abajo son <b>lecturas</b> — si el motor aguanta, no si vende bien.
          </p>
          <p>
            Por eso el bloque de ventas no enseña un cero: <b>«Go no vendió» y «a Go no se le pidió que
            vendiera» no son lo mismo</b>, y sólo la segunda es cierta.
          </p>
        </div>
      )}

      <BloquePeticiones datos={pet.datos} error={pet.error} alcance={pet.alcance} motivoGlobal={pet.motivoGlobal} />
      <BloqueVentas datos={ven.datos} cargando={ven.cargando} error={ven.error} />
      <BloqueFallos datos={pet.datos} franja={franja} />

      <details className="mc-proc">
        <summary>De dónde sale cada cifra de esta pantalla</summary>
        <table className="std-table mc-tabla">
          <thead><tr><th>Cifra</th><th>Fuente</th><th>Cómo se cuenta</th></tr></thead>
          <tbody>
            <tr><td>Peticiones por motor <b>(global)</b></td><td>Contadores del pod Go</td>
              <td>El pod cuenta lo que se le enruta y con qué código contesta. Un rebote es, por definición, un 404/501/5xx suyo.</td></tr>
            <tr><td>Peticiones por motor <b>(local, de reserva)</b></td><td>Sonda del navegador</td>
              <td>Cabecera <code>X-Pjg-Motor</code>: <code>go</code>, <code>php-respaldo</code>, o ausente = PHP directo. Sólo esta pestaña.</td></tr>
            <tr><td>Rebotes a PHP de respaldo</td><td>Idem</td>
              <td>Respuestas con <code>X-Pjg-Motor: php-respaldo</code>. Cuentan como fallo de Go.</td></tr>
            <tr><td>Ratio de éxito</td><td>Idem</td>
              <td>2xx y 3xx ÷ peticiones enrutadas a ese motor. Los 401 se descartan de los dos lados.</td></tr>
            <tr><td>Margen ±</td><td>Calculado en el navegador</td>
              <td>Intervalo de Wilson al 95 %, en <code>core/motorContrato.js</code>.</td></tr>
            <tr><td>Ventas por motor</td><td><code>sales</code> + la marca de motor</td>
              <td className={hayMarcaEnRespuesta(ven.datos) ? '' : 'muted'}>
                {hayMarcaEnRespuesta(ven.datos)
                  ? `Columna «${MARCA.columna}».`
                  : 'No disponible todavía. No se pinta ningún cero mientras tanto.'}
              </td></tr>
            <tr><td colSpan={3} className="muted" style={{ whiteSpace: 'normal' }}>
              <b>Por qué no sale del registro de nginx.</b> Se miró: su <code>log_format</code> no lleva
              <code> $upstream_addr</code> ni <code>$sent_http_x_pjg_motor</code>, así que una línea servida
              por Go y otra por PHP son idénticas — y con el respaldo automático las dos ramas se escriben
              como una sola línea con el estado final del PHP. Además va a <code>stdout</code>, a un fichero
              de Docker que es de <i>root</i> en la máquina y no está montado en ningún contenedor: el
              backend no lo puede leer. Añadir esos campos es un despliegue en el borde que sirve nueve
              dominios; la sonda del navegador no necesita ninguno.
            </td></tr>
          </tbody>
        </table>
      </details>
    </>
  );
}

/* Límite de error propio: esta pantalla comparte pestaña con el botón de
   apagar el motor, y no puede llevárselo por delante si revienta. */
class Limite extends React.Component {
  constructor(p) { super(p); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { try { console.error('[MotorComparativa]', error, info?.componentStack); } catch { /* noop */ } }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="state-card danger" style={{ marginTop: 14 }}>
        <strong>La comparativa no se pudo pintar</strong>
        <p>
          {String(this.state.error?.message || 'error desconocido')}. El interruptor de arriba no depende de
          esta pantalla y sigue funcionando.
        </p>
      </div>
    );
  }
}

export default function MotorComparativaView({ isAdmin, toast }) {
  if (!isAdmin) return null;
  return <Limite><Panel toast={toast} /></Limite>;
}
