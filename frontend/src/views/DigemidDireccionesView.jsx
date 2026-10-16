import React, { useCallback, useEffect, useState } from 'react';
import { Badge, Button, useToast } from '../core/shared.jsx';
import { CARD, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import { fetchEstablecimientos, regeocodeEstablecimiento } from '../services/digemidImportService.js';

// ══════════════════════════════════════════════════════════════════════════
// Direcciones — las boticas del observatorio DIGEMID ya geocodificadas.
//
// La importación trae la dirección en texto; Google la resuelve UNA vez a
// lat/lng y queda cacheada. Esta pestaña muestra ese resultado: qué botica,
// dónde queda, con qué precisión y un enlace directo al mapa. La precisión
// importa: solo ROOFTOP/RANGE/GEOMETRIC sirven para decir "a X metros"; las
// APPROXIMATE son el centro del distrito y se marcan como tales.
// ══════════════════════════════════════════════════════════════════════════

const PRECISION = {
  ROOFTOP:            { label: 'Exacta',        tone: 'success' },
  RANGE_INTERPOLATED: { label: 'Interpolada',   tone: 'info' },
  GEOMETRIC_CENTER:   { label: 'Centro geom.',  tone: 'info' },
  APPROXIMATE:        { label: 'Aprox. distrito', tone: 'warning' },
};
const ESTADO = {
  ok:            { label: 'Ubicada',      tone: 'success' },
  sin_resultado: { label: 'Sin resultado', tone: 'warning' },
  error:         { label: 'Error',        tone: 'danger' },
};

const inp = {
  fontSize: 12.5, padding: '8px 10px', borderRadius: 8, width: '100%', boxSizing: 'border-box',
  border: '1px solid var(--line-strong)', background: 'var(--panel)', color: 'var(--text)',
};

const mapsUrl = (r) =>
  r.lat && r.lng
    ? `https://www.google.com/maps/search/?api=1&query=${r.lat},${r.lng}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(r.direccion_formateada || r.direccion || r.nombre)}`;

export function DigemidDireccionesView({ toast: toastProp, navigate }) {
  const fallback = useToast?.();
  const toast = toastProp || fallback?.toast || (() => {});

  const [res, setRes] = useState(null);
  const [page, setPage] = useState(1);
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [estado, setEstado] = useState('');
  const [distrito, setDistrito] = useState('');
  const [soloUtiles, setSoloUtiles] = useState(false);
  const [loading, setLoading] = useState(true);
  const [gate, setGate] = useState(false);
  const [editing, setEditing] = useState(null);   // cod_estab en edición
  const [editText, setEditText] = useState('');
  const [saving, setSaving] = useState(false);

  const startEdit = (r) => { setEditing(r.cod_estab); setEditText(r.direccion || r.direccion_formateada || ''); };
  const cancelEdit = () => { setEditing(null); setEditText(''); };

  /** Recalcula UNA botica con la dirección corregida. Gasta 1 llamada a Google. */
  const saveEdit = async (r) => {
    const dir = editText.trim();
    if (dir.length < 5) { toast('Escribe una dirección más completa (avenida, número, distrito).', 'warning'); return; }
    setSaving(true);
    try {
      const res2 = await regeocodeEstablecimiento({ cod_estab: r.cod_estab, direccion: dir });
      if (res2?.ok) {
        // Actualiza la fila en vivo, sin recargar toda la lista.
        setRes((prev) => prev && ({
          ...prev,
          data: prev.data.map((x) => x.cod_estab === r.cod_estab
            ? { ...x, direccion: res2.direccion, direccion_formateada: res2.direccion_formateada,
                lat: res2.lat, lng: res2.lng, precision: res2.precision, estado: 'ok', mensaje: 'editada_manual' }
            : x),
        }));
        const p = PRECISION[res2.precision];
        toast(`Recalculada: ${p ? p.label : res2.precision}${res2.util ? ' · sirve para distancia' : ''}.`, 'success');
        cancelEdit();
      } else {
        toast(res2?.message || 'Google no pudo ubicar esa dirección.', 'warning');
      }
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      toast('No se pudo recalcular: ' + e.message, 'warning');
    } finally { setSaving(false); }
  };

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetchEstablecimientos({ page, per_page: 25, q, estado, distrito, solo_utiles: soloUtiles });
      setRes(r);
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      toast('No se pudieron cargar las direcciones: ' + e.message, 'warning');
    } finally { setLoading(false); }
  }, [page, q, estado, distrito, soloUtiles, toast]);

  useEffect(() => { cargar(); }, [cargar]);

  // Búsqueda con retardo: no dispara una consulta por cada tecla.
  useEffect(() => {
    const t = setTimeout(() => { setPage(1); setQ(qInput.trim()); }, 350);
    return () => clearTimeout(t);
  }, [qInput]);

  if (gate) return <NotInstalled icon="📍" title="Direcciones" navigate={navigate} />;

  const rows = res?.data || [];
  const total = res?.total || 0;
  const perPage = res?.per_page || 25;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const porEstado = res?.por_estado || {};
  const utiles = res?.utiles_proximidad || 0;
  const distritos = res?.distritos || [];

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15 }}>📍 Direcciones de las boticas</h3>
          <p className="muted" style={{ fontSize: 12, margin: '3px 0 0', lineHeight: 1.5 }}>
            Las boticas del observatorio DIGEMID, ubicadas en el mapa. Google resolvió cada dirección una sola
            vez; las de precisión <strong>Exacta / Interpolada / Centro geom.</strong> sirven para medir distancia
            real desde tu botica.
          </p>
        </div>
        <Button size="sm" onClick={cargar}>↻ Actualizar</Button>
      </div>

      {/* Resumen */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
        <span style={{ ...CARD, padding: '8px 12px', fontSize: 12 }}>
          <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{num(porEstado.ok || 0)}</strong> ubicadas
        </span>
        <span style={{ ...CARD, padding: '8px 12px', fontSize: 12 }}>
          <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{num(utiles)}</strong> útiles para distancia
        </span>
        {porEstado.sin_resultado > 0 && (
          <span style={{ ...CARD, padding: '8px 12px', fontSize: 12 }}>
            <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{num(porEstado.sin_resultado)}</strong> sin resultado
          </span>
        )}
      </div>

      {/* Filtros: búsqueda a todo el ancho arriba; los dos selects lado a lado
          (colapsan a uno solo en pantallas angostas); el toggle en su fila. La
          regla global width:100% de <select>/<input> obliga a fijar tamaños
          aquí — de ahí el grid y el checkbox con ancho propio. */}
      <div style={{
        marginTop: 12, display: 'grid', gap: 8, alignItems: 'center',
        gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
      }}>
        <input
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
          placeholder="🔎 Buscar botica, dirección, distrito o código…"
          style={{ ...inp, gridColumn: '1 / -1' }}
        />
        <select value={estado} onChange={(e) => { setPage(1); setEstado(e.target.value); }} style={inp}>
          <option value="">Todos los estados</option>
          <option value="ok">Ubicadas</option>
          <option value="sin_resultado">Sin resultado</option>
          <option value="error">Con error</option>
        </select>
        <select value={distrito} onChange={(e) => { setPage(1); setDistrito(e.target.value); }} style={inp}>
          <option value="">Todos los distritos</option>
          {distritos.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <label style={{
          gridColumn: '1 / -1', display: 'inline-flex', alignItems: 'center', gap: 8,
          fontSize: 12.5, cursor: 'pointer', userSelect: 'none', width: 'fit-content',
        }}>
          <input
            type="checkbox"
            checked={soloUtiles}
            onChange={(e) => { setPage(1); setSoloUtiles(e.target.checked); }}
            style={{ width: 16, height: 16, flex: 'none', margin: 0, accentColor: 'var(--primary)', cursor: 'pointer' }}
          />
          <span style={{ whiteSpace: 'nowrap' }}>Solo útiles para distancia</span>
        </label>
      </div>

      {/* Tabla */}
      {loading && !res ? (
        <p className="muted" style={{ fontSize: 12.5, marginTop: 14 }}>Cargando direcciones…</p>
      ) : rows.length === 0 ? (
        <div style={{ ...CARD, marginTop: 14, background: 'var(--panel-2)' }}>
          <p className="muted" style={{ fontSize: 12.5, margin: 0, lineHeight: 1.5 }}>
            No hay direcciones geocodificadas para este filtro. Si acabas de importar boticas nuevas, córrele el
            geocodificador (botón <strong>Geocodificar</strong> en Precios de Mercado) para ubicarlas en el mapa.
          </p>
        </div>
      ) : (
        <>
          <div style={{ overflowX: 'auto', marginTop: 12, border: '1px solid var(--line)', borderRadius: 10 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 720 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--muted)', background: 'var(--panel-2)' }}>
                  <th style={{ padding: '7px 9px' }}>Botica</th>
                  <th style={{ padding: '7px 9px' }}>Dirección</th>
                  <th style={{ padding: '7px 9px' }}>Distrito</th>
                  <th style={{ padding: '7px 9px' }}>Precisión</th>
                  <th style={{ padding: '7px 9px' }}>Mapa</th>
                  <th style={{ padding: '7px 9px' }}>Corregir</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const prec = PRECISION[r.precision] || null;
                  const est = ESTADO[r.estado] || null;
                  const editada = r.mensaje === 'editada_manual';
                  const abierto = editing === r.cod_estab;
                  return (
                    <React.Fragment key={r.cod_estab}>
                      <tr style={{ borderTop: '1px solid var(--line)' }}>
                        <td style={{ padding: '7px 9px' }}>
                          <div style={{ fontWeight: 700 }}>{r.nombre || '—'}</div>
                          <div className="muted" style={{ fontSize: 10.5, fontFamily: 'ui-monospace, monospace' }}>{r.cod_estab}</div>
                        </td>
                        <td style={{ padding: '7px 9px', maxWidth: 360, whiteSpace: 'normal', lineHeight: 1.4 }}>
                          {r.direccion_formateada || r.direccion || '—'}
                          {r.direccion && (r.direccion_formateada !== r.direccion) && (
                            <div className="muted" style={{ fontSize: 10.5, marginTop: 2 }}>
                              {editada ? '✏️ Corregida a mano: ' : 'Importada: '}{r.direccion}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '7px 9px', whiteSpace: 'nowrap' }}>{r.distrito || '—'}</td>
                        <td style={{ padding: '7px 9px', whiteSpace: 'nowrap' }}>
                          {r.estado === 'ok'
                            ? (prec ? <Badge type={prec.tone}>{prec.label}</Badge> : <Badge type="neutral">{r.precision}</Badge>)
                            : (est ? <Badge type={est.tone}>{est.label}</Badge> : <Badge type="neutral">{r.estado}</Badge>)}
                        </td>
                        <td style={{ padding: '7px 9px', whiteSpace: 'nowrap' }}>
                          {r.estado === 'ok' ? (
                            <a href={mapsUrl(r)} target="_blank" rel="noopener noreferrer"
                               style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 700, textDecoration: 'none' }}>
                              Ver 🗺️
                            </a>
                          ) : <span className="muted" style={{ fontSize: 11 }}>—</span>}
                        </td>
                        <td style={{ padding: '7px 9px', whiteSpace: 'nowrap' }}>
                          <button
                            onClick={() => (abierto ? cancelEdit() : startEdit(r))}
                            title="Corregir la dirección y recalcular la ubicación con Google"
                            style={{
                              border: '1px solid var(--line-strong)', background: abierto ? 'var(--panel-2)' : 'none',
                              cursor: 'pointer', borderRadius: 7, padding: '4px 9px', fontSize: 11.5, color: 'var(--text)',
                            }}
                          >✏️ {abierto ? 'Cerrar' : 'Editar'}</button>
                        </td>
                      </tr>

                      {abierto && (
                        <tr style={{ background: 'var(--panel-2)' }}>
                          <td colSpan={6} style={{ padding: '10px 12px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                              <div style={{ fontSize: 12, fontWeight: 700 }}>
                                ✏️ Corregir dirección de {r.nombre}
                              </div>
                              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                <input
                                  value={editText}
                                  onChange={(e) => setEditText(e.target.value)}
                                  onKeyDown={(e) => { if (e.key === 'Enter') saveEdit(r); if (e.key === 'Escape') cancelEdit(); }}
                                  placeholder="Av. / Jr. + número + referencia…"
                                  autoFocus
                                  style={{ ...inp, flex: '1 1 320px' }}
                                />
                                <Button variant="primary" size="sm" onClick={() => saveEdit(r)} disabled={saving}>
                                  {saving ? '⏳ Recalculando…' : '🔄 Recalcular'}
                                </Button>
                                <Button size="sm" onClick={cancelEdit} disabled={saving}>Cancelar</Button>
                              </div>
                              <p className="muted" style={{ fontSize: 10.5, margin: 0, lineHeight: 1.5 }}>
                                Recalcular consulta a Google (~1 llamada, US$0.005). El distrito se agrega solo.
                                Tip: quita interiores y manzanas (“INT. 103”, “MZ. C”) y deja avenida + número — así sale precisión Exacta.
                              </p>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Paginación */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
            <span className="muted" style={{ fontSize: 11.5 }}>
              {num(total)} botica(s) · página {page} de {num(totalPages)}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button size="sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || loading}>← Anterior</Button>
              <Button size="sm" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page >= totalPages || loading}>Siguiente →</Button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

export default DigemidDireccionesView;
