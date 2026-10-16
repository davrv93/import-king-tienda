import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, useToast } from '../core/shared.jsx';
import { NotInstalled, CARD, num, isGate } from '../components/microapps/kit.jsx';
import { buscarDireccion, resolverLugar, evaluarDireccion, mapaAperturaUrl } from '../services/impulso360Service.js';

// ══════════════════════════════════════════════════════════════════════════
// Impulso 360 — consultoría de APERTURA: el cliente busca una dirección y ve
// con data oficial si le conviene abrir una botica ahí. Sin datos de una
// botica propia (aún no existe): puro análisis de zona + veredicto IA.
// ══════════════════════════════════════════════════════════════════════════

const newToken = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const VER_TONE = { RECOMENDADA: 'var(--success)', CONDICIONAL: 'var(--warning)', 'NO RECOMENDADA': 'var(--danger)' };

function ScoreGauge({ value }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const a = Math.PI * (v / 100);
  const x = 75 - 63 * Math.cos(a);
  const y = 84 - 63 * Math.sin(a);
  return (
    <svg width="150" height="92" viewBox="0 0 150 92" role="img" aria-label={`Score de apertura: ${v} de 100`}>
      <path d="M 12 84 A 63 63 0 0 1 138 84" fill="none" stroke="var(--line)" strokeWidth="13" strokeLinecap="round" />
      {v > 0 && <path d={`M 12 84 A 63 63 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}`} fill="none" stroke="var(--primary)" strokeWidth="13" strokeLinecap="round" />}
      <text x="75" y="66" textAnchor="middle" fontSize="28" fontWeight="850" fill="var(--text)">{v}</text>
      <text x="75" y="84" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="var(--muted)">SCORE DE APERTURA</text>
    </svg>
  );
}

/** Mapa movible con zoom, servido por el proxy (flechas + botones ±). */
function MapaApertura({ punto }) {
  const [view, setView] = useState({ zoom: 15, dlat: 0, dlng: 0 });
  const [url, setUrl] = useState(null);
  const [cargando, setCargando] = useState(false);
  const cacheRef = useRef(new Map());

  const clamp = (v) => ({
    zoom: Math.max(12, Math.min(18, v.zoom)),
    dlat: Math.max(-0.03, Math.min(0.03, v.dlat)),
    dlng: Math.max(-0.03, Math.min(0.03, v.dlng)),
  });
  const paso = (z) => 0.006 * Math.pow(2, 15 - z);

  const cargar = useCallback(async (v) => {
    if (!punto) return;
    const k = `${v.zoom}|${v.dlat.toFixed(4)}|${v.dlng.toFixed(4)}`;
    const cache = cacheRef.current;
    if (cache.has(k)) { setUrl(cache.get(k)); return; }
    setCargando(true);
    try {
      const u = await mapaAperturaUrl({ lat: punto.lat, lng: punto.lng, ...v });
      if (cache.size > 40) { const f = cache.keys().next().value; URL.revokeObjectURL(cache.get(f)); cache.delete(f); }
      cache.set(k, u); setUrl(u);
    } catch (e) { /* el mapa es secundario al veredicto */ }
    finally { setCargando(false); }
  }, [punto]);

  useEffect(() => {
    const cache = cacheRef.current;
    cache.forEach((u) => URL.revokeObjectURL(u));
    cache.clear();
    setView({ zoom: 15, dlat: 0, dlng: 0 });
    if (punto) cargar({ zoom: 15, dlat: 0, dlng: 0 });
    return () => { cache.forEach((u) => URL.revokeObjectURL(u)); cache.clear(); };
  }, [punto]); // eslint-disable-line react-hooks/exhaustive-deps

  const mover = (patch) => {
    const next = clamp({ ...view, ...patch.abs, dlat: view.dlat + (patch.dlat || 0) * paso(view.zoom), dlng: view.dlng + (patch.dlng || 0) * paso(view.zoom), zoom: view.zoom + (patch.dz || 0) });
    setView(next); cargar(next);
  };

  if (!punto) return null;
  const B = ({ children, onClick, title }) => (
    <button onClick={onClick} title={title}
      style={{ width: 30, height: 30, borderRadius: 8, border: '1px solid var(--line-strong)', background: 'var(--panel)', color: 'var(--text)', fontWeight: 800, cursor: 'pointer', fontSize: 13 }}>
      {children}
    </button>
  );
  return (
    <div style={{ ...CARD, padding: 0, overflow: 'hidden', position: 'relative' }}>
      <div style={{ width: '100%', height: 300, background: 'var(--panel-2)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {url
          ? <img src={url} alt="Mapa de la zona evaluada" style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: cargando ? 0.6 : 1, transition: 'opacity .15s' }} />
          : <span className="muted" style={{ fontSize: 12 }}>Cargando mapa…</span>}
      </div>
      <div style={{ position: 'absolute', right: 10, top: 10, display: 'flex', flexDirection: 'column', gap: 5 }}>
        <B title="Acercar" onClick={() => mover({ dz: 1 })}>+</B>
        <B title="Alejar" onClick={() => mover({ dz: -1 })}>−</B>
      </div>
      <div style={{ position: 'absolute', left: 10, top: 10, display: 'grid', gridTemplateColumns: 'repeat(3, 30px)', gap: 4 }}>
        <span />
        <B title="Norte" onClick={() => mover({ dlat: 1 })}>↑</B>
        <span />
        <B title="Oeste" onClick={() => mover({ dlng: -1 })}>←</B>
        <B title="Centrar" onClick={() => mover({ abs: { dlat: 0, dlng: 0, zoom: 15 } })}>◎</B>
        <B title="Este" onClick={() => mover({ dlng: 1 })}>→</B>
        <span />
        <B title="Sur" onClick={() => mover({ dlat: -1 })}>↓</B>
        <span />
      </div>
      <div style={{ position: 'absolute', left: 10, bottom: 10, display: 'flex', gap: 6, background: 'rgba(255,255,255,.92)', border: '1px solid var(--line)', borderRadius: 999, padding: '5px 10px' }}>
        {[['#2563eb', 'Punto evaluado'], ['#dc2626', 'Boticas'], ['#7c3aed', 'IPRESS']].map(([c, l]) => (
          <span key={l} style={{ fontSize: 10.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5, color: '#111' }}>
            <span style={{ width: 10, height: 10, borderRadius: '50%', background: c }} /> {l}
          </span>
        ))}
      </div>
    </div>
  );
}

export function Impulso360View({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [ni, setNi] = useState(false);
  const [q, setQ] = useState('');
  const [sugerencias, setSugerencias] = useState([]);
  const [punto, setPunto] = useState(null);       // {lat,lng,label}
  const [d, setD] = useState(null);               // evaluación
  const [evaluando, setEvaluando] = useState(false);
  const acToken = useRef(newToken());
  const debounceRef = useRef(null);

  const onQ = (v) => {
    setQ(v);
    clearTimeout(debounceRef.current);
    if (v.trim().length < 4) { setSugerencias([]); return; }
    debounceRef.current = setTimeout(async () => {
      try {
        const r = await buscarDireccion(v, acToken.current);
        setSugerencias(r.results || []);
      } catch (e) { if (isGate(e)) setNi(true); }
    }, 300);
  };

  const elegir = async (s) => {
    setSugerencias([]); setQ(s.label); setEvaluando(true); setD(null);
    try {
      const lugar = await resolverLugar(s.place_id, acToken.current);
      acToken.current = newToken();   // cierra la sesión facturable de Google
      setPunto(lugar);
      const ev = await evaluarDireccion({ lat: lugar.lat, lng: lugar.lng, address: lugar.label });
      setD(ev);
    } catch (e) { if (isGate(e)) setNi(true); else toast(e.message, 'warning'); }
    finally { setEvaluando(false); }
  };

  if (ni) return <NotInstalled icon="🚀" title="Impulso 360" navigate={navigate} />;
  const r = d?.recetadores; const c = d?.competencia; const m = d?.morbilidad;

  return (
    <section className="panel span-12" style={{ paddingBottom: 28 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>🚀 Impulso 360</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Consultoría de apertura: busca una dirección y mira con datos oficiales si conviene abrir una botica ahí.
          </p>
        </div>
        {d && punto && (
          <Button size="sm" disabled={evaluando} onClick={async () => {
            setEvaluando(true);
            try { setD(await evaluarDireccion({ lat: punto.lat, lng: punto.lng, address: punto.label, fresh: true })); }
            catch (e) { toast(e.message, 'warning'); }
            finally { setEvaluando(false); }
          }}>↻ Re-evaluar</Button>
        )}
      </div>

      {/* Buscador Google */}
      <div style={{ position: 'relative', margin: '14px 0' }}>
        <input value={q} onChange={(e) => onQ(e.target.value)}
          placeholder="🔎 Escribe la dirección a evaluar (ej. Av. Larco 345, Miraflores)…"
          style={{ width: '100%', padding: '12px 14px', borderRadius: 12, border: '2px solid var(--primary)', fontSize: 14, background: 'var(--panel)', color: 'var(--text)' }} />
        {sugerencias.length > 0 && (
          <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, background: 'var(--panel)', border: '1px solid var(--line-strong)', borderRadius: 12, marginTop: 4, overflow: 'hidden', boxShadow: '0 12px 30px rgba(0,0,0,.15)' }}>
            {sugerencias.map((s) => (
              <button key={s.place_id} onClick={() => elegir(s)}
                style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', background: 'none', border: 'none', borderBottom: '1px solid var(--line)', cursor: 'pointer', fontSize: 13, color: 'var(--text)' }}>
                📍 {s.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {!punto && !evaluando && (
        <div style={{ ...CARD, textAlign: 'center', padding: '34px 16px' }}>
          <div style={{ fontSize: 36 }}>🏪</div>
          <div style={{ fontWeight: 800, fontSize: 15, marginTop: 6 }}>¿Dónde quiere abrir tu cliente?</div>
          <p className="muted" style={{ fontSize: 12.5, maxWidth: 480, margin: '6px auto 0', lineHeight: 1.6 }}>
            Escribe la dirección arriba. Evaluamos la zona con el registro RENIPRESS (26,778 IPRESS), las boticas
            georreferenciadas de DIGEMID, las denuncias PNP y la morbilidad MINSA — y la IA te da el veredicto.
          </p>
        </div>
      )}
      {evaluando && <p className="muted" style={{ fontSize: 13 }}>⏳ Evaluando la zona con datos oficiales…</p>}

      {d && !evaluando && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Veredicto + score */}
          <div style={{ ...CARD, display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap', borderLeft: `5px solid ${VER_TONE[d.veredicto] || 'var(--info)'}` }}>
            <ScoreGauge value={d.score?.value} />
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontSize: 11, fontWeight: 750, color: 'var(--muted)' }}>APERTURA</div>
              <div style={{ fontSize: 22, fontWeight: 850, color: VER_TONE[d.veredicto] || 'var(--text)' }}>{d.veredicto}</div>
              <div className="muted" style={{ fontSize: 12 }}>{d.address} · {d.distrito}{d.provincia ? ` (${d.provincia})` : ''}</div>
            </div>
            <div style={{ flex: 1, minWidth: 200, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {(d.score?.parts || []).map((p) => (
                <div key={p.k} style={{ display: 'grid', gridTemplateColumns: '120px 1fr 30px', gap: 8, alignItems: 'center', fontSize: 11 }}>
                  <span>{p.label}</span>
                  <span style={{ height: 6, background: 'var(--line)', borderRadius: 4, overflow: 'hidden' }}>
                    <span style={{ display: 'block', height: '100%', width: `${p.v}%`, background: 'var(--primary)', borderRadius: 4 }} />
                  </span>
                  <span style={{ fontWeight: 750, textAlign: 'right' }}>{p.v}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Mapa movible */}
          <MapaApertura punto={punto} />

          {/* Tiles de zona */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 1, background: 'var(--line)', border: '1px solid var(--line)', borderRadius: 12, overflow: 'hidden' }}>
            {[
              { l: 'Recetadores', v: num(r?.n_500 ?? 0), s: `a ≤500 m · ${num(r?.n_1000 ?? 0)} a 1 km · ${num(r?.distrito_activas ?? 0)} en el distrito` },
              { l: 'Boticas rivales', v: num(c?.n_1000 ?? 0), s: c?.mas_cercano_m != null ? `a ≤1 km · la más cercana a ${num(c.mas_cercano_m)} m` : 'a ≤1 km' },
              { l: 'Recetadores/botica', v: d.ratio_recetadores_por_botica ?? '–', s: 'demanda desatendida del distrito' },
              { l: 'Denuncias PNP', v: d.seguridad?.total != null ? num(d.seguridad.total) : 's/d', s: d.seguridad?.turno_top ? `distrito · turno crítico: ${d.seguridad.turno_top}` : 'del distrito' },
            ].map((x) => (
              <div key={x.l} style={{ background: 'var(--panel)', padding: '10px 13px' }}>
                <div style={{ fontSize: 9.8, fontWeight: 750, textTransform: 'uppercase', letterSpacing: '.05em', color: 'var(--muted)' }}>{x.l}</div>
                <div style={{ fontSize: 20, fontWeight: 850, marginTop: 1 }}>{x.v}</div>
                <div className="muted" style={{ fontSize: 10.5 }}>{x.s}</div>
              </div>
            ))}
          </div>

          {/* Conclusiones IA */}
          <div style={{ ...CARD, borderLeft: '4px solid var(--primary)' }}>
            <strong style={{ fontSize: 13.5 }}>{d.conclusiones?.ia ? '✨ Veredicto del consultor (IA sobre datos oficiales)' : '📋 Veredicto (reglas sobre datos oficiales)'}</strong>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginTop: 8 }}>
              {(d.conclusiones?.items || []).map((cc, i) => (
                <div key={i} style={{ fontSize: 12.5, lineHeight: 1.55, padding: '7px 11px', background: 'var(--panel-2)', borderRadius: 8 }}>{cc}</div>
              ))}
            </div>
          </div>

          {/* 🧭 Plan de arranque: población, surtido y convenios */}
          {d.plan_inicial && (
            <div style={{ ...CARD, borderLeft: '4px solid var(--success)' }}>
              <strong style={{ fontSize: 13.5 }}>🧭 Plan de arranque sugerido</strong>
              <p className="muted" style={{ fontSize: 10.5, margin: '2px 0 12px' }}>
                Derivado por reglas de los datos oficiales de ESTA zona (la IA lo refina en el veredicto). Cada sugerencia trae su evidencia.
              </p>
              <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
                <div>
                  <div style={{ fontSize: 11.5, fontWeight: 800, marginBottom: 6 }}>👥 ¿A qué población apuntar?</div>
                  {(d.plan_inicial.poblacion_objetivo || []).map((p2, i) => (
                    <div key={i} style={{ fontSize: 11.5, padding: '6px 9px', background: 'var(--panel-2)', borderRadius: 8, marginBottom: 5 }}>
                      <b>{p2.segmento}</b> — {p2.pct}% de las atenciones del distrito
                      <div className="muted" style={{ fontSize: 10 }}>por: {p2.motivo}</div>
                    </div>
                  ))}
                  {!(d.plan_inicial.poblacion_objetivo || []).length && <p className="muted" style={{ fontSize: 11 }}>Sin data de morbilidad para segmentar.</p>}
                </div>
                <div>
                  <div style={{ fontSize: 11.5, fontWeight: 800, marginBottom: 6 }}>📦 ¿Con qué stock iniciar?</div>
                  {(d.plan_inicial.productos_ancla || []).slice(0, 6).map((p2, i) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11, padding: '4px 0', borderBottom: '1px solid var(--line)' }}>
                      <span style={{ fontWeight: 650 }}>{p2.producto.slice(0, 34)}</span>
                      <span className="muted" style={{ whiteSpace: 'nowrap' }}>ref. S/ {Number(p2.precio_ref).toFixed(2)}</span>
                    </div>
                  ))}
                  {(d.plan_inicial.categorias_por_salud || []).map((c2, i) => (
                    <div key={i} style={{ fontSize: 10.8, marginTop: 6 }}>
                      <b>{c2.categoria}:</b> <span className="muted">{c2.productos}</span>
                      <div className="muted" style={{ fontSize: 9.5 }}>evidencia: {c2.evidencia}</div>
                    </div>
                  ))}
                </div>
                <div>
                  <div style={{ fontSize: 11.5, fontWeight: 800, marginBottom: 6 }}>🤝 ¿Con quién hacer convenio?</div>
                  {(d.plan_inicial.convenios_sugeridos || []).map((c2, i) => (
                    <div key={i} style={{ fontSize: 11.5, padding: '6px 9px', background: 'var(--panel-2)', borderRadius: 8, marginBottom: 5 }}>
                      <b>{c2.nombre.slice(0, 40)}</b> <span className="muted">· {c2.tipo} · {num(c2.distance)} m</span>
                      <div className="muted" style={{ fontSize: 10 }}>→ {c2.accion}</div>
                    </div>
                  ))}
                  {!(d.plan_inicial.convenios_sugeridos || []).length && <p className="muted" style={{ fontSize: 11 }}>Sin recetadores privados a ≤1.5 km.</p>}
                </div>
              </div>
            </div>
          )}

          {/* 💰 Paisaje de precios de los rivales futuros */}
          {(d.precios_zona?.items || []).length > 0 && (
            <div style={CARD}>
              <strong style={{ fontSize: 13 }}>💰 Precios de tus rivales futuros</strong>
              <p className="muted" style={{ fontSize: 10.5, margin: '2px 0 10px' }}>
                Los productos más presentes entre las {num(d.precios_zona.n_boticas_muestra)} boticas a ≤1 km — precio POR UNIDAD (mediana y rango). Así sabrás con qué precios competirás desde el día 1.
              </p>
              {(() => {
                const items = d.precios_zona.items;
                const max = Math.max(1, ...items.map((x) => x.maximo));
                return items.map((x, i) => (
                  <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, 1.2fr) 1fr auto auto', gap: 10, alignItems: 'center', fontSize: 11.5, padding: '5px 0', borderBottom: '1px solid var(--line)' }}>
                    <span style={{ fontWeight: 650 }}>{x.producto}{x.concent ? <span className="muted"> {x.concent}</span> : null}</span>
                    <span style={{ position: 'relative', height: 12, background: 'var(--panel-2)', borderRadius: 6 }}>
                      <span style={{ position: 'absolute', left: `${(x.minimo / max) * 100}%`, width: `${Math.max(2, ((x.maximo - x.minimo) / max) * 100)}%`, top: 4, bottom: 4, background: 'color-mix(in srgb, var(--primary) 25%, transparent)', borderRadius: 4 }} />
                      <span style={{ position: 'absolute', left: `calc(${(x.mediana / max) * 100}% - 2px)`, width: 4, top: 1, bottom: 1, background: 'var(--primary)', borderRadius: 2 }} />
                    </span>
                    <span style={{ fontWeight: 750, whiteSpace: 'nowrap' }}>S/ {x.mediana.toFixed(2)}</span>
                    <span className="muted" style={{ fontSize: 10, whiteSpace: 'nowrap' }}>{x.minimo.toFixed(2)}–{x.maximo.toFixed(2)} · {x.n_boticas} bot.</span>
                  </div>
                ));
              })()}
            </div>
          )}

          {/* 🌍 Zonas sugeridas cercanas con mapa y motivos */}
          {(d.zonas_sugeridas || []).length > 0 && (
            <div style={CARD}>
              <strong style={{ fontSize: 13 }}>🌍 Otras zonas sugeridas cerca</strong>
              <p className="muted" style={{ fontSize: 10.5, margin: '2px 0 10px' }}>
                Distritos vecinos rankeados por demanda desatendida (recetadores ÷ boticas) — por si esta dirección no convence.
              </p>
              <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
                {d.zonas_sugeridas.map((z, i) => (
                  <div key={i} style={{ border: '1px solid var(--line)', borderRadius: 12, overflow: 'hidden' }}>
                    {z.mapa_b64 && <img src={`data:image/png;base64,${z.mapa_b64}`} alt={`Zona sugerida ${z.distrito}`} style={{ width: '100%', display: 'block' }} />}
                    <div style={{ padding: '10px 12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                        <strong style={{ fontSize: 12.5 }}>{i + 1}. {z.distrito}</strong>
                        <span style={{ fontSize: 13, fontWeight: 850, color: 'var(--primary)', whiteSpace: 'nowrap' }}>{z.ratio} rec/botica</span>
                      </div>
                      <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 10.8, color: 'var(--muted)', lineHeight: 1.5 }}>
                        {(z.motivos || []).map((mo, j) => <li key={j}>{mo}</li>)}
                      </ul>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Listas con nombre (regla: ningún número sin su lista) */}
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
            <div style={CARD}>
              <strong style={{ fontSize: 12.5 }}>🏥 Recetadores cerca (RENIPRESS)</strong>
              {(r?.top || []).map((x, i) => (
                <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5, padding: '5px 0', borderBottom: '1px solid var(--line)' }}>
                  <span style={{ fontWeight: 650 }}>{x.nombre}</span>
                  <span className="muted" style={{ whiteSpace: 'nowrap' }}>{num(x.distance)} m</span>
                </div>
              ))}
              {!(r?.top || []).length && <p className="muted" style={{ fontSize: 11.5 }}>Sin IPRESS a ≤1.5 km.</p>}
            </div>
            <div style={CARD}>
              <strong style={{ fontSize: 12.5 }}>🥊 Competencia cerca (DIGEMID)</strong>
              {(c?.top || []).map((x, i) => (
                <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5, padding: '5px 0', borderBottom: '1px solid var(--line)' }}>
                  <span style={{ fontWeight: 650 }}>{x.nombre}</span>
                  <span className="muted" style={{ whiteSpace: 'nowrap' }}>{num(x.distance)} m</span>
                </div>
              ))}
              {!(c?.top || []).length && <p className="muted" style={{ fontSize: 11.5 }}>Sin boticas geocodificadas a ≤1.5 km.</p>}
            </div>
            {m && (
              <div style={CARD}>
                <strong style={{ fontSize: 12.5 }}>🦠 Qué enferma en {d.distrito} <span className="muted" style={{ fontWeight: 400, fontSize: 10.5 }}>({m.fuente} · {m.anio})</span></strong>
                {(m.top || []).map((x, i) => (
                  <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5, padding: '5px 0', borderBottom: '1px solid var(--line)' }}>
                    <span style={{ fontWeight: 650 }}>{x.codigo} · {x.descripcion.slice(0, 34)}</span>
                    <span className="muted" style={{ whiteSpace: 'nowrap' }}>{num(x.casos)}</span>
                  </div>
                ))}
                <div style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                  <div style={{ fontSize: 11, fontWeight: 750, marginBottom: 5 }}>Por etapa de vida</div>
                  {(m.etapas || []).map((e2, i) => (
                    <div key={i} style={{ marginBottom: 7 }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '64px 1fr 44px', gap: 8, alignItems: 'center', fontSize: 10.8 }}>
                        <span style={{ fontWeight: 750 }}>{e2.etapa}</span>
                        <span style={{ height: 7, background: 'var(--panel-2)', borderRadius: 4, overflow: 'hidden' }}>
                          <span style={{ display: 'block', height: '100%', width: `${e2.pct}%`, background: 'var(--primary)', borderRadius: 4 }} />
                        </span>
                        <span style={{ fontWeight: 750, textAlign: 'right' }}>{e2.pct}%</span>
                      </div>
                      {(e2.top || []).length > 0 && (
                        <div className="muted" style={{ fontSize: 9.5, marginTop: 1, paddingLeft: 72 }}>
                          {e2.top.map((t2) => t2.descripcion.slice(0, 26)).join(' · ')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <p className="muted" style={{ fontSize: 10 }}>
            Fuentes: RENIPRESS-SUSALUD georreferenciado · boticas DIGEMID geocodificadas · denuncias PNP · morbilidad REUNIS-HISMINSA · Google Places. Sin datos de ninguna botica propia: evaluación pura de la zona.
          </p>
        </div>
      )}
    </section>
  );
}
