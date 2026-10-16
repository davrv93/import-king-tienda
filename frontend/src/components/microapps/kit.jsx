import React, { useState } from 'react';
import { apiFetch, Button, getStoredAuth } from '../../core/shared.jsx';
import { usePermission } from '../../core/permissions.js';
import { Modal } from '../ui.jsx';
import { useEsMovil } from '../../core/movil.js';

// Kit compartido de las microapps del MicroHub: tarjetas KPI, gate de
// "no instalada" y badges de severidad, para que todas se vean iguales.

export const CARD = { padding: 14, borderRadius: 12, border: '1px solid var(--line)', background: 'var(--panel-2)' };
export const num = (v) => Number(v || 0).toLocaleString('es-PE');

export const SEV_TONE = {
  alta: 'var(--danger)', alto: 'var(--danger)',
  media: 'var(--warning)', medio: 'var(--warning)',
  baja: 'var(--info)', bajo: 'var(--info)',
  ok: 'var(--success)', info: 'var(--muted)',
};

export function SevBadge({ sev }) {
  const tone = SEV_TONE[sev] || 'var(--muted)';
  return (
    <span style={{ fontSize: 10.5, fontWeight: 700, color: '#fff', background: tone, borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap' }}>
      {String(sev || 'info').toUpperCase()}
    </span>
  );
}

export function Metric({ label, value, delta, hint, tone = 'var(--text)', explain = null }) {
  const dTone = delta === null || delta === undefined ? null : (delta >= 0 ? 'var(--success)' : 'var(--danger)');
  return (
    <div style={{ ...CARD, minWidth: 0 }}>
      <div className="muted" style={{ fontSize: 11.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: .3 }}>
        {label}{explain && <Explain title={explain.title || label} formula={explain.formula} data={explain.data} />}
      </div>
      <div style={{ fontSize: 20, fontWeight: 800, color: tone, marginTop: 4, lineHeight: 1.1, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginTop: 3, flexWrap: 'wrap' }}>
        {dTone && <span style={{ fontSize: 11.5, fontWeight: 700, color: dTone }}>{delta >= 0 ? '▲' : '▼'} {Math.abs(delta)}%</span>}
        {hint && <span className="muted" style={{ fontSize: 11.5 }}>{hint}</span>}
      </div>
    </div>
  );
}

export function MetricRow({ children }) {
  // En 393px `auto-fit` con mínimo de 150px da dos columnas de 170px: la cifra
  // «S/ 18,353.56» ya no cabe y se parte. Dos por fila, fijas, con mínimo 0,
  // que es lo que el diseño móvil pide para un indicador con importe.
  const movil = useEsMovil();
  const columnas = movil ? 'repeat(2, minmax(0, 1fr))' : 'repeat(auto-fit, minmax(150px, 1fr))';
  return <div style={{ display: 'grid', gridTemplateColumns: columnas, gap: 10 }}>{children}</div>;
}

export function NotInstalled({ icon, title, navigate }) {
  return (
    <section className="panel span-12">
      <h2 style={{ marginTop: 0 }}>{icon} {title}</h2>
      <p className="muted">Esta aplicación no está instalada o activa en tu empresa.</p>
      <Button variant="primary" onClick={() => navigate && navigate('microhub')}>Ir a Aplicaciones</Button>
    </section>
  );
}

// Hook simple para el andamiaje común: gate + toast + estado de carga.
export function isGate(err) {
  return /instalada|app_not_installed/i.test(err?.message || '');
}

const moneyFmt = (v) => 'S/ ' + Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * ImpactHero — el número que responde "¿por qué me importa esta app hoy?".
 * Va SIEMPRE arriba de todo, con el veredicto (IA o reglas) debajo.
 *
 * `unit` decide la unidad del número:
 *   'money' (por defecto) → S/ 1,234.56
 *   cualquier otra cadena → 1,234 productos · 17 horas · 25 pares…
 *   null                  → se imprime `amount` tal cual (ya viene formateado)
 *
 * NO todas las apps tienen un número honesto en soles: un planificador de
 * turnos mide cobertura horaria y un buscador no mide nada. Inventarles un
 * "S/ que estás perdiendo" sería compactar a costa de mentir, así que en esos
 * casos se usa la unidad real. Si una app no tiene ningún número que justifique
 * un hero, la respuesta correcta es no ponerle uno.
 */
export function ImpactHero({ icon = '💰', amount = 0, label, sub, verdict, ai, tone = 'var(--danger)', explain = null, unit = 'money' }) {
  const shown = unit === 'money' ? moneyFmt(amount)
    : unit === null ? String(amount)
    : `${num(amount)} ${unit}`;
  return (
    <div style={{
      borderRadius: 14, padding: '16px 18px', marginBottom: 14,
      background: `color-mix(in srgb, ${tone} 7%, var(--panel-2))`,
      border: `1px solid color-mix(in srgb, ${tone} 30%, transparent)`,
    }}>
      <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 30, lineHeight: 1 }}>{icon}</span>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 27, fontWeight: 850, color: tone, lineHeight: 1.05, fontVariantNumeric: 'tabular-nums' }}>
            {shown}{explain && <Explain title={explain.title || label} formula={explain.formula} data={explain.data} />}
          </div>
          <div style={{ fontSize: 12.5, fontWeight: 700, marginTop: 2 }}>{label}</div>
          {sub && <div className="muted" style={{ fontSize: 11.5, marginTop: 1 }}>{sub}</div>}
        </div>
      </div>
      {verdict && (
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--line)', fontSize: 13, lineHeight: 1.5 }}>
          {verdict}
          <div className="muted" style={{ fontSize: 10.5, marginTop: 3 }}>
            {ai ? '🤖 veredicto redactado con IA sobre tus datos' : '📊 veredicto calculado sobre tus datos'}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Explain — la lupa de confianza 🔍. Junto a cualquier dato calculado o
 * conclusión: hover muestra un tooltip con el fundamento; click abre el modal
 * de TRAZABILIDAD con los datos base y explicación IA opcional (Gemini con
 * contexto controlado — nunca inventa cifras).
 *
 * Uso: <Explain title="Capital inmovilizado" formula="stock × costo de..." data={{...}} />
 */
export function Explain({ title = 'Este dato', formula, data = null, inline = true }) {
  const [hover, setHover] = useState(false);
  const [open, setOpen] = useState(false);
  const [aiText, setAiText] = useState(null);
  const [aiBusy, setAiBusy] = useState(false);

  if (!formula) return null;

  const askAi = async () => {
    setAiBusy(true);
    try {
      const r = await apiFetch('/apphub/explain', {
        method: 'POST',
        body: JSON.stringify({ topic: title, formula, data: data || {} }),
      });
      setAiText({ text: r.text, ai: r.ai });
    } catch (e) {
      setAiText({ text: 'No se pudo generar la explicación: ' + e.message, ai: false });
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <span style={{ position: 'relative', display: inline ? 'inline-flex' : 'flex', verticalAlign: 'middle' }}>
      <button
        type="button"
        aria-label={`Cómo se calcula: ${title}`}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
        onClick={(e) => { e.stopPropagation(); setHover(false); setOpen(true); }}
        style={{
          border: 'none', background: 'transparent', cursor: 'pointer', padding: '0 3px',
          fontSize: 12, lineHeight: 1, opacity: 0.75,
        }}
      >🔍</button>

      {hover && (
        <span role="tooltip" style={{
          position: 'absolute', zIndex: 60, bottom: 'calc(100% + 8px)', left: '50%',
          transform: 'translateX(-50%)', width: 260, padding: '10px 12px',
          background: 'var(--panel)', border: '1px solid var(--line-strong, var(--line))',
          borderRadius: 10, boxShadow: 'var(--shadow, 0 8px 24px rgba(0,0,0,.18))',
          fontSize: 11.5, lineHeight: 1.5, color: 'var(--text)', textAlign: 'left',
          pointerEvents: 'none',
        }}>
          <span style={{ display: 'block', fontWeight: 700, marginBottom: 3 }}>¿De dónde sale este dato?</span>
          {String(formula).slice(0, 220)}{String(formula).length > 220 ? '…' : ''}
          <span className="muted" style={{ display: 'block', marginTop: 5, fontSize: 10 }}>👆 clic para ver la trazabilidad completa</span>
        </span>
      )}

      <Modal
        open={open}
        title={`🔍 Trazabilidad · ${title}`}
        width="md"
        onClose={() => { setOpen(false); setAiText(null); }}
        footer={(
          <div className="btn-row">
            <Button onClick={() => { setOpen(false); setAiText(null); }}>Cerrar</Button>
            <Button variant="primary" onClick={askAi} disabled={aiBusy}>
              {aiBusy ? 'Consultando…' : '🤖 Explícamelo con IA'}
            </Button>
          </div>
        )}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <strong style={{ fontSize: 12.5 }}>📐 Cómo se calcula</strong>
            <p style={{ fontSize: 12.5, margin: '4px 0 0', lineHeight: 1.55, whiteSpace: 'pre-line' }}>{formula}</p>
          </div>
          {data && Object.keys(data).length > 0 && (
            <div>
              <strong style={{ fontSize: 12.5 }}>🧾 Datos base usados</strong>
              <div style={{ overflowX: 'auto', marginTop: 5 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                  <tbody>
                    {Object.entries(data).map(([kk, v]) => (
                      <tr key={kk} style={{ borderBottom: '1px solid var(--line)' }}>
                        <td style={{ padding: '4px 8px', color: 'var(--muted)', whiteSpace: 'nowrap' }}>{kk.replace(/_/g, ' ')}</td>
                        <td style={{ padding: '4px 8px', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          {typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '—')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {aiText && (
            <div style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--primary-bg, rgba(6,122,111,.07))', border: '1px solid var(--primary-border, var(--line))' }}>
              <strong style={{ fontSize: 12.5 }}>{aiText.ai ? '🤖 Explicación de la IA' : '📊 Explicación'}</strong>
              <p style={{ fontSize: 12.5, margin: '4px 0 0', lineHeight: 1.55 }}>{aiText.text}</p>
              {aiText.ai && <p className="muted" style={{ fontSize: 10, margin: '5px 0 0' }}>La IA solo interpreta los datos base de arriba; no consulta nada más ni inventa cifras.</p>}
            </div>
          )}
          <p className="muted" style={{ fontSize: 10.5, margin: 0 }}>
            Todos los indicadores se calculan sobre tus datos reales (ventas, productos, inventario). Esta ficha existe para que puedas auditar cualquier número.
          </p>
        </div>
      </Modal>
    </span>
  );
}

/**
 * ActionPlan — acciones concretas, cada una con su impacto.
 * Cada acción: { icon, title, detail, impact, impact_label, unit }.
 * `unit` sigue la misma regla que ImpactHero: 'money' por defecto, una cadena
 * para unidades reales ('productos', 'horas') o null si `impact` ya viene
 * formateado. Una acción sin `impact` se muestra igual, solo con su detalle:
 * es preferible a colgarle una cifra inventada.
 */
export function ActionPlan({ actions = [], title = '🎯 Plan de acción' }) {
  // Un botón que lleva a una pantalla que tu rol no puede abrir es peor que no
  // tener botón: prometes una salida y entregas un "permiso denegado". Cada
  // acción declara su destino en `view`; si el rol no lo alcanza, se muestra la
  // acción sin botón — el consejo sigue siendo válido, solo lo ejecuta otra
  // persona. Sin sesión, usePermission cae al rol más restringido.
  const { canAccess } = usePermission(getStoredAuth()?.user || null);
  // Cada acción es una tarjeta con título, impacto, detalle y botón: en un
  // teléfono van una debajo de otra. Con `minmax(250px)` en 393px cabía una
  // sola igual, pero estirada al ancho del panel menos nada de margen.
  const movil = useEsMovil();

  if (!actions.length) return null;
  return (
    <div style={{ marginBottom: 14 }}>
      <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>{title}</h3>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: movil ? 'minmax(0, 1fr)' : 'repeat(auto-fit, minmax(250px, 1fr))' }}>
        {actions.map((a, i) => (
          <div key={i} style={{ ...CARD, borderLeft: '4px solid var(--primary)', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
              <strong style={{ fontSize: 13.5 }}>{a.icon} {i + 1}. {a.title}</strong>
            </div>
            {(a.impact !== null && a.impact !== undefined) && (
              <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--success)', margin: '5px 0 2px', fontVariantNumeric: 'tabular-nums' }}>
                {a.impact_label}{' '}
                {a.unit === undefined || a.unit === 'money' ? moneyFmt(a.impact)
                  : a.unit === null ? String(a.impact)
                  : `${num(a.impact)} ${a.unit}`}
              </div>
            )}
            <p style={{ fontSize: 12, margin: 0, lineHeight: 1.45, color: 'var(--text-2, var(--text))' }}>{a.detail}</p>
            {/* Una acción que no se puede ejecutar es solo un consejo. Cuando
                la app sabe DÓNDE se arregla, el botón lleva directo ahí. */}
            {a.onClick && (!a.view || canAccess(a.view)) && (
              <div style={{ marginTop: 'auto', paddingTop: 10 }}>
                <Button size="sm" variant="primary" onClick={a.onClick}>{a.cta || 'Ir a resolverlo'} →</Button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
