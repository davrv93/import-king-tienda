import React from 'react';
import { InteligenciaPrecios } from './GeoMarketGoogleView.jsx';

// ══════════════════════════════════════════════════════════════════════════
// Preview PÚBLICO de la Inteligencia de Precios.
//
// Monta el COMPONENTE REAL (InteligenciaPrecios) con DATOS EN VIVO de staging,
// sin pedir login. No es una copia: es la misma sección que ve el boticario
// dentro de GeoMarket, apuntando a endpoints de solo-lectura.
//
// El flag global lo activa App.jsx antes de montar; el servicio lo lee para
// dirigir las llamadas a /preview/precios en vez de la ruta autenticada.
// ══════════════════════════════════════════════════════════════════════════

export function PreciosPreviewView() {
  const toast = () => {};   // en preview no hay toasts que persistan nada

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg, #f6f9f8)' }}>
      <div style={{ maxWidth: 1080, margin: '0 auto', padding: '24px 18px 80px' }}>
        <div style={{
          fontSize: 11, fontWeight: 700, letterSpacing: '.12em', textTransform: 'uppercase',
          color: 'var(--primary, #16695a)', marginBottom: 6,
        }}>
          Vista previa · datos en vivo
        </div>
        <h1 style={{ fontSize: 26, margin: '0 0 4px', fontWeight: 700 }}>Botica Lima — La Molina</h1>
        <p className="muted" style={{ fontSize: 13, margin: '0 0 18px' }}>
          Demostración de la Inteligencia de Precios con datos reales del Observatorio de DIGEMID.
          Es la misma sección que usa el boticario dentro del sistema.
        </p>

        <div style={{
          background: 'var(--panel, #fff)', border: '1px solid var(--line, #dce5e2)',
          borderRadius: 16, padding: 18,
        }}>
          <InteligenciaPrecios toast={toast} />
        </div>

        <p className="muted" style={{ fontSize: 11, marginTop: 18, textAlign: 'center' }}>
          Vista de solo lectura · las marcas de competencia no se guardan en este preview.
        </p>
      </div>
    </div>
  );
}

export default PreciosPreviewView;
