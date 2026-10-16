import * as Shared from '../core/shared.jsx';

const { React, Button } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Kit de MAQUETAS para los manuales de usuario.
 *
 * Objetivo: que cada manual explique paso a paso Y muestre "formularios HTML
 * calcados" de la pantalla real, para que el usuario se ubique. Los mockups
 * usan clases reales de la app cuando aplica y, si no, estilos neutrales que
 * imitan la UI. TODO es demostrativo: al hacer clic avisan que es una maqueta,
 * no ejecutan nada.
 *
 * Lo consumen los componentes de src/components/manuals/*.jsx.
 * ══════════════════════════════════════════════════════════════════════════ */

export function useManualDemo(toast) {
  return () => toast?.('Esto es una maqueta del manual — en la pantalla real sí funciona.', 'info');
}

// Marco con borde punteado + leyenda: deja claro que es una demostración.
export function Maqueta({ children, caption }) {
  return (
    <div style={{ margin: '10px 0 4px' }}>
      <div style={{
        padding: 14, borderRadius: 12, border: '1.5px dashed var(--line)',
        background: 'var(--panel-2, rgba(120,130,150,.06))', overflowX: 'auto',
      }}>
        {children}
      </div>
      {caption && <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>▲ {caption}</div>}
    </div>
  );
}

// Sección numerada del manual (título + cuerpo).
export function Paso({ n, titulo, children }) {
  return (
    <div className="settings-group" style={{ marginTop: 16 }}>
      <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {n != null && (
          <span style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            width: 22, height: 22, borderRadius: '50%', background: 'var(--primary)', color: '#fff',
            fontSize: 12, fontWeight: 700, flex: 'none',
          }}>{n}</span>
        )}
        {titulo}
      </h3>
      {children}
    </div>
  );
}

// Lista de pasos/viñetas con explicación.
export function Lista({ items, ordered = false }) {
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag style={{ fontSize: 13, lineHeight: 1.7, paddingLeft: 20, margin: '8px 0' }}>
      {items.map((it, i) => (
        <li key={i}>
          {typeof it === 'string' ? it : (<><strong>{it.t}</strong>{it.d ? ` — ${it.d}` : ''}</>)}
        </li>
      ))}
    </Tag>
  );
}

// Aviso destacado (info / warning / danger / ok).
export function Callout({ tone = 'info', title, children }) {
  const tones = {
    info:    { icon: 'ℹ️', bg: 'rgba(75,159,255,.10)', bd: 'rgba(75,159,255,.35)' },
    warning: { icon: '⚠️', bg: 'rgba(245,165,36,.12)', bd: 'rgba(245,165,36,.4)' },
    danger:  { icon: '⛔', bg: 'rgba(229,72,77,.10)', bd: 'rgba(229,72,77,.35)' },
    ok:      { icon: '✅', bg: 'rgba(48,164,108,.10)', bd: 'rgba(48,164,108,.35)' },
    tip:     { icon: '💡', bg: 'var(--panel-2, rgba(120,130,150,.08))', bd: 'var(--line)' },
  };
  const t = tones[tone] || tones.info;
  return (
    <div style={{ display: 'flex', gap: 9, alignItems: 'flex-start', padding: '10px 12px', borderRadius: 10, background: t.bg, border: `1px solid ${t.bd}`, margin: '8px 0', fontSize: 12.5, lineHeight: 1.5 }}>
      <span style={{ flex: 'none' }}>{t.icon}</span>
      <span>{title && <strong>{title}. </strong>}{children}</span>
    </div>
  );
}

// ── Primitivas de FORMULARIO (calcan el look de la app) ─────────────────────

export function MockField({ label, value, placeholder, type = 'text', hint, demo }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 }}>
      {label && <span style={{ fontWeight: 600 }}>{label}</span>}
      {type === 'select' ? (
        <div onClick={demo} style={{ padding: '7px 9px', border: '1.5px solid var(--line)', borderRadius: 8, background: 'var(--panel-bg, #fff)', display: 'flex', justifyContent: 'space-between', cursor: 'pointer' }}>
          <span style={{ opacity: value ? 1 : .5 }}>{value || placeholder || 'Seleccionar…'}</span><span style={{ opacity: .5 }}>▾</span>
        </div>
      ) : (
        <div onClick={demo} style={{ padding: '7px 9px', border: '1.5px solid var(--line)', borderRadius: 8, background: 'var(--panel-bg, #fff)', cursor: 'text' }}>
          <span style={{ opacity: value ? 1 : .45 }}>{value || placeholder || ''}</span>
        </div>
      )}
      {hint && <span className="muted" style={{ fontSize: 10.5 }}>{hint}</span>}
    </label>
  );
}

// Rejilla de campos (form-grid de la app).
export function MockForm({ children, cols = 2 }) {
  return (
    <div style={{ display: 'grid', gap: 10, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {children}
    </div>
  );
}

export function MockButton({ children, variant = 'default', demo, small }) {
  const styles = {
    default: { background: 'var(--panel-bg, #fff)', color: 'inherit', border: '1.5px solid var(--line)' },
    primary: { background: 'var(--primary, #0f2d55)', color: '#fff', border: '1.5px solid var(--primary, #0f2d55)' },
    danger:  { background: '#e5484d', color: '#fff', border: '1.5px solid #e5484d' },
    ghost:   { background: 'transparent', color: 'inherit', border: '1.5px solid var(--line)' },
  };
  const s = styles[variant] || styles.default;
  return (
    <button type="button" onClick={demo} style={{ ...s, padding: small ? '5px 10px' : '8px 14px', borderRadius: 8, fontSize: small ? 12 : 13, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}>
      {children}
    </button>
  );
}

export function MockToolbar({ children }) {
  return <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>{children}</div>;
}

// Pestañas (chips) de una vista.
export function MockTabs({ tabs, active = 0, demo }) {
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', borderBottom: '1px solid var(--line)', paddingBottom: 8 }}>
      {tabs.map((t, i) => (
        <button key={i} type="button" onClick={demo} style={{
          padding: '6px 12px', borderRadius: 8, fontSize: 12.5, fontWeight: i === active ? 700 : 500, cursor: 'pointer',
          border: `1.5px solid ${i === active ? 'var(--primary)' : 'var(--line)'}`,
          background: i === active ? 'var(--primary)' : 'transparent',
          color: i === active ? '#fff' : 'inherit',
        }}>{t}</button>
      ))}
    </div>
  );
}

// Tabla calcada (encabezados + filas de ejemplo).
export function MockTable({ columns, rows }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr>
            {columns.map((c, i) => (
              <th key={i} style={{ textAlign: 'left', padding: '7px 9px', borderBottom: '2px solid var(--line)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '.03em', opacity: .75, whiteSpace: 'nowrap' }}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((cell, ci) => (
                <td key={ci} style={{ padding: '7px 9px', borderBottom: '1px solid var(--line)', whiteSpace: 'nowrap' }}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Chip/badge de estado.
export function MockBadge({ children, tone = 'default' }) {
  const tones = {
    default: { c: 'inherit', b: 'var(--line)', bg: 'transparent' },
    ok:      { c: '#1a7f4b', b: 'rgba(48,164,108,.4)', bg: 'rgba(48,164,108,.12)' },
    warning: { c: '#9a6700', b: 'rgba(245,165,36,.5)', bg: 'rgba(245,165,36,.15)' },
    danger:  { c: '#c0343a', b: 'rgba(229,72,77,.45)', bg: 'rgba(229,72,77,.12)' },
    info:    { c: '#1560bd', b: 'rgba(75,159,255,.45)', bg: 'rgba(75,159,255,.12)' },
  };
  const t = tones[tone] || tones.default;
  return (
    <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: t.c, border: `1px solid ${t.b}`, background: t.bg }}>{children}</span>
  );
}

// Tarjeta KPI (dashboard).
export function MockKpi({ label, value, tone }) {
  const bar = tone === 'danger' ? '#e5484d' : tone === 'warning' ? '#f5a524' : tone === 'ok' ? '#30a46c' : 'var(--primary)';
  return (
    <div style={{ padding: '10px 12px', border: '1.5px solid var(--line)', borderRadius: 10, borderLeft: `4px solid ${bar}`, minWidth: 130 }}>
      <div className="muted" style={{ fontSize: 11 }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 800 }}>{value}</div>
    </div>
  );
}

// Encabezado estándar de un manual (icono + título + resumen + abrir pantalla).
export function ManualHeader({ icon, title, children }) {
  return (
    <div style={{ marginBottom: 4 }}>
      <h2 style={{ margin: '0 0 4px' }}><span style={{ marginRight: 8 }}>{icon}</span>{title}</h2>
      {children && <p className="muted" style={{ margin: 0, maxWidth: 640 }}>{children}</p>}
    </div>
  );
}

export { Button };
