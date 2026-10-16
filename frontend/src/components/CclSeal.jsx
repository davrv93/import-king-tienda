import React from 'react';

/**
 * Sello "Empresa Asociada · Cámara de Comercio de Lima" (CCL).
 * Recreación según el manual de marca (colores oficiales #2d4b71 / #0074c5 /
 * #ffc325). Para máxima fidelidad, reemplazar el <svg> por el PNG/SVG oficial
 * del kit de marca: basta cambiar el contenido de este componente.
 *
 * Uso: <CclSeal height={44} />  — se muestra dentro de un badge blanco para
 * cumplir el área de protección y ser legible sobre cualquier fondo.
 * Exclusivo para socios ACTIVOS de la CCL.
 */
export function CclSeal({ height = 44, title = 'Empresa Asociada · Cámara de Comercio de Lima' }) {
  const w = height * (320 / 132);
  return (
    <span
      title={title}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        background: '#ffffff', borderRadius: Math.round(height * 0.28),
        padding: `${Math.round(height * 0.22)}px ${Math.round(height * 0.34)}px`,
        boxShadow: '0 1px 4px rgba(20,40,60,.14)', lineHeight: 0,
      }}
    >
      <svg width={w} height={height} viewBox="0 0 320 132" role="img" aria-label={title}>
        {/* CCL — amarillo, al fondo */}
        <text x="150" y="92" fontFamily="Georgia, 'Times New Roman', serif" fontWeight="700"
              fontSize="104" fill="#ffc325" letterSpacing="-4">CCL</text>
        {/* Empresa / Asociada — azules, encima */}
        <text x="8" y="52" fontFamily="'Poppins','Segoe UI',system-ui,sans-serif" fontWeight="600"
              fontSize="24" fill="#2d4b71">Empresa</text>
        <text x="8" y="86" fontFamily="'Poppins','Segoe UI',system-ui,sans-serif" fontWeight="700"
              fontSize="38" fill="#0074c5">Asociada</text>
        {/* Línea inferior */}
        <text x="150" y="118" fontFamily="Georgia, 'Times New Roman', serif" fontWeight="600"
              fontSize="16.5" fill="#2d4b71" letterSpacing="1.5">CÁMARA DE COMERCIO LIMA</text>
      </svg>
    </span>
  );
}

export default CclSeal;
