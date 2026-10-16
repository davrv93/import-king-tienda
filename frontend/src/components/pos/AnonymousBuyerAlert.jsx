import React, { useEffect, useMemo, useState } from 'react';
import { matchAnonymousBuyer } from '../../services/customersRepurchaseService.js';
import { useActiveMicroApps } from '../../core/shared.jsx';

// Espera tras el último cambio de la canasta antes de consultar (26-09-2026,
// antes 450 ms). Con 450 ms salían ~6 consultas por venta —cada producto,
// cantidad o promo— y cada una ocupaba un worker de php-fpm que el cobro
// necesitaba. 1,5 s deja pasar la ráfaga de cambios y consulta una o dos veces.
const ESPERA_MS = 1500;

/**
 * Aviso no invasivo para el mostrador. Solo trabaja con productos y un total:
 * nunca intenta convertir una huella anónima en una identidad.
 */
export function AnonymousBuyerAlert({
  cart = [],
  total = 0,
  customerDocument = '',
  customerId = null,
  navigate,
  months = 12,
}) {
  const [match, setMatch] = useState(null);
  // Sin la microapp activa no se consulta: el backend respondería 403 igual
  // (emanuelpharma hizo 376 llamadas así entre el 22 y el 26-09).
  const appActiva = useActiveMicroApps(true).includes('customers-repurchase');

  const items = useMemo(() => cart
    .filter(item => !(item.isService ?? item.is_service))
    .map(item => ({
      product_id: item.product_id || item.id,
      name: item.name || item.product_name || 'Producto',
      qty: Number(item.qty || 1),
    }))
    .filter(item => Number(item.product_id) > 0), [cart]);
  const signature = useMemo(() => JSON.stringify({ items, total }), [items, total]);

  useEffect(() => {
    if (!appActiva || !items.length || String(customerDocument || '').trim() || customerId) {
      setMatch(null);
      return undefined;
    }

    // Cada cambio de canasta cancela la consulta anterior (en espera o ya en
    // vuelo): solo la última canasta importa y el servidor no gasta un worker
    // en respuestas que nadie va a mirar.
    const control = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await matchAnonymousBuyer(items, total, months, control.signal);
        if (!control.signal.aborted) setMatch(response?.matched ? response.match : null);
      } catch {
        // La alerta es opcional: un POS sin la microapp activa debe seguir vendiendo.
        if (!control.signal.aborted) setMatch(null);
      }
    }, ESPERA_MS);

    return () => {
      control.abort();
      window.clearTimeout(timer);
    };
  }, [appActiva, signature, customerDocument, customerId, months]);

  if (!match) return null;

  const profileTab = match.estado === 'perdiendo' || match.estado === 'perdido' ? 'riesgo' : 'perfiles';
  const products = (match.products || []).join(' + ');
  const cadence = Number(match.average_interval_days || 0);

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 9,
        marginTop: 10,
        padding: '10px 12px',
        border: '1px solid #f5d48a',
        borderLeft: '4px solid #e6a321',
        borderRadius: 11,
        background: '#fffbeb',
        color: '#713f12',
        fontSize: 12,
      }}
    >
      <span aria-hidden="true" style={{ fontSize: 17, lineHeight: 1 }}>🔎</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <strong style={{ display: 'block', color: '#92400e', fontSize: 12.5 }}>
          Comprador recurrente probable
        </strong>
        <span style={{ display: 'block', marginTop: 2, lineHeight: 1.35 }}>
          {match.pattern}{products ? ` ${products}.` : ''}
        </span>
        <small style={{ display: 'block', marginTop: 4, color: '#925d1b' }}>
          Confianza {match.confidence_pct}% · {match.tickets_count || 0} compras observadas
          {cadence > 0 ? ` · suele volver cada ${cadence} días` : ''}
        </small>
        <small style={{ display: 'block', marginTop: 3, color: '#a16207' }}>
          No identifica a la persona ni muestra documento.
        </small>
      </div>
      {navigate && match.profile_id ? (
        <button
          type="button"
          onClick={() => navigate('customers_repurchase', {
            id: profileTab,
            subId: match.profile_id,
            months: String(months),
            orden: 'prioridad',
            page: '1',
            per_page: '25',
          })}
          style={{
            flex: 'none',
            border: '1px solid #e6a321',
            borderRadius: 8,
            padding: '6px 8px',
            background: '#fff7dc',
            color: '#92400e',
            fontSize: 11,
            fontWeight: 800,
            cursor: 'pointer',
          }}
        >Ver perfil</button>
      ) : null}
    </div>
  );
}

export default AnonymousBuyerAlert;
