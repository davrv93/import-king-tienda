import React, { useEffect, useState } from 'react';
import { Badge, Button, useToast } from '../core/shared.jsx';
import { CARD, Metric, MetricRow, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import { analyzeFile, commitImport, deleteBatch, fetchBatches } from '../services/digemidImportService.js';

// ══════════════════════════════════════════════════════════════════════════
// Importar datos de DIGEMID
//
// De dónde sale el dato: el script `digemid_top_productos.py` consulta el
// Observatorio de Precios de DIGEMID (MINSA) y deja cinco archivos —catálogo,
// selecciones, detalle, resumen y errores—. Esta pantalla los sube tal cual,
// sin editarlos a mano.
//
// Va en DOS PASOS porque un archivo de detalle trae decenas de miles de filas
// y, una vez adentro, sacarlas es un dolor: primero se ANALIZA (el backend lee
// y valida sin escribir nada) y recién con la previsualización a la vista se
// CONFIRMA. Ver antes de guardar es todo el punto de la pantalla.
// ══════════════════════════════════════════════════════════════════════════

/** Qué es cada archivo y dónde termina guardado. Sale del propio importador. */
const TIPOS = {
  catalogo: {
    icon: '📚', label: 'Catálogo',
    desc: 'Los productos que el script salió a consultar, con su ranking y categoría.',
  },
  selecciones: {
    icon: '🎯', label: 'Selecciones',
    desc: 'Qué producto concreto eligió el script para cada consulta, con su puntaje de coincidencia.',
  },
  detalle: {
    icon: '💊', label: 'Detalle de precios',
    desc: 'Precio por precio, establecimiento por establecimiento. Es el archivo más pesado.',
  },
  resumen: {
    icon: '📊', label: 'Resumen',
    desc: 'Mínimo, máximo, mediana y promedio ya calculados por producto y departamento.',
  },
  errores: {
    icon: '⚠️', label: 'Errores del scraping',
    desc: 'Las consultas que el script no pudo completar. Sirve para saber qué falta.',
  },
};

const ESTADO_BADGE = { ok: 'success', pendiente: 'warning', error: 'danger' };

/** Fecha legible sin arrastrar dependencias: acepta ISO 8601 y "Y-m-d H:i:s". */
const fecha = (v, conHora = false) => {
  if (!v) return '—';
  const d = new Date(String(v).replace(' ', 'T'));
  if (isNaN(d.getTime())) return String(v).slice(0, conHora ? 16 : 10);
  return d.toLocaleDateString('es-PE', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    ...(conHora ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
};

/**
 * Celda de la muestra. Las filas del JSON de selecciones traen objetos
 * anidados (`candidato`), así que se serializan y se recortan: la muestra es
 * para reconocer el archivo de un vistazo, no para leerlo completo.
 */
const celda = (v) => {
  if (v === null || v === undefined || v === '') return '—';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.length > 90 ? s.slice(0, 90) + '…' : s;
};

/** Lista de chips (columnas, códigos de departamento). */
function Chips({ items, tone = 'var(--line)', vacio = 'ninguna' }) {
  if (!items || !items.length) return <span className="muted" style={{ fontSize: 11.5 }}>{vacio}</span>;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 5 }}>
      {items.map((c) => (
        <span key={c} style={{
          fontSize: 11, fontFamily: 'ui-monospace, monospace', padding: '2px 7px',
          borderRadius: 6, border: `1px solid ${tone}`,
          background: `color-mix(in srgb, ${tone} 12%, var(--panel))`,
        }}>{c}</span>
      ))}
    </div>
  );
}

/**
 * `embed`: la vista ya no tiene entrada propia en el sidebar — vive como
 * pestaña de «Precios de Mercado». Embebida esconde su encabezado grande
 * (el contexto lo da la pestaña) y deja solo el botón de actualizar.
 */
export function DigemidImportView({ toast: toastProp, navigate, embed = false }) {
  const fallbackToast = useToast?.();
  const toast = toastProp || fallbackToast?.toast || (() => {});

  const [analisis, setAnalisis] = useState(null);   // paso 1: previsualización
  // Un ZIP con varios archivos obliga a preguntar cuál importar: cada uno va a
  // una tabla distinta. El backend devuelve la lista y el token de la subida,
  // así que elegir NO vuelve a subir el archivo.
  const [zip, setZip] = useState(null);
  const [resultado, setResultado] = useState(null); // paso 2: qué se guardó
  const [error, setError] = useState(null);
  const [analizando, setAnalizando] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  // Avance de la importación por tramos: {hechas, total} para la barra.
  const [avance, setAvance] = useState(null);
  // Lote que se va a borrar: primero se pregunta al backend cuánto se borraría
  // y se muestra, después se ejecuta. Borrar no puede ser un clic distraído.
  const [porBorrar, setPorBorrar] = useState(null);
  const [borrando, setBorrando] = useState(false);
  const [lotes, setLotes] = useState([]);
  const [gate, setGate] = useState(false);

  const cargarLotes = async () => {
    try {
      const r = await fetchBatches();
      setLotes(r?.items || []);
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      // El historial es contexto, no la función principal: si falla, la
      // importación tiene que seguir siendo usable.
      toast('No se pudo cargar el historial de lotes: ' + e.message, 'warning');
    }
  };

  // El efecto va DESPUÉS de todos los estados que referencia (evita el TDZ).
  useEffect(() => { cargarLotes(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  /** Elegir qué archivo del ZIP analizar. Reusa el token: no resube nada. */
  const elegirDelZip = async (entrada) => {
    setAnalizando(true); setError(null);
    try {
      const r = await analyzeFile(null, { entrada, token: zip.token, nombreArchivo: zip.nombre_archivo });
      setAnalisis(r); setZip(null);
      toast(`«${entrada.split('/').pop()}»: ${num(r.cantidad_filas)} filas leídas.`, 'success');
    } catch (err) {
      if (isGate(err)) { setGate(true); return; }
      setError(err.message);
    } finally { setAnalizando(false); }
  };

  /** Paso 1 de borrar: preguntar qué se llevaría por delante. */
  const pedirBorrado = async (lote) => {
    try {
      const r = await deleteBatch(lote.id);
      setPorBorrar({ ...r, lote });
    } catch (err) {
      if (isGate(err)) { setGate(true); return; }
      toast('No se pudo consultar el lote: ' + err.message, 'warning');
    }
  };

  /** Paso 2: ejecutar. */
  const confirmarBorrado = async () => {
    if (!porBorrar) return;
    setBorrando(true);
    try {
      const r = await deleteBatch(porBorrar.lote.id, { confirmar: true });
      toast(r.mensaje, 'success');
      setPorBorrar(null);
      cargarLotes();
    } catch (err) {
      if (isGate(err)) { setGate(true); return; }
      toast('No se pudo borrar: ' + err.message, 'warning');
    } finally { setBorrando(false); }
  };

  // ── Paso 1 ───────────────────────────────────────────────────────────────
  const elegirArchivo = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';   // permite reintentar el MISMO archivo tras un error
    if (!file) return;

    setAnalizando(true); setError(null); setResultado(null); setAnalisis(null); setZip(null);
    try {
      const r = await analyzeFile(file);
      // ZIP con varios archivos: no se importa a ciegas, se pregunta cuál.
      if (r.requiere_seleccion) { setZip(r); toast(r.mensaje, 'info'); return; }
      setAnalisis(r);
      if (r.filas_invalidas > 0) {
        toast(`Leí ${num(r.cantidad_filas)} filas; ${num(r.filas_invalidas)} tienen observaciones.`, 'warning');
      } else {
        toast(`Archivo leído: ${num(r.cantidad_filas)} filas listas para importar.`, 'success');
      }
    } catch (err) {
      if (isGate(err)) { setGate(true); return; }
      setError(err.message);
    } finally {
      setAnalizando(false);
    }
  };

  // ── Paso 2 ───────────────────────────────────────────────────────────────
  /**
   * Confirma la importación recorriendo TRAMOS.
   *
   * El backend procesa ~100.000 filas por petición y responde dónde quedó. Se
   * repite hasta terminar. Antes era una sola petición de varios minutos que
   * moría con 504 sin decir qué había alcanzado a guardar; así cada llamada
   * dura ~30 s, se ve el avance y el lote queda consistente si algo se corta.
   */
  const confirmar = async () => {
    if (!analisis) return;
    setConfirmando(true); setError(null);
    const total = analisis.cantidad_filas || 0;
    setAvance({ hechas: 0, total });

    try {
      let offset = 0;
      let batchId = null;
      let ultima = null;

      // Tope de vueltas: si algo no avanzara, mejor cortar que girar sin fin.
      for (let vuelta = 0; vuelta < 1000; vuelta++) {
        const r = await commitImport({
          token: analisis.token,
          tipo_archivo: analisis.tipo_archivo,
          nombre_archivo: analisis.nombre_archivo,
          entrada: analisis.entrada || null,
          cantidad_filas: total,
          offset,
          import_batch_id: batchId,
        });
        ultima = r;
        batchId = r.import_batch_id;
        setAvance({ hechas: r.registros_insertados + r.registros_con_error, total });

        if (r.terminado) break;
        if (r.siguiente_offset === null || r.siguiente_offset === offset) {
          throw new Error('La importación dejó de avanzar; se detuvo para no repetir el mismo tramo.');
        }
        offset = r.siguiente_offset;
      }

      setResultado(ultima);
      setAnalisis(null);   // el token ya se consumió: la previsualización caducó
      toast(`Lote #${ultima.import_batch_id}: ${num(ultima.registros_insertados)} registros guardados.`, 'success');
      cargarLotes();
    } catch (err) {
      if (isGate(err)) { setGate(true); return; }
      setError(err.message);
      cargarLotes();   // el lote parcial queda visible en el historial
    } finally {
      setConfirmando(false);
      setAvance(null);
    }
  };

  const cancelar = () => {
    setAnalisis(null); setError(null);
    toast('Importación cancelada. No se guardó nada.', 'info');
  };

  if (gate) return <NotInstalled icon="📥" title="Importar datos de DIGEMID" navigate={navigate} />;

  const t = analisis ? (TIPOS[analisis.tipo_archivo] || { icon: '📄', label: analisis.tipo_archivo, desc: '' }) : null;
  const cols = analisis?.muestra?.length ? Object.keys(analisis.muestra[0]) : [];
  const adicionales = new Set(analisis?.columnas_adicionales || []);

  return (
    <div className="grid-12">
      {/* ── Encabezado + selector de archivo ───────────────────────────────── */}
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            {embed ? (
              <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                Sube los archivos que genera tu script <code>digemid_top_productos.py</code> con los precios del
                Observatorio de DIGEMID (MINSA).
              </p>
            ) : (
              <>
                <h2 style={{ margin: 0 }}>📥 Importar datos de DIGEMID</h2>
                <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
                  Los archivos que genera tu script <code>digemid_top_productos.py</code> con los precios del
                  Observatorio de DIGEMID (MINSA).
                </p>
              </>
            )}
          </div>
          <Button size="sm" onClick={cargarLotes}>↻ Actualizar historial</Button>
        </div>

        <div style={{ ...CARD, marginTop: 14, background: 'color-mix(in srgb, var(--info) 7%, var(--panel-2))' }}>
          <strong style={{ fontSize: 13 }}>Paso 1 · Elige el archivo</strong>
          <p style={{ fontSize: 12, margin: '6px 0 10px', lineHeight: 1.6 }}>
            Acepta los cinco que produce el script: <code>_catalogo.csv</code>, <code>_selecciones.json</code>,{' '}
            <code>_detalle.csv</code>, <code>_resumen.csv</code> y <code>_errores.csv</code>. El tipo se
            reconoce por el nombre y, si lo renombraste al descargarlo, por sus encabezados.
          </p>

          <label style={{
            display: 'inline-block', fontSize: 12.5, fontWeight: 700, color: '#fff',
            background: analizando ? 'var(--muted)' : 'var(--primary)', borderRadius: 8,
            padding: '9px 16px', cursor: analizando ? 'default' : 'pointer',
          }}>
            {analizando ? 'Leyendo y validando el archivo…' : '📄 Elegir archivo (.csv o .json)'}
            <input type="file" accept=".csv,.json,.gz,.zip" onChange={elegirArchivo} disabled={analizando} style={{ display: 'none' }} />
          </label>

          <p className="muted" style={{ fontSize: 10.5, margin: '8px 0 0', lineHeight: 1.5 }}>
            Elegir un archivo <strong>no guarda nada todavía</strong>: primero verás qué entendió el sistema y
            recién entonces decides si lo importas.
          </p>
        </div>

        {error && (
          <div style={{ ...CARD, marginTop: 10, background: 'color-mix(in srgb, var(--danger) 10%, var(--panel))' }}>
            <strong style={{ fontSize: 12.5 }}>No se pudo continuar</strong>
            <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.5 }}>{error}</p>
          </div>
        )}
      </section>

      {/* ── Previsualización (paso 1) ───────────────────────────────────────── */}

      {/* ZIP con varios archivos: se pregunta cuál importar. Elegir NO vuelve a
          subir el archivo — el backend lo tiene guardado con su token. */}
      {zip && (
        <section className="panel span-12">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>🗜️ ¿Cuál de los archivos del ZIP importamos?</h3>
          <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>{zip.mensaje}</p>
          <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
            {(zip.entradas || []).map((e) => (
              <button
                key={e.nombre}
                onClick={() => elegirDelZip(e.nombre)}
                disabled={analizando || !e.tipo}
                style={{
                  ...CARD, textAlign: 'left', cursor: e.tipo ? 'pointer' : 'not-allowed',
                  opacity: e.tipo ? 1 : 0.55, borderLeft: `4px solid ${e.tipo ? 'var(--primary)' : 'var(--line-strong)'}`,
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10,
                }}
              >
                <span>
                  <strong style={{ fontSize: 12.5 }}>{e.nombre.split('/').pop()}</strong>
                  <span className="muted" style={{ fontSize: 11.5, display: 'block', marginTop: 2 }}>
                    {e.tipo
                      ? `Se reconoce como «${e.tipo}»`
                      : 'No se reconoce como ninguno de los archivos de digemid_top_productos.py'}
                  </span>
                </span>
                <span className="muted" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                  {e.bytes > 1048576 ? `${(e.bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(e.bytes / 1024))} KB`}
                </span>
              </button>
            ))}
          </div>
          <p className="muted" style={{ fontSize: 10.5, marginTop: 8 }}>
            Cada archivo se importa por separado porque va a una tabla distinta. Al terminar uno,
            vuelve a elegir el ZIP y toma el siguiente — no se vuelve a subir, ya está en el servidor.
          </p>
        </section>
      )}

      {analisis && (
        <section className="panel span-12">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 15 }}>Paso 2 · Revisa antes de guardar</h3>
              <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>
                Esto es lo que el sistema entendió del archivo. <strong>Todavía no se ha escrito nada</strong> en
                la base de datos.
              </p>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 13, fontWeight: 800 }}>{t.icon} {t.label}</div>
              <div className="muted" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{analisis.nombre_archivo}</div>
            </div>
          </div>

          {t.desc && <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>{t.desc}</p>}

          {/* Mismo archivo ya importado: no se bloquea, pero tiene que doler a
              la vista — reimportar NO pisa el lote anterior, lo duplica. */}
          {analisis.ya_importado && (
            <div style={{
              ...CARD, marginTop: 12,
              background: 'color-mix(in srgb, var(--warning) 14%, var(--panel-2))',
              border: '1px solid color-mix(in srgb, var(--warning) 45%, transparent)',
            }}>
              <strong style={{ fontSize: 13 }}>🟠 Este archivo exacto ya se importó antes</strong>
              <p style={{ fontSize: 12.5, margin: '5px 0 0', lineHeight: 1.55 }}>{analisis.ya_importado.aviso}</p>
              <p className="muted" style={{ fontSize: 11.5, margin: '6px 0 0' }}>
                Lote anterior: <strong>#{analisis.ya_importado.batch_id}</strong> · importado el{' '}
                {fecha(analisis.ya_importado.fecha, true)}
              </p>
            </div>
          )}

          <div style={{ marginTop: 12 }}>
            <MetricRow>
              <Metric label="Filas en el archivo" value={num(analisis.cantidad_filas)} />
              <Metric label="Filas válidas" value={num(analisis.filas_validas)} tone="var(--success)" />
              <Metric
                label="Filas con observación"
                value={num(analisis.filas_invalidas)}
                tone={analisis.filas_invalidas > 0 ? 'var(--warning)' : 'var(--text)'}
                hint={analisis.filas_invalidas > 0 ? 'No frenan la importación' : 'Ninguna'}
              />
              <Metric label="Productos encontrados" value={num(analisis.productos)} />
              <Metric
                label="Departamentos"
                value={num((analisis.departamentos || []).length)}
                hint={(analisis.departamentos || []).length ? 'Códigos del archivo' : 'El archivo no los trae'}
              />
              <Metric
                label="Fecha de captura"
                value={analisis.fecha_captura ? fecha(analisis.fecha_captura.desde) : '—'}
                hint={analisis.fecha_captura
                  ? (analisis.fecha_captura.desde === analisis.fecha_captura.hasta
                      ? 'Un solo día'
                      : `hasta ${fecha(analisis.fecha_captura.hasta)}`)
                  : 'Este tipo de archivo no la trae'}
              />
            </MetricRow>
          </div>

          {/* Columnas: si el MINSA o el script cambian los encabezados, esto lo
              delata acá y no después, con la data ya adentro. */}
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', marginTop: 12 }}>
            <div style={CARD}>
              <strong style={{ fontSize: 12.5 }}>
                ✅ Columnas reconocidas ({num((analisis.columnas_reconocidas || []).length)})
              </strong>
              <p className="muted" style={{ fontSize: 11, margin: '3px 0 0' }}>
                Cada una va a su campo propio en la base.
              </p>
              <Chips items={analisis.columnas_reconocidas} tone="var(--success)" vacio="ninguna" />
            </div>
            <div style={CARD}>
              <strong style={{ fontSize: 12.5 }}>
                ➕ Columnas adicionales ({num((analisis.columnas_adicionales || []).length)})
              </strong>
              <p className="muted" style={{ fontSize: 11, margin: '3px 0 0', lineHeight: 1.5 }}>
                {analisis.tipo_archivo === 'detalle'
                  ? 'No tienen campo propio, así que se guardan tal cual dentro de datos_adicionales. No se pierden.'
                  : 'Este tipo de archivo no tiene un cajón para columnas extra: se leen pero no se guardan.'}
              </p>
              <Chips items={analisis.columnas_adicionales} tone="var(--info)" vacio="ninguna: el archivo trae exactamente lo esperado" />
            </div>
          </div>

          {(analisis.departamentos || []).length > 0 && (
            <div style={{ ...CARD, marginTop: 10 }}>
              <strong style={{ fontSize: 12.5 }}>📍 Departamentos encontrados</strong>
              <p className="muted" style={{ fontSize: 11, margin: '3px 0 0' }}>
                Códigos de dos dígitos, tal como vienen en el archivo.
              </p>
              <Chips items={analisis.departamentos} tone="var(--muted)" />
            </div>
          )}

          {/* Filas con observación: se avisa, NO se bloquea. */}
          {analisis.filas_invalidas > 0 && (
            <div style={{ ...CARD, marginTop: 10, background: 'color-mix(in srgb, var(--warning) 9%, var(--panel-2))' }}>
              <strong style={{ fontSize: 12.5 }}>
                ⚠️ {num(analisis.filas_invalidas)} fila(s) con observaciones
              </strong>
              <p style={{ fontSize: 12, margin: '5px 0 0', lineHeight: 1.55 }}>
                No pierdes el archivo por esto. El importador guarda las {num(analisis.filas_validas)} filas
                buenas y anota cada fila problemática con su número de línea y el motivo, para que puedas
                revisarlas después.
              </p>
              {(analisis.errores_muestra || []).length > 0 && (
                <>
                  <p className="muted" style={{ fontSize: 11, margin: '8px 0 4px' }}>
                    Primeras {num(analisis.errores_muestra.length)}:
                  </p>
                  <ul style={{ fontSize: 11.5, margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
                    {analisis.errores_muestra.map((e, i) => (
                      <li key={i}>
                        <strong>Fila {e.fila}</strong> — {(e.motivos || []).join(' · ')}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          {/* Muestra: columnas dinámicas porque cada tipo de archivo tiene las
              suyas y el JSON de selecciones ni siquiera es tabular. */}
          {cols.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 13 }}>👀 Muestra de las primeras {num(analisis.muestra.length)} filas</strong>
                <span className="muted" style={{ fontSize: 11 }}>
                  de {num(analisis.cantidad_filas)} · las columnas en azul irían a datos_adicionales
                </span>
              </div>
              <div style={{ overflowX: 'auto', marginTop: 6, border: '1px solid var(--line)', borderRadius: 10 }}>
                <table style={{ borderCollapse: 'collapse', fontSize: 11.5, whiteSpace: 'nowrap' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: 'var(--muted)', background: 'var(--panel-2)' }}>
                      <th style={{ padding: '6px 8px' }}>#</th>
                      {cols.map((c) => (
                        <th key={c} style={{
                          padding: '6px 8px', fontFamily: 'ui-monospace, monospace', fontWeight: 700,
                          color: adicionales.has(c) ? 'var(--info)' : 'var(--muted)',
                        }}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {analisis.muestra.map((fila, i) => (
                      <tr key={i} style={{ borderTop: '1px solid var(--line)' }}>
                        {/* +2: el archivo tiene encabezado y las líneas se cuentan desde 1 */}
                        <td className="muted" style={{ padding: '5px 8px', fontVariantNumeric: 'tabular-nums' }}>{i + 2}</td>
                        {cols.map((c) => (
                          <td key={c} style={{ padding: '5px 8px' }} title={celda(fila[c])}>{celda(fila[c])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Confirmar: deshabilitado mientras sube, porque un detalle puede
              traer decenas de miles de filas y el doble clic sería otro lote. */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 14 }}>
            <Button variant="primary" onClick={confirmar} disabled={confirmando}>
              {confirmando
                ? `⏳ Importando ${num(analisis.cantidad_filas)} filas…`
                : `✔ Confirmar importación de ${num(analisis.cantidad_filas)} filas`}
            </Button>
            <Button onClick={cancelar} disabled={confirmando}>Cancelar</Button>
          </div>

          {/* Barra de avance: con casi un millón de filas, un spinner mudo
              durante varios minutos no distingue "trabajando" de "colgado". */}
          {avance && (
            <div style={{ marginTop: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 4 }}>
                <span className="muted">
                  {num(avance.hechas)} de {num(avance.total)} filas
                </span>
                <span style={{ fontWeight: 700 }}>
                  {avance.total ? Math.round((avance.hechas / avance.total) * 100) : 0}%
                </span>
              </div>
              <div style={{ height: 8, borderRadius: 99, background: 'var(--muted-bg,#f1f5f9)', overflow: 'hidden' }}>
                <div style={{
                  width: `${avance.total ? Math.min(100, (avance.hechas / avance.total) * 100) : 0}%`,
                  height: '100%', background: 'var(--primary)', transition: 'width .3s',
                }} />
              </div>
              <p className="muted" style={{ fontSize: 10.5, margin: '6px 0 0' }}>
                Se importa por tramos de 100.000 filas. No cierres la pestaña: si se corta, el lote
                queda a medias en el historial y hay que volver a subir el archivo.
              </p>
            </div>
          )}
        </section>
      )}

      {/* ── Resultado (paso 2) ──────────────────────────────────────────────── */}
      {resultado && (
        <section className="panel span-12">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>✅ Importación completada</h3>
          <p className="muted" style={{ fontSize: 12.5, margin: '2px 0 0' }}>
            Lote <strong>#{resultado.import_batch_id}</strong> ·{' '}
            {(TIPOS[resultado.tipo_archivo] || {}).label || resultado.tipo_archivo}
          </p>

          <div style={{ marginTop: 12 }}>
            <MetricRow>
              <Metric label="Insertados" value={num(resultado.registros_insertados)} tone="var(--success)" />
              <Metric
                label="Actualizados"
                value={num(resultado.registros_actualizados)}
                hint="Siempre 0: cada carga es un lote nuevo"
              />
              <Metric
                label="Omitidos"
                value={num(resultado.registros_omitidos)}
                hint="Ya estaban en este lote"
              />
              <Metric
                label="Con error"
                value={num(resultado.registros_con_error)}
                tone={resultado.registros_con_error > 0 ? 'var(--warning)' : 'var(--text)'}
                hint={resultado.registros_con_error > 0 ? 'Quedaron registradas con su línea' : 'Ninguno'}
              />
            </MetricRow>
          </div>

          {resultado.mensaje && (
            <div style={{ ...CARD, marginTop: 12, background: 'color-mix(in srgb, var(--success) 8%, var(--panel-2))' }}>
              <p style={{ fontSize: 12.5, margin: 0, lineHeight: 1.55 }}>{resultado.mensaje}</p>
            </div>
          )}

          <div style={{ marginTop: 12 }}>
            <Button size="sm" onClick={() => setResultado(null)}>Importar otro archivo</Button>
          </div>
        </section>
      )}

      {/* ── Historial ───────────────────────────────────────────────────────── */}
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>🗂️ Lotes importados</h3>
          <span className="muted" style={{ fontSize: 11.5 }}>{num(lotes.length)} lote(s)</span>
        </div>
        <p className="muted" style={{ fontSize: 12, margin: '4px 0 10px' }}>
          Cada carga queda como un lote con su fecha. Nada se pisa: así puedes comparar cómo se movieron los
          precios entre una captura y otra.
        </p>

        {lotes.length === 0 ? (
          <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
            Todavía no has importado ningún archivo. Empieza arriba con el paso 1.
          </p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                  <th style={{ padding: '6px' }}>Lote</th>
                  <th style={{ padding: '6px' }}>Fecha</th>
                  <th style={{ padding: '6px' }}>Archivo</th>
                  <th style={{ padding: '6px' }}>Tipo</th>
                  <th style={{ padding: '6px', textAlign: 'right' }}>Registros</th>
                  <th style={{ padding: '6px', textAlign: 'right' }}>Insertados</th>
                  <th style={{ padding: '6px', textAlign: 'right' }}>Rechazados</th>
                  <th style={{ padding: '6px' }}>Estado</th>
                  <th style={{ padding: '6px' }}></th>
                </tr>
              </thead>
              <tbody>
                {lotes.map((l) => (
                  <tr key={l.id} style={{ borderTop: '1px solid var(--line)' }}>
                    <td style={{ padding: '6px', fontWeight: 700 }}>#{l.id}</td>
                    <td style={{ padding: '6px', whiteSpace: 'nowrap' }}>{fecha(l.fecha_importacion, true)}</td>
                    <td style={{ padding: '6px', overflowWrap: 'anywhere' }}>{l.nombre_archivo}</td>
                    <td style={{ padding: '6px', whiteSpace: 'nowrap' }}>
                      {(TIPOS[l.tipo_archivo] || {}).icon || '📄'}{' '}
                      {(TIPOS[l.tipo_archivo] || {}).label || l.tipo_archivo}
                    </td>
                    <td style={{ padding: '6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                      {num(l.cantidad_registros)}
                    </td>
                    <td style={{ padding: '6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                      {num(l.cantidad_insertados)}
                    </td>
                    <td style={{
                      padding: '6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums',
                      color: l.cantidad_rechazados > 0 ? 'var(--warning)' : undefined,
                    }}>
                      {num(l.cantidad_rechazados)}
                    </td>
                    <td style={{ padding: '6px' }}>
                      <Badge type={ESTADO_BADGE[l.estado] || 'neutral'}>{l.estado}</Badge>
                      {/* El mensaje solo existe cuando el lote falló; ahí sí importa leerlo. */}
                      {l.estado === 'error' && l.mensaje && (
                        <div className="muted" style={{ fontSize: 10, marginTop: 2, maxWidth: 260, whiteSpace: 'normal' }}>
                          {l.mensaje}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '6px', whiteSpace: 'nowrap' }}>
                      {/* Borrar un lote es la forma de deshacer una importación
                          equivocada sin que nadie tenga que entrar al servidor. */}
                      {porBorrar?.lote?.id === l.id ? (
                        /* La confirmación aparece EN la fila, no en un panel
                           lejano: antes estaba arriba de la tabla y quedaba
                           fuera de pantalla, así que el primer clic parecía no
                           hacer nada. */
                        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', whiteSpace: 'nowrap' }}>
                          <span style={{ fontSize: 11, color: 'var(--danger)', fontWeight: 700 }}>
                            ¿Borrar {num(porBorrar.total)}?
                          </span>
                          <button onClick={confirmarBorrado} disabled={borrando}
                            style={{ border: 'none', background: 'var(--danger)', color: '#fff', cursor: 'pointer',
                                     borderRadius: 6, padding: '4px 10px', fontSize: 11.5, fontWeight: 700 }}>
                            {borrando ? '…' : 'Sí'}
                          </button>
                          <button onClick={() => setPorBorrar(null)} disabled={borrando}
                            style={{ border: '1px solid var(--line-strong)', background: 'none', cursor: 'pointer',
                                     borderRadius: 6, padding: '4px 10px', fontSize: 11.5 }}>No</button>
                        </span>
                      ) : (
                        <button
                          onClick={() => pedirBorrado(l)}
                          title={`Borrar el lote #${l.id} y todos sus registros`}
                          style={{
                            border: '1px solid var(--line-strong)', background: 'none', cursor: 'pointer',
                            borderRadius: 7, padding: '4px 9px', fontSize: 11.5, color: 'var(--danger)',
                          }}
                        >🗑️ Borrar</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export default DigemidImportView;
