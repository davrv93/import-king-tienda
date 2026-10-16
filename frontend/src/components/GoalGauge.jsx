import React from 'react';
import { Button } from '../core/shared.jsx';

// ══════════════════════════════════════════════════════════════════════════
// Meta mensual de ventas: gauge semicircular + celebración al superarla.
//
// Vive aquí (y no dentro de un dashboard concreto) porque la usan TODOS los
// verticales: farmacia y market en DashboardView, frigorífico en
// FrigoDashboardView. El dato viene del backend con la forma que arma
// App\Services\MonthlyGoal::block() — fuente única compartida con el reporte
// matutino y BI Comercial, así que definir la meta en cualquier pantalla vale
// en todas.
// ══════════════════════════════════════════════════════════════════════════

const money = (v) =>
  `S/ ${Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const pct = (v) => `${Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

const clamp = (v, min = 0, max = 100) => Math.max(min, Math.min(max, v));

/* ── Confeti CSS de celebración (determinista, sin librerías) ── */
const CONFETTI_COLORS = ['#f43f5e', '#f59e0b', '#10b981', '#0ea5e9', '#8b5cf6', '#ec4899', '#fbbf24'];

function ConfettiRain() {
  const pieces = Array.from({ length: 30 }, (_, i) => {
    const color = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    const left = (i * 37 + 11) % 100;          // dispersión pseudo-aleatoria estable
    const delay = ((i * 53) % 42) / 10;        // 0–4.1s
    const dur = 3 + ((i * 29) % 26) / 10;      // 3–5.5s
    const size = 6 + (i % 3) * 2.5;
    const round = i % 4 === 0;
    return (
      <i key={i} style={{
        left: `${left}%`, width: size, height: round ? size : size * 0.45,
        background: color, animationDelay: `${delay}s`, animationDuration: `${dur}s`,
        borderRadius: round ? '50%' : 2,
      }} />
    );
  });
  return <div className="goal-confetti" aria-hidden="true">{pieces}</div>;
}

export const GOAL_PARTY_CSS = `
.goal-confetti{position:absolute;inset:0;overflow:hidden;pointer-events:none;border-radius:16px}
.goal-confetti i{position:absolute;top:-14px;display:block;opacity:.95;animation:gc-fall linear infinite}
@keyframes gc-fall{0%{transform:translateY(-14px) rotate(0deg)}100%{transform:translateY(360px) rotate(560deg);opacity:.1}}
.goal-card-party{position:relative;animation:gc-glow 1.6s ease-in-out infinite;border-color:#34d399 !important}
@keyframes gc-glow{0%,100%{box-shadow:0 0 0 0 rgba(16,185,129,.22)}50%{box-shadow:0 0 28px 5px rgba(16,185,129,.38)}}
.goal-party-icon{display:inline-block;animation:gc-bounce 1s ease-in-out infinite}
@keyframes gc-bounce{0%,100%{transform:translateY(0) rotate(-10deg)}50%{transform:translateY(-7px) rotate(10deg)}}
.goal-party-text{background:linear-gradient(90deg,#059669,#0ea5e9,#8b5cf6,#f59e0b,#059669);background-size:300% 100%;
  -webkit-background-clip:text;background-clip:text;color:transparent;font-weight:800;animation:gc-shimmer 3s linear infinite}
@keyframes gc-shimmer{to{background-position:300% 0}}
@media (prefers-reduced-motion: reduce){.goal-confetti,.goal-card-party,.goal-party-icon,.goal-party-text{animation:none !important}
  .goal-confetti{display:none}}
`;

/**
 * @param goal   bloque de MonthlyGoal::block() o null si no hay meta definida
 * @param onEdit callback para definir/editar la meta
 * @param labels textos del rubro: en frigorífico se habla de "kilos vendidos",
 *               no de "ventas" a secas. Solo cambia el copy, no la mecánica.
 */
export function GoalGaugeCard({ goal, onEdit, onNewGoal, labels = {} }) {
  const titulo = labels.titulo || 'Meta de ventas del mes';
  const vacio = labels.vacio
    || 'Define una meta mensual para ver aquí el balance del mes y recibirla en el reporte matutino.';

  const box = {
    background: 'var(--surface, #fff)', border: '1px solid var(--line, #e2e8f0)',
    borderRadius: 16, padding: '16px 20px', marginBottom: 14,
    display: 'flex', gap: 24, alignItems: 'center', flexWrap: 'wrap',
  };

  if (!goal) {
    return (
      <div style={box}>
        <div style={{ fontSize: 26 }}>🎯</div>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontWeight: 800, fontSize: 14 }}>{titulo}</div>
          <div style={{ fontSize: 12.5, color: 'var(--muted, #64748b)' }}>{vacio}</div>
        </div>
        <Button size="sm" variant="primary" onClick={onEdit}>Definir meta</Button>
      </div>
    );
  }

  const p = clamp(Number(goal.progress_pct || 0));
  const ahead = Number(goal.progress_pct || 0) >= Number(goal.expected_pct || 0);
  const color = goal.achieved ? '#059669' : ahead ? '#0284c7' : '#d97706';
  const C = Math.PI * 80; // longitud del semicírculo r=80

  return (
    <div style={box} className={goal.achieved ? 'goal-card-party' : ''}>
      <style>{GOAL_PARTY_CSS}</style>
      {goal.achieved && <ConfettiRain />}
      <svg viewBox="0 0 200 112" width="215" style={{ flex: 'none' }}>
        <path d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke="#e8edf4" strokeWidth="15" strokeLinecap="round" />
        <path d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke={color} strokeWidth="15" strokeLinecap="round"
          strokeDasharray={`${(C * p) / 100} ${C}`} style={{ transition: 'stroke-dasharray .6s ease' }} />
        <text x="100" y="82" textAnchor="middle" style={{ font: '800 19px Arial', fill: 'var(--ink, #0f172a)' }}>{money(goal.month_to_date)}</text>
        <text x="100" y="100" textAnchor="middle" style={{ font: '11px Arial', fill: '#94a3b8' }}>de {money(goal.monthly)} · {pct(goal.progress_pct)}</text>
      </svg>
      <div style={{ flex: 1, minWidth: 230 }}>
        <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 3 }}>🎯 {labels.balance || 'Balance del mes vs meta'}</div>
        {goal.achieved ? (
          <div style={{ fontSize: 15, marginBottom: 6 }}>
            <span className="goal-party-icon">🎉</span>{' '}
            <span className="goal-party-text">¡META DEL MES SUPERADA!</span>{' '}
            <span className="goal-party-icon" style={{ animationDelay: '.3s' }}>🏆</span>
          </div>
        ) : (
          <div style={{ fontSize: 12.5, color, fontWeight: 700, marginBottom: 6 }}>
            {ahead
              ? `Vas adelante: ${pct(goal.progress_pct)} logrado vs ${pct(goal.expected_pct)} esperado a hoy`
              : `Aún no se supera la meta: ${pct(goal.progress_pct)} vs ${pct(goal.expected_pct)} esperado a hoy`}
          </div>
        )}
        <div style={{ fontSize: 12.5, color: 'var(--muted, #64748b)', lineHeight: 1.7 }}>
          {goal.achieved
            ? <>Superaste la meta por <b>{money(goal.month_to_date - goal.monthly)}</b> 💪<br /></>
            : <>Faltan <b>{money(goal.remaining)}</b> para la meta.<br /></>}
          Proyección al cierre del mes: <b>{money(goal.projection)}</b>
        </div>

        {/* Cumplida: se sugiere definir la meta del próximo periodo. El reinicio
            a 0 NO es automático — ocurre solo si el usuario acepta acá. */}
        {goal.suggest_new_goal && (
          <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 10, background: '#f0fdf6', border: '1px solid #86efac' }}>
            <div style={{ fontSize: 12.5, color: '#047857', fontWeight: 700, marginBottom: 7 }}>
              {goal.goal_reset
                ? 'Meta reiniciada en 0 — define la del próximo periodo.'
                : '¿Listo para la siguiente? Al definir una nueva, esta vuelve a 0.'}
            </div>
            <Button size="sm" variant="primary" onClick={onNewGoal || onEdit}>🎯 Definir nueva meta</Button>
          </div>
        )}
      </div>
      <Button size="sm" onClick={onEdit}>✎ Editar meta</Button>
    </div>
  );
}
