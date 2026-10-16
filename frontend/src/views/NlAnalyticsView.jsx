import React, { useEffect, useState } from 'react';
import { Badge, Button, useToast } from '../core/shared.jsx';
import { CARD, NotInstalled, isGate } from '../components/microapps/kit.jsx';
import { fetchSuggestions, ask } from '../services/nlAnalyticsService.js';

// ══════════════════════════════════════════════════════════════════════════
// Pregúntale a tus datos (nl-analytics)
//
// El boticario pregunta en español y recibe cifras REALES de su empresa.
//
// Cómo funciona de verdad (importa para redactar los mensajes): el backend
// tiene un CATÁLOGO CERRADO de consultas SQL ya escritas. La IA solo clasifica
// la pregunta hacia una de ellas — nunca genera SQL, nunca calcula. Si la
// pregunta no cae en el catálogo, el backend responde `entendido: false`, y eso
// NO es un error: es que esa pregunta no está en la lista. Se dice así, con
// amabilidad, y se muestran los atajos que sí funcionan.
//
// Esta app NO lleva ImpactHero: es un chat, no un diagnóstico. El protagonista
// es la caja de pregunta.
// ══════════════════════════════════════════════════════════════════════════

export function NlAnalyticsView({ toast: toastProp, navigate }) {
  const fallbackToast = useToast?.();
  const toast = toastProp || fallbackToast?.toast || (() => {});

  const [grupos, setGrupos] = useState([]);
  const [gate, setGate] = useState(false);
  const [pregunta, setPregunta] = useState('');
  const [cargando, setCargando] = useState(false);
  const [res, setRes] = useState(null);
  const [historial, setHistorial] = useState([]);

  const preguntar = async (texto) => {
    const q = String(texto ?? pregunta).trim();
    if (q.length < 3) { toast('Escribe una pregunta un poco más larga.', 'warning'); return; }
    setPregunta(q);
    setCargando(true);
    try {
      const r = await ask(q);
      setRes(r);
      if (r?.entendido) setHistorial((h) => [q, ...h.filter((x) => x !== q)].slice(0, 6));
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      toast('No se pudo consultar: ' + e.message, 'warning');
    } finally {
      setCargando(false);
    }
  };

  // Efecto declarado después de los estados que toca (setGrupos / setGate).
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetchSuggestions();
        if (alive) setGrupos(r.grupos || []);
      } catch (e) {
        if (alive && isGate(e)) setGate(true);
      }
    })();
    return () => { alive = false; };
  }, []);

  if (gate) return <NotInstalled icon="💬" title="Consulta Analítica en Lenguaje Natural" navigate={navigate} />;

  const filas = (res && res.filas) || [];
  const fueraDeCatalogo = !!res && !res.entendido;

  return (
    <div className="grid-12">
      {/* ── La pregunta: es la app entera, va arriba y grande ─────────── */}
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>💬 Pregúntale a tus datos</h2>
          <span className="muted" style={{ fontSize: 11.5 }}>Las cifras salen de tus ventas e inventario reales</span>
        </div>

        <div style={{
          borderRadius: 14, padding: '14px 16px',
          background: 'color-mix(in srgb, var(--primary, #0f766e) 6%, var(--panel-2))',
          border: '1px solid color-mix(in srgb, var(--primary, #0f766e) 28%, transparent)',
        }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              value={pregunta}
              onChange={(e) => setPregunta(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') preguntar(); }}
              placeholder="¿Cuánto vendí este mes?"
              style={{
                flex: '1 1 320px', minWidth: 240, padding: '13px 15px', borderRadius: 10, fontSize: 17,
                border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)',
              }}
            />
            <Button variant="primary" onClick={() => preguntar()} disabled={cargando}>
              {cargando ? 'Consultando…' : 'Preguntar'}
            </Button>
          </div>

          {historial.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8, alignItems: 'center' }}>
              <span className="muted" style={{ fontSize: 11 }}>Recientes:</span>
              {historial.map((h) => (
                <button key={h} onClick={() => preguntar(h)} disabled={cargando}
                  style={{ fontSize: 11, padding: '2px 9px', borderRadius: 999, border: '1px dashed var(--line)', background: 'transparent', color: 'var(--muted)', cursor: 'pointer' }}>
                  {h}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* ── La respuesta ─────────────────────────────────────────────── */}
      {res && (
        <section className="panel span-12">
          {fueraDeCatalogo ? (
            // No falló nada: la pregunta simplemente no está en el catálogo de
            // consultas. Se dice tal cual, sin cara de error, y se empuja a los
            // atajos de abajo que sí están cubiertos.
            <div style={{ ...CARD, background: 'color-mix(in srgb, var(--info, #0284c7) 9%, var(--panel-2))' }}>
              <strong style={{ fontSize: 13.5 }}>🙂 Esa pregunta todavía no la tengo cubierta</strong>
              <p style={{ fontSize: 12.5, margin: '6px 0 0', lineHeight: 1.55 }}>
                Respondo con un catálogo fijo de consultas ya preparadas sobre tus ventas, productos y clientes —
                así ningún número sale inventado. “{res.pregunta || pregunta}” no calza con ninguna de ellas.
                Elige uno de los atajos de abajo o reformula usando esas mismas palabras.
              </p>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>{res.titulo}</h3>
                {res.ai
                  ? <Badge type="info">✨ interpretada con IA</Badge>
                  : <Badge type="neutral">interpretada por palabras clave</Badge>}
              </div>
              {res.resumen && <p style={{ fontSize: 14, margin: '8px 0 10px', lineHeight: 1.5 }}>{res.resumen}</p>}

              {filas.length === 0 ? (
                <p className="muted" style={{ fontSize: 12.5 }}>No hay datos para esa consulta.</p>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                        {(res.columnas || []).map((c) => (
                          <th key={c} style={{ padding: '6px 8px', borderBottom: '1px solid var(--line)', whiteSpace: 'nowrap' }}>{c}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filas.map((fila, i) => (
                        <tr key={i} style={{ borderBottom: '1px solid var(--line)' }}>
                          {fila.map((celda, j) => (
                            <td key={j} style={{ padding: '6px 8px', fontVariantNumeric: 'tabular-nums', whiteSpace: j === 0 ? 'normal' : 'nowrap' }}>{celda}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {res.consulta_desc && (
                <p className="muted" style={{ fontSize: 10.5, marginTop: 8 }}>
                  Se consultó: {res.consulta_desc}. Los números salen directo de tu base de datos; la IA solo eligió qué consulta correr.
                </p>
              )}
            </>
          )}
        </section>
      )}

      {/* ── Atajos: las preguntas que el catálogo sí responde ─────────── */}
      {grupos.length > 0 && (
        <section className="panel span-12">
          <h3 style={{ margin: '0 0 2px', fontSize: 14 }}>⚡ Preguntas que puedo responder</h3>
          <p className="muted" style={{ fontSize: 11.5, margin: '0 0 10px' }}>
            Un clic y listo. Están escritas tal como el sistema las entiende.
          </p>
          {/* Todo en un solo panel con los grupos como etiqueta: cuatro paneles
              separados para 13 atajos era más marco que contenido. */}
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))' }}>
            {grupos.map((g) => (
              <div key={g.titulo} style={{ minWidth: 0 }}>
                <div className="muted" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: .3, marginBottom: 5 }}>
                  {g.titulo}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {(g.preguntas || []).map((p) => (
                    <button key={p} onClick={() => preguntar(p)} disabled={cargando}
                      style={{
                        textAlign: 'left', padding: '7px 10px', borderRadius: 999, fontSize: 12,
                        border: '1px solid var(--line)', background: 'var(--panel)',
                        color: 'var(--text)', cursor: cargando ? 'default' : 'pointer',
                      }}>
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export default NlAnalyticsView;
