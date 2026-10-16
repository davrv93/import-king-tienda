import React, { useCallback, useEffect, useState } from 'react';
import { Button, useToast } from '../core/shared.jsx';
import { Metric, MetricRow, NotInstalled, CARD, num, isGate, Explain } from '../components/microapps/kit.jsx';
import { fetchOverview, fetchMarketStudy, geocode, saveLocation } from '../services/geoMarketService.js';
import { HelpButton } from '../components/microapps/helpGuides.jsx';

// ══════════════════════════════════════════════════════════════════════════
// GeoMarket OSM — inteligencia geográfica del mercado (microapp del MicroHub).
// Datos reales de OpenStreetMap procesados en el backend (con caché). Aquí:
// score de potencial, radar geográfico SVG, competencia, demanda y expansión.
// ══════════════════════════════════════════════════════════════════════════

const KIND_LABEL = {
  pharmacy: 'Farmacia', hospital: 'Hospital', clinic: 'Clínica', doctors: 'Consultorio',
  dentist: 'Dental', school: 'Colegio', university: 'Universidad', marketplace: 'Mercado',
  supermarket: 'Supermercado', convenience: 'Minimarket',
};

function scoreTone(v) {
  if (v >= 70) return 'var(--success)';
  if (v >= 40) return 'var(--warning)';
  return 'var(--danger)';
}

// Radar geográfico: la botica al centro, anillos a 500 m / 1 km / 2 km,
// cada punto ubicado por distancia y rumbo reales. Sin librerías externas.
function GeoRadar({ pharmacies = [], health = [], generators = [], traffic = [], radius = 2000 }) {
  const S = 360, C = S / 2, R = C - 14;
  const scale = R / radius;
  const pos = (p) => {
    const rad = (p.bearing * Math.PI) / 180;
    return { x: C + p.distance * scale * Math.sin(rad), y: C - p.distance * scale * Math.cos(rad) };
  };
  const rings = [500, 1000, 2000];
  return (
    <div style={{ overflowX: 'auto' }}>
      <svg viewBox={`0 0 ${S} ${S}`} style={{ width: '100%', maxWidth: 420, display: 'block', margin: '0 auto' }} role="img" aria-label="Radar geográfico">
        {rings.map((r) => (
          <g key={r}>
            <circle cx={C} cy={C} r={r * scale} fill="none" stroke="var(--line)" strokeDasharray="4 4" />
            <text x={C + 4} y={C - r * scale + 12} fontSize="9" fill="var(--muted-2, #94a3b8)">{r >= 1000 ? `${r / 1000} km` : `${r} m`}</text>
          </g>
        ))}
        {traffic.map((p, i) => {
          const { x, y } = pos(p);
          return <circle key={`t${i}`} cx={x} cy={y} r="2.2" fill="var(--muted-2, #94a3b8)" opacity="0.4"><title>{`${p.name} (${KIND_LABEL[p.kind] || p.kind}) · ${p.distance} m`}</title></circle>;
        })}
        {generators.map((p, i) => {
          const { x, y } = pos(p);
          return <circle key={`g${i}`} cx={x} cy={y} r="3" fill="var(--warning)" opacity="0.75"><title>{`${p.name} (${KIND_LABEL[p.kind] || p.kind}) · ${p.distance} m`}</title></circle>;
        })}
        {health.map((p, i) => {
          const { x, y } = pos(p);
          return (
            <g key={`h${i}`} stroke="var(--info)" strokeWidth="2.4">
              <line x1={x - 4.5} y1={y} x2={x + 4.5} y2={y} /><line x1={x} y1={y - 4.5} x2={x} y2={y + 4.5} />
              <title>{`${p.name} (${KIND_LABEL[p.kind] || p.kind}) · ${p.distance} m`}</title>
            </g>
          );
        })}
        {pharmacies.map((p, i) => {
          const { x, y } = pos(p);
          return <circle key={`p${i}`} cx={x} cy={y} r="4.2" fill="var(--danger)" opacity="0.85"><title>{`${p.name} · ${p.distance} m`}</title></circle>;
        })}
        <circle cx={C} cy={C} r="7" fill="var(--primary)" stroke="var(--panel)" strokeWidth="2.5" />
        <text x={C} y={C + 22} fontSize="10.5" fontWeight="700" textAnchor="middle" fill="var(--text)">Tu botica</text>
      </svg>
      <div style={{ display: 'flex', gap: 14, justifyContent: 'center', flexWrap: 'wrap', fontSize: 11.5, marginTop: 6 }}>
        <span><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 99, background: 'var(--danger)', marginRight: 4 }} />Farmacias ({pharmacies.length})</span>
        <span style={{ color: 'var(--info)', fontWeight: 700 }}>＋ <span style={{ color: 'var(--text)', fontWeight: 400 }}>Centros de salud ({health.length})</span></span>
        <span><span style={{ display: 'inline-block', width: 7, height: 7, borderRadius: 99, background: 'var(--warning)', marginRight: 4 }} />Colegios / mercados ({generators.length})</span>
        <span><span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: 99, background: 'var(--muted-2, #94a3b8)', marginRight: 4, opacity: 0.6 }} />Flujo peatonal ({traffic.length})</span>
      </div>
    </div>
  );
}

const QUAD_LABEL = { norte: '⬆️ Norte', este: '➡️ Este', sur: '⬇️ Sur', oeste: '⬅️ Oeste' };

// Pantalla de configuración de ubicación (buscador Nominatim + manual).
function LocationSetup({ toast, onSaved }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState('');

  const search = async () => {
    if (q.trim().length < 4 || busy) return;
    setBusy(true); setResults(null);
    try { setResults((await geocode(q)).results || []); }
    catch (e) { toast(e.message, 'warning'); }
    finally { setBusy(false); }
  };

  const pick = async (lat, lng, address) => {
    setBusy(true);
    try { await saveLocation(lat, lng, address); toast('Ubicación guardada ✓', 'success'); onSaved(); }
    catch (e) { toast(e.message, 'warning'); setBusy(false); }
  };

  const saveManual = () => {
    const m = manual.split(/[ ,;]+/).map(Number).filter((x) => !Number.isNaN(x));
    if (m.length !== 2) { toast('Formato: latitud, longitud (ej. -12.0475, -77.0311)', 'warning'); return; }
    pick(m[0], m[1], 'Coordenadas manuales');
  };

  return (
    <div style={{ ...CARD, maxWidth: 620 }}>
      <strong style={{ fontSize: 14 }}>📍 ¿Dónde está tu botica?</strong>
      <p className="muted" style={{ fontSize: 12.5, margin: '4px 0 10px' }}>
        Con la ubicación analizo tu competencia, los centros de salud que te traen clientes y las zonas con potencial. Se configura una sola vez.
      </p>
      <div style={{ display: 'flex', gap: 8 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()}
          placeholder="Ej.: Av. Abancay 210, Cercado de Lima"
          style={{ flex: 1, padding: '9px 12px', borderRadius: 10, border: '1px solid var(--line)', fontSize: 13 }} />
        <Button variant="primary" onClick={search} disabled={busy || q.trim().length < 4}>{busy ? '…' : 'Buscar'}</Button>
      </div>
      {results !== null && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
          {results.length === 0 && <p className="muted" style={{ fontSize: 12.5 }}>Sin resultados — prueba con avenida y distrito, o usa coordenadas.</p>}
          {results.map((r, i) => (
            <button key={i} onClick={() => pick(r.lat, r.lng, r.label)} disabled={busy} style={{
              textAlign: 'left', cursor: 'pointer', border: '1px solid var(--line)', background: 'var(--panel)',
              borderRadius: 10, padding: '9px 12px', fontSize: 12.5,
            }}>📍 {r.label}</button>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="muted" style={{ fontSize: 11.5 }}>O pega coordenadas (Google Maps → clic derecho):</span>
        <input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="-12.0475, -77.0311"
          style={{ width: 170, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', fontSize: 12.5 }} />
        <Button size="sm" onClick={saveManual} disabled={busy}>Guardar</Button>
      </div>
    </div>
  );
}

export function GeoMarketView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [loading, setLoading] = useState(true);
  const [ni, setNi] = useState(false);
  const [d, setD] = useState(null);
  const [editing, setEditing] = useState(false);
  const [study, setStudy] = useState(null);
  const [studyBusy, setStudyBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setNi(false);
    try { setD(await fetchOverview()); setEditing(false); }
    catch (e) { if (isGate(e)) setNi(true); else toast(e.message, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);

  const loadStudy = useCallback(async (fresh = false) => {
    setStudyBusy(true);
    try { setStudy(await fetchMarketStudy(fresh)); }
    catch (e) { toast(e.message, 'warning'); }
    finally { setStudyBusy(false); }
  }, [toast]);

  const copyStudy = async () => {
    if (!study) return;
    const text = (study.sections || []).map((s) => `${s.icon} ${s.title.toUpperCase()}\n${s.body}`).join('\n\n')
      + `\n\nFuente: ${study.source} · ${new Date(study.generated_at).toLocaleString('es-PE')}`;
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { toast('No se pudo copiar automáticamente.', 'warning'); }
  };

  useEffect(() => { load(); }, [load]);

  if (ni) return <NotInstalled icon="🗺️" title="GeoMarket OSM" navigate={navigate} />;

  const k = d?.kpis || {};
  const needsLocation = d?.needs_location || editing;

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>🗺️ GeoMarket OSM</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Tu mercado visto en el mapa: competencia por radio, generadores de demanda y zonas con potencial (datos de OpenStreetMap).
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <HelpButton slug="geomarket" />
          {d && !d.needs_location && <Button size="sm" onClick={() => setEditing(true)}>📍 Cambiar ubicación</Button>}
          <Button size="sm" onClick={load} disabled={loading}>{loading ? 'Analizando…' : '↻'}</Button>
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        {loading && !d ? (
          <p className="muted">Consultando OpenStreetMap alrededor de tu botica…</p>
        ) : needsLocation ? (
          <LocationSetup toast={toast} onSaved={load} />
        ) : d ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Score de potencial */}
            <div style={{
              borderRadius: 14, padding: '16px 18px',
              background: `color-mix(in srgb, ${scoreTone(k.score)} 7%, var(--panel-2))`,
              border: `1px solid color-mix(in srgb, ${scoreTone(k.score)} 30%, transparent)`,
            }}>
              <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: 34, fontWeight: 850, color: scoreTone(k.score), lineHeight: 1 }}>
                    {k.score}<span style={{ fontSize: 16, color: 'var(--muted)' }}>/100</span>
                    <Explain
                      title="Score de potencial"
                      formula={'Parte de una base de 50 puntos y ajusta con datos reales de OpenStreetMap alrededor de tu ubicación: SUMA demanda (hospitales ×3, clínicas ×2, consultorios/colegios/mercados a 1 km, tope +30) y flujo peatonal (paraderos, bancos/cajeros y locales de comida cercanos, tope +15); RESTA competencia (cadenas ×5, independientes ×3 a 1 km, tope −40); y BONIFICA la distancia a tu competidor más cercano (hasta +10). ' + (d.score?.parts ? 'Tu desglose: ' + Object.entries(d.score.parts).map(([a, b]) => `${a}: ${b}`).join(' · ') : '')}
                      data={k}
                    />
                  </div>
                  <div style={{ fontSize: 11.5, fontWeight: 700, marginTop: 2 }}>Potencial del punto</div>
                </div>
                <div style={{ flex: 1, minWidth: 220, fontSize: 13, lineHeight: 1.5 }}>
                  {d.verdict}
                  <div className="muted" style={{ fontSize: 10.5, marginTop: 3 }}>
                    {d.ai ? '🤖 veredicto redactado con IA sobre datos de OpenStreetMap' : '📊 veredicto calculado sobre datos de OpenStreetMap'}
                  </div>
                </div>
              </div>
              {d.score?.parts && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--line)' }}>
                  {Object.entries(d.score.parts).map(([kk, v]) => (
                    <span key={kk} style={{ fontSize: 11, background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 999, padding: '3px 10px' }}>
                      <span className="muted">{kk}:</span> <strong>{v}</strong>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <MetricRow>
              <Metric label="Farmacias a 1 km" value={num(k.farmacias_1km)} tone="var(--danger)" hint={`${num(k.farmacias_500m)} a 500 m · ${num(k.farmacias_2km)} en 2 km`} />
              <Metric label="Cadenas vs indep. (1 km)" value={`${num(k.cadenas_1km)} / ${num(k.independientes_1km)}`} tone="var(--danger)" hint="cadenas / independientes" />
              <Metric label="Competidor más cercano" value={k.farmacia_mas_cercana_m == null ? '>2 km' : `${num(k.farmacia_mas_cercana_m)} m`} />
              <Metric label="Centros de salud (1 km)" value={num(k.centros_salud_1km)} tone="var(--info)" />
              <Metric label="Flujo peatonal" value={num((k.paraderos_800m || 0) + (k.bancos_1km || 0) + (k.comida_800m || 0))} tone="var(--warning)" hint={`${num(k.paraderos_800m)} paraderos · ${num(k.bancos_1km)} bancos · ${num(k.comida_800m)} comida`} />
              <Metric label="Zonas de expansión" value={num(k.zonas_expansion)} tone="var(--success)" hint={`cuadrante libre: ${k.cuadrante_libre || '—'}`} />
            </MetricRow>

            {/* Cuadrantes: dónde está saturado y dónde no */}
            {d.quadrants && (
              <div style={CARD}>
                <strong style={{ fontSize: 13.5 }}>🧭 Competencia por dirección (farmacias a 1 km)</strong>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, marginTop: 8 }}>
                  {['norte', 'este', 'sur', 'oeste'].map((q) => {
                    const n = d.quadrants[q] ?? 0;
                    const isOpen = q === k.cuadrante_libre;
                    return (
                      <div key={q} style={{
                        padding: '10px 12px', borderRadius: 10, textAlign: 'center',
                        border: `1px solid ${isOpen ? 'var(--success-border, var(--success))' : 'var(--line)'}`,
                        background: isOpen ? 'var(--success-bg, transparent)' : 'var(--panel)',
                      }}>
                        <div style={{ fontSize: 12, fontWeight: 700 }}>{QUAD_LABEL[q]}</div>
                        <div style={{ fontSize: 20, fontWeight: 800, color: isOpen ? 'var(--success)' : 'var(--danger)' }}>{n}</div>
                        <div className="muted" style={{ fontSize: 10.5 }}>{isOpen ? 'menos saturado — delivery aquí' : 'farmacias'}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
              <div style={CARD}>
                <strong style={{ fontSize: 13.5 }}>📡 Radar de tu zona</strong>
                <p className="muted" style={{ fontSize: 11, margin: '2px 0 6px' }}>
                  {d.location?.address || `${d.location?.lat}, ${d.location?.lng}`} · pasa el mouse sobre cada punto
                </p>
                <GeoRadar pharmacies={d.pharmacies} health={d.health} generators={d.generators} traffic={d.traffic} radius={d.radius} />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {(d.expansion?.length || 0) > 0 && (
                  <div style={CARD}>
                    <strong style={{ fontSize: 13.5, color: 'var(--success)' }}>🚀 Zonas con potencial (demanda sin farmacia cerca)</strong>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                      {d.expansion.slice(0, 5).map((e, i) => (
                        <div key={i} style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid var(--success-border, var(--line))', background: 'var(--success-bg, transparent)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12.5 }}>
                            <strong>{e.name}</strong>
                            <a href={e.osm_url} target="_blank" rel="noreferrer" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>ver mapa ↗</a>
                          </div>
                          <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                            {KIND_LABEL[e.kind] || e.kind} a {num(e.distance)} m de ti · farmacia más cercana a <strong>{num(e.gap)} m</strong>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div style={CARD}>
                  <strong style={{ fontSize: 13.5 }}>⚔️ Competencia más cercana</strong>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
                    {(d.pharmacies || []).slice(0, 8).map((p, i) => (
                      <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12.5, padding: '4px 0', borderBottom: '1px solid var(--line)' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                        <span style={{ whiteSpace: 'nowrap' }}>
                          <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{num(p.distance)} m</strong>
                          {' '}<a href={p.osm_url} target="_blank" rel="noreferrer" style={{ fontSize: 11 }}>↗</a>
                        </span>
                      </div>
                    ))}
                    {(d.pharmacies || []).length === 0 && <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>Sin farmacias competidoras en 2 km. 🎉</p>}
                  </div>
                </div>
              </div>
            </div>

            {/* 📑 Estudio de mercado: OSM + ventas reales + analista IA */}
            <div style={{ ...CARD, borderTop: '3px solid var(--primary)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div>
                  <strong style={{ fontSize: 14 }}>📑 Estudio de mercado de tu zona</strong>
                  <p className="muted" style={{ fontSize: 11.5, margin: '2px 0 0' }}>
                    Cruza la geografía (OSM) con tus ventas reales y lo interpreta un analista IA. Listo para compartir.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {study && <Button size="sm" onClick={copyStudy}>{copied ? '✓ Copiado' : '📋 Copiar'}</Button>}
                  <Button size="sm" variant="primary" onClick={() => loadStudy(!!study)} disabled={studyBusy}>
                    {studyBusy ? 'Analizando…' : (study ? '↻ Regenerar' : '🧠 Generar estudio')}
                  </Button>
                </div>
              </div>
              {study && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
                  {(study.sections || []).map((s, i) => (
                    <div key={i} style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--panel)', border: '1px solid var(--line)' }}>
                      <strong style={{ fontSize: 13 }}>{s.icon} {s.title}</strong>
                      <p style={{ fontSize: 12.5, margin: '5px 0 0', lineHeight: 1.55, whiteSpace: 'pre-line' }}>{s.body}</p>
                    </div>
                  ))}
                  <p className="muted" style={{ fontSize: 10.5, margin: 0 }}>
                    {study.ai ? '🤖 Análisis redactado con IA sobre indicadores calculados (nunca inventa cifras).' : '📊 Generado por reglas sobre datos reales.'}
                    {' '}Fuente: {study.source} · {new Date(study.generated_at).toLocaleString('es-PE')}
                  </p>
                </div>
              )}
            </div>

            <p className="muted" style={{ fontSize: 10.5, margin: 0 }}>
              Fuente: {d.source} · © colaboradores de OpenStreetMap. El score pondera demanda, flujo peatonal y competencia (cadenas pesan más) por radio real.
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
