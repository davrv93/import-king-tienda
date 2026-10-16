// ── Modal de sincronización de alertas DIGEMID ───────────────────────────────
//
// Lo abre el botón «Sincronizar ahora». Primero espera a la extensión del
// navegador; si no contesta, sigue solo con el servicio propio y lo dice sin
// dramatismo. El avance llega por trozos, así que la barra refleja alertas
// revisadas de verdad: no es una animación que se mueve sola.
//
// Sin tecnicismos en pantalla. Quien mira esto está en un mostrador.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Modal } from './ui.jsx';
import {
  apiConfigurada,
  importarALaApp,
  intentarExtension,
  nombreFuente,
  nombreTipo,
  sincronizarPorApi,
  textoDeEvento,
  vistaPrevia,
} from '../core/digemidBridge.js';

const MAX_PREVIAS = 8;
// 0 = sin tope: la cola se vacía entera en una sesión.
//
// Hubo un tope de 25 «para no saturar», pero las alertas ya se suben de una en
// una: es una cola secuencial, no una ráfaga. Lo único que lograba era obligar
// a pulsar «Sincronizar» seis veces seguidas. Quien está en un mostrador pulsa
// una vez, minimiza y sigue cobrando.
const LOTE_TRASPASO = 0;

function porcentajeDe(revisadas, total) {
  if (!total) return 0;
  return Math.min(100, Math.round((revisadas / total) * 100));
}

function duracionLegible(ms) {
  if (!ms) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${s % 60} s`;
}

export function DigemidSyncModal({ open, onClose, onTerminado, apiFetch, codigosEnLaApp }) {
  const [fase, setFase] = useState('extension');   // extension | api | ok | error | cancelado
  const [origen, setOrigen] = useState(null);       // extension | servicio
  const [paso, setPaso] = useState('Buscando la extensión del navegador…');
  const [total, setTotal] = useState(0);
  const [revisadas, setRevisadas] = useState(0);
  const [nuevas, setNuevas] = useState(0);
  const [previas, setPrevias] = useState([]);
  const [resumen, setResumen] = useState(null);
  const [error, setError] = useState(null);
  const [enganchada, setEnganchada] = useState(false);
  // Minimizar NO desmonta nada: si el componente se fuera, el AbortController
  // de su limpieza cortaría la sincronización a media descarga. Lo único que
  // cambia es qué se pinta.
  const [minimizado, setMinimizado] = useState(false);
  // Resultado del traspaso al catálogo de la aplicación. Sin esto, una
  // sincronización que funciona deja la pantalla igual y parece que falló.
  const [importado, setImportado] = useState(null);
  // Progreso GLOBAL. Sin esto la barra iba de 0 a 100 una vez por fuente —
  // siete veces— y parecía que se reiniciaba sola.
  const [fuentes, setFuentes] = useState([]);       // nombres de las fuentes
  const [fuenteIdx, setFuenteIdx] = useState(0);    // cuál va, empezando en 0
  const [fuenteActual, setFuenteActual] = useState(null);
  const [revisadasTotal, setRevisadasTotal] = useState(0);
  // La extensión SÍ corrió pero desistió (sin sesión, error de red…). Antes
  // esto era indistinguible de "no está instalada": se caía al servicio en
  // silencio y nadie se enteraba de que la extensión, de hecho, lo intentó.
  const [avisoExtension, setAvisoExtension] = useState(null);

  const abortador = useRef(null);
  const vivo = useRef(false);

  // Los avisos al padre van por referencia, NO por dependencia del efecto.
  //
  // `onTerminado` llega como arrow inline, así que cambia de identidad en cada
  // render del padre. Y lo que hace es recargar la lista, que provoca un
  // render. Con esa función en las dependencias, terminar disparaba el ciclo:
  // fin → onTerminado → render del padre → identidad nueva → el efecto se
  // reejecuta → su limpieza aborta la corrida → «Actualización cancelada» y
  // vuelta a 0 %. Parecía que algo relanzaba la sincronización cada pocos
  // segundos; era el propio final llamándose a sí mismo.
  const alTerminar = useRef(onTerminado);
  alTerminar.current = onTerminado;
  const alCerrar = useRef(onClose);
  alCerrar.current = onClose;
  const traer = useRef(apiFetch);
  traer.current = apiFetch;
  const codigos = useRef(codigosEnLaApp);
  codigos.current = codigosEnLaApp;

  const reiniciar = useCallback(() => {
    setFase('extension');
    setOrigen(null);
    setPaso('Buscando la extensión del navegador…');
    setTotal(0);
    setRevisadas(0);
    setNuevas(0);
    setPrevias([]);
    setResumen(null);
    setError(null);
    setEnganchada(false);
    setMinimizado(false);
    setImportado(null);
    setFuentes([]);
    setFuenteIdx(0);
    setFuenteActual(null);
    setRevisadasTotal(0);
    setAvisoExtension(null);
  }, []);

  const alAvanzar = useCallback((evento) => {
    if (!vivo.current) return;
    const d = evento.datos || {};
    if (d.enganchado) {
      // Nos enganchamos a una corrida que ya estaba en marcha: el primer
      // evento es su foto, no el principio de nada.
      setEnganchada(true);
      setPaso('Ya había una actualización en marcha. Este es su avance.');
      if (d.total) setTotal(d.total);
      if (d.actual) setRevisadas(d.actual);
      return;
    }
    if (evento.nombre === 'importando') {
      // El número de alerta, no solo el contador: así se ve QUÉ está entrando
      // y se puede contrastar con la lista de atrás.
      setPaso(
        `Guardando la N.º ${d.numero_alerta}-${d.anio} en tu lista `
        + `(${d.actual} de ${d.total})…`,
      );
      setRevisadas(d.actual || 0);
      setTotal(d.total || 0);
      setPrevias((lista) => (
        lista.some((x) => x.clave === `${d.anio}-${d.numero_alerta}`)
          ? lista
          : [{
            clave: `${d.anio}-${d.numero_alerta}`,
            numero: d.numero_alerta,
            anio: d.anio,
            tipo: d.tipo,
            titulo: d.titulo,
          }, ...lista].slice(0, MAX_PREVIAS)
      ));
      return;
    }
    if (evento.nombre === 'inicio' && Array.isArray(d.fuentes)) {
      setFuentes(d.fuentes);
    }
    if (evento.nombre === 'fuente_inicio') {
      setFuenteActual(d.fuente);
      setFuentes((lista) => {
        const idx = lista.indexOf(d.fuente);
        setFuenteIdx(idx >= 0 ? idx : 0);
        return lista;
      });
      // El contador arranca de cero en cada fuente; el acumulado no.
      setRevisadas(0);
      setTotal(0);
    }
    if (evento.nombre === 'fuente_fin') {
      setFuenteIdx((i) => i + 1);
    }
    setPaso(textoDeEvento(evento));
    if (evento.nombre === 'descubiertas') setTotal(d.total || 0);
    if (evento.nombre === 'alerta') {
      setRevisadas(d.actual || 0);
      setTotal(d.total || 0);
      setRevisadasTotal((n) => n + 1);
      if (d.estado === 'nueva') {
        setNuevas((n) => n + 1);
        setPrevias((lista) => [
          {
            clave: `${d.anio}-${d.numero_alerta}`,
            numero: d.numero_alerta,
            anio: d.anio,
            tipo: d.tipo,
            titulo: d.titulo,
          },
          ...lista,
        ].slice(0, MAX_PREVIAS));
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    vivo.current = true;
    reiniciar();
    const control = new AbortController();
    abortador.current = control;

    (async () => {
      // 1. La extensión. No responde «no estoy»: se resuelve por espera.
      const conExtension = await intentarExtension();
      if (!vivo.current) return;
      if (conExtension.ok) {
        setOrigen('extension');
        setFase('ok');
        setPaso('Listo.');
        setResumen({ via: 'extension' });
        if (alTerminar.current) alTerminar.current({ via: 'extension' });
        return;
      }
      if (conExtension.motivo === 'extension-fallo') {
        setAvisoExtension(
          (conExtension.datos && conExtension.datos.message)
            || 'La extensión no pudo sincronizar.',
        );
      }

      // 2. El servicio propio.
      if (!apiConfigurada()) {
        setFase('error');
        setError(
          'La extensión no respondió y el servicio de alertas todavía no está '
          + 'configurado en este local. Instala la extensión desde «Configurar '
          + 'alertas», o pide que activen el servicio.',
        );
        return;
      }

      setOrigen('servicio');

      // PRIMERO se traspasa lo que el servicio YA tiene y la lista no.
      //
      // Iba al final, después de sincronizar, y era un error de orden: una
      // corrida completa son minutos, y si el usuario cierra el modal antes
      // —o lo reabre, que aborta la anterior— el traspaso no llega a correr
      // nunca. Las alertas estaban descargadas y seguían sin aparecer.
      //
      // Haciéndolo primero, lo ya descargado entra en segundos y la
      // sincronización solo añade lo que falte.
      try {
        setFase('importando');
        setPaso('Revisando qué falta en tu lista…');
        const previas = await importarALaApp({
          apiFetch: traer.current,
          codigosEnLaApp: codigos.current,
          limite: LOTE_TRASPASO,
          alAvanzar,
          alGuardar: () => {
            // Refresca la lista de atrás cada diez, para verlas aparecer
            // mientras la cola sigue, no solo al final.
            if (alTerminar.current) alTerminar.current({ via: 'servicio', parcial: true });
          },
          senal: control.signal,
        });
        if (!vivo.current) return;
        setImportado(previas);
        if (previas.importadas > 0 && alTerminar.current) {
          // Refresca la lista ya, sin esperar a que termine la sincronización.
          alTerminar.current({ via: 'servicio', parcial: true });
        }
      } catch (err) {
        if (err && err.name === 'AbortError') { setFase('cancelado'); return; }
        if (vivo.current) setImportado({ errores: 1, importadas: 0, candidatas: 0,
          motivo: err && err.message ? String(err.message).slice(0, 180) : null });
      }

      setFase('api');
      setRevisadas(0);
      setTotal(0);
      setPaso('La extensión no respondió. Buscando alertas nuevas…');
      try {
        const total = await sincronizarPorApi({ alAvanzar, senal: control.signal });
        if (!vivo.current) return;
        setResumen({ via: 'servicio', ...total });
        // Aún no es 'ok': queda traspasar a la lista de la aplicación. Marcarlo
        // aquí hacía parpadear «Alertas actualizadas» antes de seguir.
        // Vista previa de lo último publicado, llegue o no algo nuevo: da algo
        // concreto que mirar en vez de un «0 alertas nuevas» a secas.
        try {
          const ultimas = await vistaPrevia({ limite: MAX_PREVIAS, senal: control.signal });
          if (vivo.current && ultimas.length) {
            setPrevias((lista) => (lista.length ? lista : ultimas.map((a) => ({
              clave: `${a.anio}-${a.numero_alerta}`,
              numero: a.numero_alerta,
              anio: a.anio,
              tipo: a.tipo,
              titulo: a.titulo,
            }))));
          }
        } catch { /* la vista previa es un extra: si falla, no se dice nada */ }

        // Traspaso al catálogo de la aplicación. Es el paso que hace que lo
        // sincronizado aparezca de verdad en la pantalla.
        // Segunda pasada SOLO si la sincronización encontró algo nuevo.
        //
        // Si no, la lista de códigos que tenemos aquí ya está obsoleta —no
        // incluye lo que acaba de entrar en la primera pasada— y volveríamos a
        // subir los mismos 25 PDF para que el backend los descarte uno a uno.
        // Varios megas por nada.
        try {
          if (!total || !total.nuevas) {
            setFase('ok');
            setPaso('Listo.');
            if (alTerminar.current) alTerminar.current({ via: 'servicio', ...total });
            return;
          }
          setFase('importando');
          setPaso('Pasando a tu lista lo recién encontrado…');
          setRevisadas(0);
          setTotal(0);
          const llevadas = await importarALaApp({
            apiFetch: traer.current,
            codigosEnLaApp: codigos.current,
            limite: LOTE_TRASPASO,
            alAvanzar,
            senal: control.signal,
          });
          if (!vivo.current) return;
          // Se suma a lo de la primera pasada, no la reemplaza.
          setImportado((antes) => ({
            candidatas: llevadas.candidatas,
            importadas: (antes?.importadas || 0) + llevadas.importadas,
            bloqueadas: (antes?.bloqueadas || 0) + llevadas.bloqueadas,
            errores: (antes?.errores || 0) + llevadas.errores,
            motivo: llevadas.motivo || antes?.motivo || null,
          }));
        } catch (err) {
          if (err && err.name === 'AbortError') { setFase('cancelado'); return; }
          if (vivo.current) setImportado({ errores: 1, importadas: 0, candidatas: 0 });
        }

        setFase('ok');
        setPaso('Listo.');
        if (alTerminar.current) alTerminar.current({ via: 'servicio', ...total });
      } catch (err) {
        if (!vivo.current) return;
        if (err && err.name === 'AbortError') { setFase('cancelado'); return; }
        setFase('error');
        setError(err && err.message ? err.message : 'No se pudo completar.');
      }
    })();

    return () => {
      vivo.current = false;
      control.abort();
    };
    // Solo `open`: ver el comentario de alTerminar. Meter aquí una función
    // del padre reinicia la sincronización en cada render suyo.
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const corriendo = fase === 'extension' || fase === 'api' || fase === 'importando';

  // Porcentaje sobre TODAS las fuentes: las ya terminadas más la fracción de
  // la que va. Con el porcentaje por fuente, la barra llegaba a 100 y volvía a
  // empezar en cada una, que es justo lo que confunde.
  const pct = (() => {
    if (fase === 'ok') return 100;
    if (fase === 'importando') return porcentajeDe(revisadas, total);
    if (fuentes.length > 1) {
      const dentro = total ? Math.min(1, revisadas / total) : 0;
      return Math.min(100, Math.round(((fuenteIdx + dentro) / fuentes.length) * 100));
    }
    return porcentajeDe(revisadas, total);
  })();
  const indeterminada = corriendo && !total && fuentes.length === 0;

  const titulo = corriendo
    ? (enganchada ? 'Actualización en marcha' : 'Actualizando alertas de DIGEMID')
    : fase === 'ok'
      ? 'Alertas actualizadas'
      : fase === 'cancelado'
        ? 'Actualización cancelada'
        : 'No se pudo actualizar';

  const cerrar = () => {
    vivo.current = false;
    if (abortador.current) abortador.current.abort();
    if (alCerrar.current) alCerrar.current();
  };

  // Minimizado: una pastilla flotante con el porcentaje. La sincronización
  // sigue corriendo igual porque el componente nunca se desmonta.
  if (open && minimizado) {
    return (
      <button
        type="button"
        className={corriendo ? 'digemid-sync-pastilla' : 'digemid-sync-pastilla lista'}
        onClick={() => setMinimizado(false)}
        title="Volver a abrir el detalle de la actualización"
      >
        <span className="digemid-sync-pastilla-icono" aria-hidden="true">
          {corriendo ? '⟳' : (fase === 'ok' ? '✓' : '!')}
        </span>
        <span className="digemid-sync-pastilla-txt">
          {corriendo
            ? (indeterminada
            ? 'Actualizando DIGEMID…'
            : `DIGEMID ${pct}%${fase === 'importando' ? ' · guardando' : ''}`)
            : (fase === 'ok'
              ? `DIGEMID: ${nuevas} ${nuevas === 1 ? 'nueva' : 'nuevas'}`
              : 'DIGEMID: revisar')}
        </span>
        {corriendo && !indeterminada && (
          <span className="digemid-sync-pastilla-barra">
            <span style={{ width: `${pct}%` }} />
          </span>
        )}
      </button>
    );
  }

  return (
    <Modal
      open={open}
      title={titulo}
      width="md"
      onClose={corriendo ? () => setMinimizado(true) : cerrar}
      footer={(
        <>
          <Button variant="ghost" onClick={() => setMinimizado(true)}>
            Minimizar
          </Button>
          {corriendo
            ? <Button variant="ghost" onClick={cerrar}>Cancelar</Button>
            : <Button variant="primary" onClick={cerrar}>Cerrar</Button>}
        </>
      )}
    >
      <div className="digemid-sync-panel">
        {avisoExtension && (
          <p className="digemid-sync-origen digemid-sync-aviso-ext">
            La extensión del navegador lo intentó y desistió: {avisoExtension}
            {' '}Se sigue por el servidor.
          </p>
        )}
        {origen && (
          <p className="digemid-sync-origen">
            {origen === 'extension'
              ? 'Se actualizó desde tu navegador.'
              : enganchada
                ? 'Ya había una actualización corriendo. Te mostramos la suya, no arrancamos otra.'
                : 'Se está actualizando desde el servidor del sistema.'}
          </p>
        )}

        <div className="digemid-sync-progreso">
          <div className="digemid-sync-progreso-cifra">
            <strong>{indeterminada ? '—' : `${pct}%`}</strong>
            <span>{paso}</span>
          </div>
          <div
            className={indeterminada ? 'digemid-sync-barra indeterminada' : 'digemid-sync-barra'}
            role="progressbar"
            aria-valuenow={indeterminada ? undefined : pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Avance de la actualización"
          >
            <span style={indeterminada ? undefined : { width: `${pct}%` }} />
          </div>
          {(total > 0 || fuentes.length > 0) && (
            <p className="digemid-sync-detalle">
              {fuentes.length > 1 && fase === 'api' && (
                <>
                  <strong>Fuente {Math.min(fuenteIdx + 1, fuentes.length)} de {fuentes.length}</strong>
                  {fuenteActual ? <> · {nombreFuente(fuenteActual)}</> : null}
                  {' — '}
                </>
              )}
              {total > 0 ? <>{revisadas} de {total} revisadas</> : 'preparando…'}
              {revisadasTotal > 0 && fuentes.length > 1 && (
                <> · {revisadasTotal} en total</>
              )}
              {' · '}{nuevas} {nuevas === 1 ? 'nueva' : 'nuevas'}
            </p>
          )}
        </div>

        {fase === 'ok' && resumen && resumen.via === 'servicio' && (
          <div className="digemid-sync-cifras">
            <div>
              <strong>{resumen.nuevas ?? 0}</strong>
              <span>{(resumen.nuevas ?? 0) === 1
                ? 'nueva en el portal' : 'nuevas en el portal'}</span>
            </div>
            <div>
              <strong>{resumen.vistas ?? 0}</strong>
              <span>revisadas en el portal</span>
            </div>
            {(resumen.errores ?? 0) > 0 && (
              <div className="digemid-sync-cifra-warn">
                <strong>{resumen.errores}</strong>
                <span>no se pudieron leer</span>
              </div>
            )}
          </div>
        )}

        {fase === 'ok' && importado && (() => {
          // `candidatas` son las que el servicio tiene y la lista no; se
          // restan las que acaban de entrar. Antes se restaba 25 fijo, que era
          // el tope, no lo realmente hecho: con dos pasadas daba un número que
          // no cuadraba con nada.
          const faltan = Math.max(0, (importado.candidatas || 0) - (importado.importadas || 0));
          return (
            <div className="digemid-sync-vacio">
              {importado.importadas > 0
                ? <>Se agregaron <strong>{importado.importadas}</strong> alertas a tu lista
                    {importado.bloqueadas > 0
                      ? <> y se bloquearon <strong>{importado.bloqueadas}</strong> lote(s) en tu inventario.</>
                      : '.'}
                  </>
                : importado.candidatas === 0
                  ? (importado.motivo || 'Tu lista ya estaba al día.')
                  : <>No se pudo agregar ninguna a tu lista. {importado.motivo}</>}
              {faltan > 0 && (
                <>
                  {' '}
                  Quedaron <strong>{faltan}</strong> sin agregar
                  {importado.motivo ? <>: {importado.motivo}</> : ' (se detuvo antes de terminar).'}
                  {' '}Entrarán la próxima vez.
                </>
              )}
            </div>
          );
        })()}

        {fase === 'ok' && resumen && resumen.via === 'servicio'
          && (resumen.nuevas ?? 0) === 0 && !importado?.importadas && (
          <p className="digemid-sync-vacio">
            No hay alertas nuevas. Ya tenías todo lo publicado.
          </p>
        )}

        {previas.length > 0 && (
          <div className="digemid-sync-previas">
            <h4>
            {fase === 'importando'
              ? 'Entrando en tu lista'
              : (fase === 'ok' && nuevas === 0 ? 'Últimas alertas publicadas' : 'Lo que va llegando')}
          </h4>
            <ul>
              {previas.map((p) => (
                <li key={p.clave}>
                  <span className="digemid-sync-previa-num">N.º {p.numero}-{p.anio}</span>
                  <Badge type={p.tipo === 'retiro' ? 'danger' : 'warning'}>
                    {nombreTipo(p.tipo)}
                  </Badge>
                  <span className="digemid-sync-previa-txt">{p.titulo || 'Sin detalle'}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {fase === 'ok' && resumen && duracionLegible(resumen.duracionMs) && (
          <p className="digemid-sync-pie">Tardó {duracionLegible(resumen.duracionMs)}.</p>
        )}

        {fase === 'error' && (
          <div className="digemid-sync-aviso">
            <div className="digemid-sync-aviso-icono" aria-hidden="true">!</div>
            <p>{error}</p>
          </div>
        )}

        {fase === 'cancelado' && (
          <p className="digemid-sync-vacio">
            Se detuvo. Lo que alcanzó a guardarse sigue en la lista.
          </p>
        )}

        {corriendo && (
          <p className="digemid-sync-hint">
            Tarda un poco: se revisa una alerta a la vez para no saturar el
            portal. Puedes <strong>minimizar</strong> y seguir trabajando; si
            cancelas, se detiene y lo ya guardado se queda.
          </p>
        )}
      </div>
    </Modal>
  );
}

export default DigemidSyncModal;
