import React, { useCallback, useEffect, useState } from 'react';
import { Badge, Button, useDialog, API_BASE, apiFetch } from '../core/shared.jsx';

/**
 * Panel «Motor del backend» — Configuración › Motor.
 *
 * Deja que un administrador mande SUS peticiones al motor Go en vez de al PHP,
 * y volver atrás, sin desplegar nada y sin que el resto de la botica se entere.
 *
 * ── LA REGLA QUE GOBIERNA ESTE FICHERO ────────────────────────────────────────
 * El camino para APAGAR esto no puede depender de lo que se enciende.
 *
 * Por eso el panel NO llama a ninguna API para funcionar. Encender y apagar es
 * escribir una cookie, que es cosa del navegador: funciona con el pod Go
 * apagado, ardiendo, o sin haber existido nunca. La única llamada que hace es
 * la de diagnóstico («¿quién me está contestando?»), va envuelta en su propio
 * try/catch y si falla el panel se pinta igual, con los botones vivos.
 *
 * Y el login se queda SIEMPRE en PHP: nginx lo sirve desde un `location =`
 * exacto que el interruptor no toca. Así se puede entrar a la aplicación y
 * llegar hasta esta pantalla aunque el motor nuevo no conteste nada.
 *
 * ── QUÉ SIGNIFICA CADA ESTADO ─────────────────────────────────────────────────
 *   sin cookie → sigue al interruptor global del servidor (hoy: PHP).
 *   'go'       → este navegador pide al motor Go.
 *   'php'      → este navegador se queda en PHP AUNQUE el global esté en Go.
 *                Es la escotilla: devuelve a UNA persona a lo conocido sin
 *                sacar a las demás.
 */

const COOKIE = 'pjg_motor';

// 12 horas. Más que una jornada y menos que un descuido: si alguien lo deja
// puesto y se va, mañana está de vuelta en PHP por su cuenta. Un interruptor de
// pruebas que dura para siempre acaba siendo el estado normal sin que nadie lo
// haya decidido.
const DURACION_S = 12 * 60 * 60;

function leerCookie() {
  // `document.cookie` puede no existir (renderizado en servidor, pruebas) y en
  // un navegador con las cookies bloqueadas lanza. Aquí no se puede dejar
  // reventar: sería la pantalla desde la que se apaga la avería.
  try {
    const m = String(document.cookie || '').match(/(?:^|;\s*)pjg_motor=([^;]*)/);
    return m ? decodeURIComponent(m[1]) : '';
  } catch { return ''; }
}

function escribirCookie(valor) {
  try {
    // Path=/ porque este vhost es un subdominio entero de Botica Lima: la
    // cookie no se escapa a otras instancias. SameSite=Lax para que viaje en la
    // navegación normal. Sin Secure explícito: el sitio ya es HTTPS y así el
    // mismo código sirve en las pruebas locales por HTTP.
    document.cookie = valor
      ? `${COOKIE}=${encodeURIComponent(valor)}; path=/; max-age=${DURACION_S}; SameSite=Lax`
      : `${COOKIE}=; path=/; max-age=0; SameSite=Lax`;
    return leerCookie() === (valor || '');
  } catch { return false; }
}

const ETIQUETA = {
  go:  { texto: 'Motor Go',            tono: 'warning' },
  php: { texto: 'PHP (fijado aquí)',   tono: 'success' },
  '':  { texto: 'PHP (por omisión)',   tono: 'neutral' },
};

export default function MotorBackendPanel({ isAdmin, toast }) {
  const { dialog, dialogEl } = useDialog();
  const [eleccion, setEleccion] = useState(leerCookie);
  const [sonda, setSonda] = useState(null);       // null = sin medir todavía
  const [midiendo, setMidiendo] = useState(false);

  /**
   * Pregunta quién contesta de verdad.
   *
   * Sondea /role-permissions y NO /health, y la diferencia importa: /health está
   * fuera de la lista blanca del interruptor a propósito —es el plano de control
   * y lo contesta siempre el PHP—, así que sondearla diría «php» para siempre y
   * este indicador mentiría. /role-permissions sí está en la lista y es diminuta.
   *
   * No se fía de la cookie: la cookie dice lo que se PIDIÓ, y esto dice lo que
   * PASA. Es la diferencia entre «lo activé» y «funciona», y son distintas más
   * veces de las que uno espera —basta con que la ruta no esté en la lista
   * blanca de nginx, o que el pod esté caído y responda el respaldo.
   *
   * La cabecera X-Pjg-Motor la pone nginx: "go" si contestó el pod,
   * "php-respaldo" si el pod no supo y rebotó al PHP, y no está si la petición
   * fue directa al PHP de siempre.
   */
  const medir = useCallback(async () => {
    setMidiendo(true);
    try {
      const r = await fetch(`${API_BASE}/role-permissions`, { cache: 'no-store', credentials: 'same-origin' });
      setSonda({ ok: r.ok, motor: r.headers.get('X-Pjg-Motor') || 'php', codigo: r.status });
    } catch (e) {
      // Sin red, o el borde caído. Se enseña, no se esconde: un fallo aquí es
      // justo lo que el administrador necesita saber antes de tocar nada.
      setSonda({ ok: false, motor: null, error: e?.message || 'sin respuesta' });
    } finally {
      setMidiendo(false);
    }
  }, []);

  useEffect(() => { medir(); }, [medir]);

  // ── EL AJUSTE GLOBAL ───────────────────────────────────────────────────────
  // Va por API y no por cookie: es un ajuste de la BOTICA, guardado en la base,
  // no una preferencia de este navegador. Quien lo escribe es el PHP, y la
  // ruta está fuera de la lista blanca, así que funciona aunque el pod no.
  const [global, setGlobal] = useState(null);     // null = aún no se sabe
  const [guardandoGlobal, setGuardandoGlobal] = useState(false);

  const cargarGlobal = useCallback(async () => {
    try {
      const r = await apiFetch('/motor/global');
      setGlobal(String(r?.motor_global || 'php'));
    } catch {
      // Que no se sepa el global NO puede impedir usar el interruptor personal,
      // que es la escotilla. Se deja en desconocido y el bloque lo dice.
      setGlobal('?');
    }
  }, []);
  useEffect(() => { cargarGlobal(); }, [cargarGlobal]);

  const cambiarGlobal = useCallback(async (valor) => {
    const AVISOS = {
      go: {
        icon: '⚠️',
        title: '¿Pasar TODA la botica al motor Go?',
        text: 'Esto no es sólo para ti. Afecta a todos los cajeros que estén '
            + 'trabajando ahora mismo, en todos los ordenadores, en menos de 30 '
            + 'segundos y sin que tengan que hacer nada.\n\n'
            + 'Quien tenga una preferencia personal puesta la conserva: la suya manda.\n\n'
            + 'Para volver atrás basta con pulsar «Todos en PHP» aquí mismo. Si el '
            + 'motor nuevo dejara de responder, el sistema sigue funcionando solo: '
            + 'las peticiones vuelven al motor de siempre.',
        danger: true,
      },
      hibrido: {
        icon: '⚠️',
        title: '¿Repartir TODA la botica entre los dos motores?',
        text: 'Cada petición se irá a un motor o al otro, más o menos a partes '
            + 'iguales, para todos los cajeros a la vez. Sirve para comparar los '
            + 'dos con tráfico real.\n\n'
            + 'Si algo se comporta distinto entre motores, será intermitente y '
            + 'difícil de reproducir: no lo dejes puesto sin mirarlo.',
        danger: true,
      },
      php: {
        icon: '↩️',
        title: '¿Devolver toda la botica a PHP?',
        text: 'Vuelve todo al motor de siempre. Es la opción segura y no hace '
            + 'falta ningún motivo para elegirla.',
      },
    };
    const sigue = await dialog.confirm(AVISOS[valor]);
    if (!sigue) return;
    setGuardandoGlobal(true);
    try {
      const r = await apiFetch('/motor/global', {
        method: 'PUT',
        body: JSON.stringify({ motor_global: valor }),
      });
      setGlobal(String(r?.motor_global || valor));
      toast?.(r?.message || 'Motor global actualizado.', 'success');
    } catch (e) {
      await dialog.alert({
        icon: '⚠️',
        title: 'No se pudo cambiar el motor global',
        text: (e?.message || 'Error desconocido.') + '\n\nNo se ha cambiado nada.',
      });
    } finally {
      setGuardandoGlobal(false);
    }
  }, [dialog, toast]);

  const aplicar = useCallback(async (valor, confirmacion) => {
    if (confirmacion) {
      const sigue = await dialog.confirm(confirmacion);
      if (!sigue) return;
    }
    if (!escribirCookie(valor)) {
      await dialog.alert({
        icon: '⚠️',
        title: 'El navegador no guardó la preferencia',
        text: 'No se pudo escribir la cookie (puede estar bloqueada para este sitio). '
            + 'No se ha cambiado nada: sigues en el mismo motor que antes.',
      });
      return;
    }
    setEleccion(valor);
    toast?.(valor === 'go' ? 'Motor Go activado para esta sesión.' : 'De vuelta en PHP.', 'success');
    // Recarga completa a propósito: los datos que ya están en pantalla los trajo
    // el motor anterior. Recargar evita una vista mitad de un motor y mitad del
    // otro, que es imposible de interpretar cuando algo va mal.
    setTimeout(() => window.location.reload(), 600);
  }, [dialog, toast]);

  if (!isAdmin) {
    return (
      <section className="panel" style={{ marginTop: 14 }}>
        <h2>Motor del backend</h2>
        <p className="muted">
          Esta instalación puede servirse con dos motores. Sólo un administrador puede cambiarlo.
        </p>
      </section>
    );
  }

  const et = ETIQUETA[eleccion] || ETIQUETA[''];
  const discrepa = sonda?.motor === 'php-respaldo' && eleccion === 'go';

  return (
    <>
      {dialogEl}
      <section className="panel" style={{ marginTop: 14 }}>
        <div className="settings-section-head">
          <div>
            <h2>Motor del backend</h2>
            <p>
              El mismo sistema, servido por dos motores distintos sobre la misma base de datos.
              El cambio afecta <b>sólo a este navegador</b>: nadie más lo nota.
            </p>
          </div>
          <Badge type={et.tono}>{et.texto}</Badge>
        </div>

        <div className="state-card" style={{ marginTop: 10 }}>
          <strong>🔑 El acceso siempre entra por PHP</strong>
          <p>
            El inicio de sesión no cambia nunca de motor, pase lo que pase con el motor nuevo.
            Por eso siempre se puede entrar y volver a esta pantalla para apagarlo.
            Si aun así te quedaras fuera, cierra sesión y vuelve a entrar: la preferencia
            caduca sola a las 12 horas.
          </p>
        </div>

        <p className="muted" style={{ fontSize: 13, marginTop: 10 }}>
          Contestando ahora mismo:{' '}
          {midiendo && <span>midiendo…</span>}
          {!midiendo && sonda?.motor === 'go'          && <b>motor Go ✓</b>}
          {!midiendo && sonda?.motor === 'php-respaldo' && <b>PHP, como respaldo del motor Go</b>}
          {!midiendo && sonda?.motor === 'php'          && <b>PHP</b>}
          {eleccion === 'hibrido' && <span className="muted"> · repartiendo 50/50; esto es el motor de ESTA petición, no el modo</span>}
          {!midiendo && !sonda?.motor                   && <b>no se pudo comprobar ({sonda?.error || 'sin datos'})</b>}
          {' · '}
          <Button size="sm" onClick={medir} disabled={midiendo}>Volver a comprobar</Button>
        </p>

        {discrepa && (
          <div className="state-card warning" style={{ marginTop: 8 }}>
            <strong>El motor Go no está atendiendo</strong>
            <p>
              Pediste el motor Go pero responde el PHP de respaldo. Suele significar que el pod
              está parado o que esa ruta todavía no está portada. No es una avería: el sistema
              funciona igual, sólo que el motor nuevo no está aportando nada.
            </p>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <Button
            variant="primary"
            disabled={eleccion === 'go'}
            onClick={() => aplicar('go', {
              title: '¿Usar el motor Go en este navegador?',
              text: 'Cambia para ti, no para los demás. Van al motor Go las lecturas y treinta '
                  + 'escrituras acotadas; lo que cobra dinero o gasta un correlativo —emitir una '
                  + 'venta, anularla, borrar— sigue SIEMPRE en el motor de siempre. Si una pantalla '
                  + 'saliera vacía o rara, vuelve aquí y pulsa «Volver a PHP». La preferencia '
                  + 'caduca sola a las 12 horas.\n\nLa página se recargará: si tienes una venta '
                  + 'a medias en el POS, termínala o anótala antes de continuar.',
            })}
          >
            Usar motor Go
          </Button>

          <Button
            disabled={eleccion === 'hibrido'}
            onClick={() => aplicar('hibrido', {
              title: '¿Repartir entre los dos motores?',
              text: 'Cada petición se juega a cara o cruz: la mitad la atiende PHP y la mitad Go, '
                  + 'con el mismo trabajo y a la misma hora. Es la única forma de compararlos de '
                  + 'verdad, porque así las diferencias de tráfico dejan de explicar las diferencias '
                  + 'de resultado.\n\nUna consecuencia que conviene saber: dos pantallas seguidas '
                  + 'pueden venir de motores distintos, así que un dato cacheado puede alternar entre '
                  + 'viejo y nuevo según el turno. Si algo parpadea, es esto y no un error de datos.'
                  + '\n\nLa página se recargará: termina o anota una venta a medias antes de seguir.',
            })}
          >
            Repartir 50/50 (híbrido)
          </Button>

          <Button
            disabled={eleccion === ''}
            onClick={() => aplicar('')}
          >
            Seguir la configuración del servidor
          </Button>

          <Button
            variant="danger"
            disabled={eleccion === 'php'}
            onClick={() => aplicar('php')}
          >
            Volver a PHP y fijarlo
          </Button>
        </div>

        <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
          «Volver a PHP y fijarlo» deja este navegador en PHP aunque el servidor entero
          pase al motor Go. Es la salida de emergencia para seguir trabajando mientras se
          revisa un problema.
        </p>
      </section>

      {/* ═══════════════ ALCANCE 2 · TODA LA BOTICA ═══════════════
          Va en su PROPIA sección, con su propio título y su propio color, y no
          como unos botones más abajo del bloque personal. Son dos alcances
          distintos —«yo» y «todos»— y confundirlos es el peor fallo que puede
          tener esta pantalla: alguien creyendo que prueba en su navegador y
          moviendo a la botica entera en hora punta. */}
      <section className="panel" style={{ marginTop: 14, borderColor: 'var(--danger, #c0392b)' }}>
        <div className="settings-section-head">
          <div>
            <h2>⚠ Motor de TODA la botica</h2>
            <p>
              Esto <b>no es para ti: es para todos</b>. Cambia el motor de todos los
              cajeros que estén trabajando, en todos los ordenadores, sin que tengan
              que hacer nada. Lo aplican en menos de 30 segundos.
            </p>
          </div>
          <Badge type={global === 'go' ? 'warning' : global === 'hibrido' ? 'warning' : 'success'}>
            {global === null ? 'consultando…' : global === '?' ? 'desconocido' : `Todos: ${global}`}
          </Badge>
        </div>

        {global === '?' && (
          <div className="state-card warning" style={{ marginTop: 8 }}>
            <strong>No se pudo leer el ajuste global</strong>
            <p>
              El interruptor personal de arriba sigue funcionando — no depende de esto.
              Vuelve a entrar en esta pantalla para reintentar.
            </p>
          </div>
        )}

        <p className="muted" style={{ fontSize: 13, marginTop: 10 }}>
          Quien tenga una preferencia personal puesta (el bloque de arriba) la conserva:
          la suya manda sobre ésta. Y si el motor nuevo dejara de responder, el sistema
          sigue funcionando solo: las peticiones vuelven al motor de siempre.
        </p>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <Button
            variant="danger"
            disabled={guardandoGlobal || global === 'go' || global === null}
            onClick={() => cambiarGlobal('go')}
          >
            Todos al motor Go
          </Button>
          <Button
            disabled={guardandoGlobal || global === 'hibrido' || global === null}
            onClick={() => cambiarGlobal('hibrido')}
          >
            Todos al 50/50
          </Button>
          <Button
            variant="primary"
            disabled={guardandoGlobal || global === 'php' || global === null}
            onClick={() => cambiarGlobal('php')}
          >
            Todos en PHP
          </Button>
        </div>

        <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
          «Todos en PHP» es el botón de apagado y está aquí mismo, al lado del de
          encendido: apagar tiene que costar lo mismo que encender. No hace falta
          entrar al servidor.
        </p>
      </section>
    </>
  );
}
