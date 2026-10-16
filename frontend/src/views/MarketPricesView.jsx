import React, { useEffect, useState } from 'react';
import { Badge, Button, money, useToast } from '../core/shared.jsx';
import { ActionPlan, CARD, ImpactHero, Metric, MetricRow, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import { BarList } from '../components/microapps/charts.jsx';
import { fetchConfig, fetchReport, matchCatalog } from '../services/marketPricesService.js';
import { DigemidImportView } from './DigemidImportView.jsx';
import { DigemidDireccionesView } from './DigemidDireccionesView.jsx';

const OBSERVATORIO_URL = 'https://opm-digemid.minsa.gob.pe/#/consulta-producto';

/**
 * Cómo entra el dato. Va como bloque propio y visible porque la app depende de
 * un paso manual, y esconderlo haría que la pantalla vacía pareciera un error.
 *
 * Por qué manual: la consulta de precios del observatorio está protegida con
 * reCAPTCHA v3. Ese control existe para que la consulta la haga una persona;
 * falsificarlo o cosecharlo sería rodearlo. El propio sitio permite exportar el
 * resultado a Excel, así que el boticario pasa el reCAPTCHA como persona y sube
 * el archivo. Misma data, camino legítimo.
 */
/**
 * De dónde salen los precios.
 *
 * Antes esta pantalla tenía su propio subidor de Excel, en paralelo al módulo
 * «Importar precios DIGEMID». Dos caminos para lo mismo, en dos sitios, y el
 * reporte leyendo una tabla distinta de la que llenaba el otro: quedaba vacío
 * aunque hubieras importado. Ahora hay un solo camino y desde acá se enlaza.
 */
function OrigenDatos({ navigate, onEmparejado, onImportar, toast }) {
  const [emparejando, setEmparejando] = useState(false);

  const emparejar = async () => {
    setEmparejando(true);
    try {
      const r = await matchCatalog();
      toast(r.mensaje, 'success');
      onEmparejado?.();
    } catch (e) {
      toast('No se pudo emparejar: ' + e.message, 'warning');
    } finally { setEmparejando(false); }
  };

  return (
    <div style={{ ...CARD, background: 'color-mix(in srgb, var(--info) 7%, var(--panel-2))' }}>
      <strong style={{ fontSize: 13 }}>📥 De dónde salen estos precios</strong>
      <ol style={{ fontSize: 12, margin: '8px 0 10px', paddingLeft: 20, lineHeight: 1.7 }}>
        <li>Corre tu script <code>digemid_top_productos.py</code> y guarda los archivos que genera.</li>
        <li>Cárgalos en la pestaña <strong>Importar DIGEMID</strong> (el <code>_detalle</code> es el que trae los precios).</li>
        <li>Vuelve acá y pulsa <strong>Emparejar con mi catálogo</strong>.</li>
      </ol>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button variant="primary" onClick={() => (onImportar ? onImportar() : navigate?.('digemid_import'))}>📥 Ir a importar</Button>
        <Button onClick={emparejar} disabled={emparejando}>
          {emparejando ? 'Emparejando…' : '🔗 Emparejar con mi catálogo'}
        </Button>
      </div>
      <p className="muted" style={{ fontSize: 10.5, margin: '8px 0 0', lineHeight: 1.5 }}>
        El emparejamiento es un paso aparte porque es una inferencia por nombre y concentración:
        se puede repetir cuando cambie tu catálogo, sin volver a subir los archivos.
      </p>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// Precios de Mercado (market-prices)
//
// Tu precio contra el que reportan las boticas de tu distrito al Observatorio
// de DIGEMID. El dato es público y oficial, pero tiene dos límites que la
// vista NO esconde:
//
//   · cobertura — si en tu distrito reportan pocas boticas, la "mediana de
//     mercado" dice más del azar que del mercado. Esas filas van marcadas.
//   · emparejamiento — casar tu producto con el del observatorio es una
//     inferencia por nombre y concentración, no un hecho. Cada fila muestra
//     su confianza, porque comparar contra un producto que no es el mismo
//     sería peor que no comparar.
//
// Y el marco importa: estar más caro no está mal por definición. Servicio,
// ubicación y horario también se pagan. Esto dice dónde estás parado, no qué
// precio poner.
// ══════════════════════════════════════════════════════════════════════════

const POSICION = {
  caro:        { label: 'Más caro',    tone: 'var(--danger)',  badge: 'danger' },
  competitivo: { label: 'En línea',    tone: 'var(--success)', badge: 'success' },
  barato:      { label: 'Más barato',  tone: 'var(--info)',    badge: 'info' },
  sin_precio:  { label: 'Sin precio',  tone: 'var(--muted)',   badge: 'neutral' },
};

const CONFIANZA = { alta: 'success', media: 'warning', baja: 'neutral' };

const pct = (v) => `${v > 0 ? '+' : ''}${Number(v || 0).toFixed(1)}%`;

/** De dónde salió mi precio por unidad — para que la fila lo diga sin ocupar espacio. */
const FUENTE_TIP = {
  unidad:   'Tu precio por unidad, tal como está en el catálogo (modo «unidad»).',
  modo:     'Derivado de tu presentación: precio del envase ÷ unidades.',
  texto:    'Derivado del texto de presentación («x N»): precio ÷ N.',
  inferido: 'Tu precio parecía ser de un ENVASE (brecha de más de 6×): se asumió el tamaño del mercado y se dividió. Configura las presentaciones de este producto en el catálogo para afinarlo.',
  asumido:  'Tu catálogo no dice si este precio es por unidad o por envase; se comparó tal cual.',
};

/**
 * Rango del mercado (min — mediana — max) con TU precio encima como punto.
 * Un vistazo dice dónde estás parado sin leer cuatro números por fila.
 */
function RangoPrecio({ min, mediana, max, mi }) {
  const vals = [min, mediana, max, mi].map(Number);
  if (vals.some((v) => !isFinite(v) || v < 0) || max <= 0) return null;
  const lo = Math.min(min, mi), hi = Math.max(max, mi);
  const span = Math.max(hi - lo, 0.0001);
  const pos = (v) => ((v - lo) / span) * 100;
  const tone = mi > mediana * 1.05 ? 'var(--danger)' : mi < mediana * 0.95 ? 'var(--info)' : 'var(--success)';
  return (
    <div
      title={`Mercado: mín ${money(min)} · mediana ${money(mediana)} · máx ${money(max)} — tú: ${money(mi)}`}
      style={{ position: 'relative', height: 14, minWidth: 110, cursor: 'help' }}>
      <span style={{ position: 'absolute', top: 5, left: `${pos(min)}%`, width: `${Math.max(2, pos(max) - pos(min))}%`, height: 4, borderRadius: 99, background: 'var(--line-strong, #cbd5e1)' }} />
      <span style={{ position: 'absolute', top: 2, left: `calc(${pos(mediana)}% - 1px)`, width: 2, height: 10, background: 'var(--muted)' }} />
      <span style={{ position: 'absolute', top: 2, left: `calc(${pos(mi)}% - 5px)`, width: 6, height: 6, borderRadius: '50%', background: tone, border: '2px solid var(--panel)' }} />
    </div>
  );
}

/** Acciones derivadas del propio reporte. Ninguna cifra inventada. */
function accionesDe(k, items, navigate) {
  const acciones = [];
  const caros = items.filter((i) => i.posicion === 'caro' && i.representativo);

  if (caros.length) {
    const peor = caros[0];
    acciones.push({
      icon: '🔺',
      title: `Revisa ${caros.length} producto(s) donde estás por encima del mercado`,
      impact: caros.length, unit: 'productos',
      impact_label: 'Por encima de la mediana:',
      detail: `El de mayor brecha es ${peor.producto}: cobras ${money(peor.mi_precio_unidad ?? peor.mi_precio)} por unidad y la mediana de tu distrito es ${money(peor.mediana)} (${pct(peor.brecha_pct)}). Antes de bajarlo, mira si lo justifica tu servicio o tu ubicación.`,
      cta: 'Ver en el catálogo',
      view: 'catalog',
      onClick: navigate ? () => navigate('catalog') : null,
    });
  }

  const baratos = items.filter((i) => i.posicion === 'barato' && i.representativo);
  if (baratos.length) {
    acciones.push({
      icon: '🔻',
      title: `Estás por debajo del mercado en ${baratos.length} producto(s)`,
      impact: baratos.length, unit: 'productos',
      impact_label: 'Por debajo:',
      detail: 'Puede ser una ventaja buscada, o margen que estás regalando sin necesidad. Contrástalo con el Laboratorio de Precios, que sabe tu costo.',
      cta: 'Ir a Precios',
      view: 'pricing_lab',
      onClick: navigate ? () => navigate('pricing_lab') : null,
    });
  }

  if (k.poca_base > 0) {
    acciones.push({
      icon: '📭',
      title: `${k.poca_base} producto(s) tienen muy pocas boticas con qué compararse`,
      impact: null,
      detail: 'No es un error tuyo: el observatorio depende de que cada botica reporte al MINSA, y en tu zona reportan pocas para esos productos. Sus filas van marcadas y no cuentan para el resumen.',
    });
  }

  return acciones;
}

export function MarketPricesView({ toast: toastProp, navigate, seccionInicial }) {
  const fallbackToast = useToast?.();
  const toast = toastProp || fallbackToast?.toast || (() => {});

  // Un solo acceso en el sidebar: el análisis y la importación DIGEMID viven
  // acá como pestañas (antes eran dos entradas del menú para la misma app).
  const [seccion, setSeccion] = useState(seccionInicial === 'importar' ? 'importar' : 'analisis');
  const [d, setD] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [gate, setGate] = useState(false);
  const [cargando, setCargando] = useState(true);

  // Filtros
  const [q, setQ] = useState('');
  const [posicion, setPosicion] = useState('');
  const [confianza, setConfianza] = useState('');
  const [soloFresco, setSoloFresco] = useState(0);
  const [orden, setOrden] = useState('brecha');

  const cargar = async () => {
    setCargando(true);
    try {
      setD(await fetchReport({ q, posicion, confianza, soloFresco, orden }));
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      toast('No se pudo cargar el reporte: ' + e.message, 'warning');
    } finally { setCargando(false); }
  };

  // El efecto va después de todos los estados que referencia (evita el TDZ que
  // ya nos tumbó una vista entera).
  useEffect(() => { cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ },
    [posicion, confianza, soloFresco, orden]);

  // El distrito solo se usa para redactar las instrucciones de descarga.
  useEffect(() => { fetchConfig().then(setCfg).catch(() => {}); }, []);

  if (gate) return <NotInstalled icon="🏷️" title="Precios de Mercado" navigate={navigate} />;

  // Encabezado + pestañas: compartidos por las dos secciones para que cambiar
  // de una a otra no «salte» de pantalla.
  const cabecera = (
    <section className="panel span-12" style={{ paddingBottom: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: 0 }}>🏷️ Precios de Mercado</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Tu precio contra lo que reportan las boticas de tu distrito al Observatorio de DIGEMID.
          </p>
        </div>
        {seccion === 'analisis' && <Button size="sm" onClick={cargar}>↻ Actualizar</Button>}
      </div>
      <div style={{ display: 'flex', gap: 4, marginTop: 12, borderBottom: '1px solid var(--line)' }}>
        {[['analisis', '📊 Análisis'], ['importar', '📥 Importar DIGEMID'], ['direcciones', '📍 Direcciones']].map(([id, label]) => (
          <button key={id}
            onClick={() => { setSeccion(id); if (id === 'analisis') cargar(); }}
            style={{
              border: 'none', background: 'none', cursor: 'pointer', padding: '8px 14px', fontSize: 13,
              fontWeight: seccion === id ? 800 : 600, color: seccion === id ? 'var(--text)' : 'var(--muted)',
              borderBottom: `2px solid ${seccion === id ? 'var(--primary)' : 'transparent'}`, marginBottom: -1,
            }}>{label}</button>
        ))}
      </div>
    </section>
  );

  if (seccion === 'importar') {
    return (
      <>
        <div className="grid-12">{cabecera}</div>
        <DigemidImportView toast={toastProp} navigate={navigate} embed />
      </>
    );
  }

  if (seccion === 'direcciones') {
    return (
      <div className="grid-12">
        {cabecera}
        <DigemidDireccionesView toast={toastProp} navigate={navigate} />
      </div>
    );
  }

  if (cargando && !d) {
    return (
      <div className="grid-12">
        {cabecera}
        <section className="panel span-12"><p className="muted" style={{ margin: 0 }}>Comparando con tu distrito…</p></section>
      </div>
    );
  }
  if (!d) return <div className="grid-12">{cabecera}</div>;

  const k = d.kpis || {};
  const items = d.items || [];
  const sinDatos = items.length === 0;

  return (
    <div className="grid-12">
      {cabecera}
      <section className="panel span-12">
        {sinDatos ? (
          <div style={{ marginTop: 14 }}>
            <p className="muted" style={{ fontSize: 12.5, margin: '0 0 10px' }}>
              {d.nota || d.resumen}
            </p>
            <OrigenDatos navigate={navigate} onImportar={() => setSeccion('importar')} onEmparejado={cargar} toast={toast} />
          </div>
        ) : (
          <div style={{ marginTop: 14 }}>
            <ImpactHero
              icon="🏷️"
              amount={k.mas_caros}
              unit="productos"
              label="Están por encima de la mediana de tu distrito"
              sub={`Comparados con ${num(k.boticas_distintas)} boticas · brecha típica ${pct(k.brecha_mediana_pct)}`}
              verdict={d.resumen}
              ai={d.ai}
              tone={k.mas_caros > 0 ? 'var(--warning)' : 'var(--success)'}
              explain={{
                title: 'Cómo se compara tu precio',
                formula: 'Para cada producto se toman los precios que las boticas PRIVADAS de tu distrito reportaron al '
                  + 'Observatorio Peruano de Productos Farmacéuticos (MINSA) y se calcula la mediana. Tu precio de lista se '
                  + 'compara contra esa mediana: por encima del 5% cuenta como "más caro", por debajo del -5% como "más barato", '
                  + 'y en medio como "en línea" (una diferencia menor a eso es redondeo, no una decisión de precio). '
                  + 'Solo entran al resumen los productos emparejados con confianza alta o media, y se marcan aparte los que '
                  + 'tienen menos de 5 boticas con que compararse. '
                  + 'OJO: son precios REPORTADOS al MINSA, no necesariamente los de mostrador de hoy.',
                data: k,
              }}
            />
            <ActionPlan actions={accionesDe(k, items, navigate)} title="🎯 Qué haría con esto" />
            <MetricRow>
              <Metric label="Comparados" value={num(k.productos_comparados)} />
              <Metric label="Más caros" value={num(k.mas_caros)} tone="var(--danger)" />
              <Metric label="En línea" value={num(k.competitivos)} tone="var(--success)" />
              <Metric label="Más baratos" value={num(k.mas_baratos)} tone="var(--info)" />
              <Metric label="Base pobre" value={num(k.poca_base)} tone="var(--warning)" hint="Menos de 5 boticas" />
              <Metric label="Boticas" value={num(k.boticas_distintas)} hint="Reportando en tu zona" />
            </MetricRow>
          </div>
        )}
      </section>

      {!sinDatos && (
        <>
          {/* Dónde está la mayor brecha */}
          <section className="panel span-12">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>📊 Dónde tienes la mayor diferencia</h3>
            <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
              Cuánto se aparta tu precio POR UNIDAD de la mediana del distrito, en soles.
              Rojo = cobras más; azul = cobras menos.
            </p>
            <BarList
              items={items.filter((i) => i.posicion !== 'sin_precio').slice(0, 12).map((i) => ({
                label: i.producto,
                value: Math.abs(i.brecha_soles),
                tone: POSICION[i.posicion]?.tone,
                sub: `Tú ${money(i.mi_precio_unidad ?? i.mi_precio)}/unid · mediana ${money(i.mediana)} (${pct(i.brecha_pct)}) · ${i.boticas} boticas`,
              }))}
              formatValue={money}
              vacio="Sin diferencias que mostrar con los filtros actuales."
            />
          </section>

          {/* Tabla con filtros */}
          <section className="panel span-12">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>📋 Reporte producto por producto</h3>
              <span className="muted" style={{ fontSize: 11.5 }}>{items.length} fila(s)</span>
            </div>

            {/* Filtros */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '10px 0 12px', alignItems: 'center' }}>
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') cargar(); }}
                placeholder="Buscar producto…"
                style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--line-strong,#cbd5e1)', minWidth: 200, fontSize: 12.5 }}
              />
              <select value={posicion} onChange={(e) => setPosicion(e.target.value)}
                style={{ padding: '6px 8px', borderRadius: 8, border: '1px solid var(--line-strong,#cbd5e1)', fontSize: 12.5 }}>
                <option value="">Toda posición</option>
                <option value="caro">Solo más caros</option>
                <option value="competitivo">Solo en línea</option>
                <option value="barato">Solo más baratos</option>
              </select>
              <select value={confianza} onChange={(e) => setConfianza(e.target.value)}
                style={{ padding: '6px 8px', borderRadius: 8, border: '1px solid var(--line-strong,#cbd5e1)', fontSize: 12.5 }}>
                <option value="">Confianza alta y media</option>
                <option value="alta">Solo confianza alta</option>
                <option value="media">Solo confianza media</option>
                <option value="baja">Solo confianza baja</option>
              </select>
              <select value={orden} onChange={(e) => setOrden(e.target.value)}
                style={{ padding: '6px 8px', borderRadius: 8, border: '1px solid var(--line-strong,#cbd5e1)', fontSize: 12.5 }}>
                <option value="brecha">Ordenar por brecha</option>
                <option value="precio">Por mi precio</option>
                <option value="boticas">Por nº de boticas</option>
                <option value="producto">Por nombre</option>
              </select>
              <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 5 }}>
                <input type="checkbox" checked={!!soloFresco} onChange={(e) => setSoloFresco(e.target.checked ? 1 : 0)} />
                Solo reportes de los últimos 6 meses
              </label>
              <Button size="sm" onClick={cargar}>Aplicar</Button>
            </div>

            <p className="muted" style={{ fontSize: 11, margin: '0 0 8px' }}>
              Todos los precios son <strong>por unidad</strong>: el tuyo se normaliza con tus presentaciones y el del
              mercado con las fracciones del envase que reporta DIGEMID. El punto de color es tu precio dentro del
              rango del mercado (la marca gris es la mediana).
            </p>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 720 }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                    <th style={{ padding: '6px' }}>Producto</th>
                    <th style={{ padding: '6px', textAlign: 'right' }}>Mi precio /unid</th>
                    <th style={{ padding: '6px' }}>Mercado (mín · mediana · máx)</th>
                    <th style={{ padding: '6px', textAlign: 'right' }}>Brecha</th>
                    <th style={{ padding: '6px', textAlign: 'right' }}>Boticas</th>
                    <th style={{ padding: '6px' }}>Confianza</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => {
                    const miU = i.mi_precio_unidad ?? i.mi_precio;
                    const fuente = i.mi_precio_fuente || 'asumido';
                    const emp = i.empaque;
                    return (
                      <tr key={i.id} style={{ borderTop: '1px solid var(--line)', opacity: i.representativo ? 1 : 0.65 }}>
                        <td style={{ padding: '7px 6px', maxWidth: 260 }}>
                          <div style={{ fontWeight: 600 }}>{i.producto}</div>
                          {i.mi_presentacion && (
                            <div className="muted" style={{ fontSize: 10 }}>{i.mi_presentacion}</div>
                          )}
                          {/* Envase contra envase: tu caja vs la del mercado que se asimila. */}
                          {emp && emp.brecha_pct !== null && (
                            <div style={{ fontSize: 10.5, marginTop: 2, color: emp.brecha_pct > 5 ? 'var(--danger)' : emp.brecha_pct < -5 ? 'var(--info)' : 'var(--success)' }}
                              title={emp.mismo_tamano ? 'Mismo tamaño de envase en ambos lados' : `Envases distintos (tú x${emp.mis_unidades}, mercado x${emp.unidades_mercado}): la brecha se calcula por unidad de cada envase`}>
                              📦 {emp.mi_modo} x{emp.mis_unidades} {money(emp.mi_precio)} vs mercado x{emp.unidades_mercado} {money(emp.mediana)} ({pct(emp.brecha_pct)}{emp.mismo_tamano ? '' : ' ≈'})
                            </div>
                          )}
                          {!i.representativo && (
                            <div className="muted" style={{ fontSize: 10 }}>
                              ⚠️ solo {i.boticas} botica(s): poco representativo
                            </div>
                          )}
                          {i.opm_nombre && i.confianza !== 'alta' && (
                            <div className="muted" style={{ fontSize: 10 }}>vs. «{i.opm_nombre}»</div>
                          )}
                        </td>
                        <td style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <span style={{ fontWeight: 800, fontSize: 13 }}>{money(miU)}</span>
                          {fuente !== 'unidad' && (
                            <span title={FUENTE_TIP[fuente]} style={{ cursor: 'help', marginLeft: 3, fontWeight: 800, color: fuente === 'inferido' || fuente === 'asumido' ? 'var(--warning)' : 'var(--muted)' }}>≈</span>
                          )}
                          {Number(i.mi_precio) > 0 && Math.abs(Number(i.mi_precio) - Number(miU)) > 0.005 && (
                            <div className="muted" style={{ fontSize: 10 }}>lista {money(i.mi_precio)}</div>
                          )}
                        </td>
                        <td style={{ padding: '7px 6px', minWidth: 150 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <RangoPrecio min={i.minimo} mediana={i.mediana} max={i.maximo} mi={miU} />
                            <span style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{money(i.mediana)}</span>
                          </div>
                          <div className="muted" style={{ fontSize: 10 }}>{money(i.minimo)} – {money(i.maximo)}</div>
                        </td>
                        <td style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ fontWeight: 800, color: POSICION[i.posicion]?.tone }}>{i.posicion === 'sin_precio' ? '—' : pct(i.brecha_pct)}</div>
                          <Badge type={POSICION[i.posicion]?.badge || 'neutral'}>{POSICION[i.posicion]?.label || i.posicion}</Badge>
                        </td>
                        <td style={{ padding: '7px 6px', textAlign: 'right' }}>{num(i.boticas)}</td>
                        <td style={{ padding: '7px 6px' }}>
                          <Badge type={CONFIANZA[i.confianza] || 'neutral'}>{i.confianza}</Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {items.length === 0 && (
              <p className="muted" style={{ fontSize: 12.5, marginTop: 10 }}>
                Ningún producto cumple estos filtros. Prueba quitando alguno.
              </p>
            )}
          </section>
        </>
      )}

      {/* Volver a cargar más productos: la app se llena por partes. */}
      {!sinDatos && (
        <section className="panel span-12">
          <OrigenDatos navigate={navigate} onImportar={() => setSeccion('importar')} onEmparejado={cargar} toast={toast} />
        </section>
      )}

      {/* Cómo leer esto — nunca al pie escondido */}
      {(d.avisos || []).length > 0 && (
        <section className="panel span-12">
          <div style={{ ...CARD, background: 'color-mix(in srgb, var(--warning) 9%, var(--panel-2))' }}>
            <strong style={{ fontSize: 12.5 }}>⚠️ Cómo leer este reporte</strong>
            <ul style={{ fontSize: 12, margin: '6px 0 0', paddingLeft: 18, lineHeight: 1.6 }}>
              {d.avisos.map((a, i) => <li key={i}>{a}</li>)}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}

export default MarketPricesView;
