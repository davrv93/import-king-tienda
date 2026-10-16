// ══════════════════════════════════════════════════════════════════════════
// Lo mínimo del sistema de diseño que pinta el ARMAZÓN (barra, menú, avisos):
// Button y los toasts. Separado de components/ui.jsx (plan de rendimiento,
// entrada JS) para que la tabla, los modales, los selectores y la capa móvil
// no viajen en index-*.js: ui.jsx los re-exporta, así que las vistas siguen
// importando de ui.jsx o de core/shared.jsx como siempre.
// ══════════════════════════════════════════════════════════════════════════
import { useState, useCallback } from 'react';


export function Button({ variant = 'ghost', size = 'md', children, ...props }) {
  return (
    <button {...props} className={`btn ${variant} ${size} ${props.className || ''}`}>
      {children}
    </button>
  );
}

export function useToast() {
  const [toasts, setToasts] = useState([]);
  const add = useCallback((msg, type = 'success') => {
    const id = Date.now() + Math.random();
    setToasts(t => [...t, { id, msg, type }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 2800);
  }, []);
  return { toasts, add };
}

export function ToastContainer({ toasts }) {
  return (
    <div className="toast-container">
      {toasts.map(t => (
        <div key={t.id} className={`toast toast-${t.type}`}>{t.msg}</div>
      ))}
    </div>
  );
}