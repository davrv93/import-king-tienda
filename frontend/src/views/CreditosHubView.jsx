// Créditos y cobranzas — ACCESO ÚNICO.
//
// Antes esto vivía en dos entradas de menú distintas que el dueño tenía que
// cruzar mentalmente:
//   · "Líneas de crédito"  → quién puede fiar y cuánto le queda (por CLIENTE)
//   · "Ventas al crédito"  → cada venta fiada suelta (por DOCUMENTO)
//
// Son dos lecturas de la MISMA plata. Acá van como pestañas de un solo acceso.
//
// No se reescribió ninguna de las dos: se reutilizan tal cual. Este contenedor
// aporta SOLO el título y las pestañas — sus cifras las sigue mostrando cada
// vista, para no repetir el mismo dato dos veces en pantalla.

import React, { lazy, Suspense, useState } from 'react';
import { useRouteTab } from '../core/routeState.js';

const MarketCreditView = lazy(() => import('./MarketCreditView.jsx').then(m => ({ default: m.MarketCreditView })));
const FrigoCreditosView = lazy(() => import('./FrigoCreditosView.jsx').then(m => ({ default: m.FrigoCreditosView })));
const CreditoTendenciaView = lazy(() => import('./CreditoTendenciaView.jsx').then(m => ({ default: m.CreditoTendenciaView })));

export function CreditosHubView({ toast, navigate, initialTab = 'clientes', routeParams }) {
  // 'creditos_hub' | 'creditos_hub/documentos' | 'creditos_hub/tendencia'
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'creditos_hub', tabs: ['clientes', 'documentos', 'tendencia'], defaultTab: initialTab });

  return (
    <>
      <section className="panel span-12" style={{ paddingTop: 10, paddingBottom: 10 }}>
        {/* Tres lecturas de la misma plata, como pestañas simples. */}
        <div style={{ display: 'flex', gap: 6 }}>
          {[['clientes', '👥 Por cliente'], ['documentos', '📒 Por documento'], ['tendencia', '📈 Tendencia']].map(([k, label]) => (
            <button key={k} type="button" className={`pos-sale-chip ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>
      </section>

      <Suspense fallback={<section className="panel span-12"><p className="muted">Cargando…</p></section>}>
        {tab === 'clientes'
          ? <MarketCreditView toast={toast} navigate={navigate} />
          : tab === 'tendencia'
            ? <CreditoTendenciaView toast={toast} />
            : <FrigoCreditosView toast={toast} navigate={navigate} />}
      </Suspense>
    </>
  );
}

export default CreditosHubView;
