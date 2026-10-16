import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockTabs,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de Configuración: pestañas y formularios calcados.
export function ManualConfiguracion({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Configuración reúne los ajustes de tu botica: datos de la empresa, módulos visibles, impresora,
        apariencia y el modo offline. Se organiza en pestañas.
      </Callout>

      <Paso n={1} titulo="Las pestañas de Configuración">
        <Maqueta caption="Fila de pestañas superior (varía según tu rol).">
          <MockTabs tabs={['🏢 Mi empresa', '📦 Productos y almacén', '🧩 Módulos', '🖨 Ticketera', '🎭 Mascotas', '🎨 Temas', '⌨ Atajos']} active={0} demo={demo} />
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="Mi empresa (datos para SUNAT)">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Son los datos que salen en tus comprobantes. Complétalos con cuidado: el RUC y la razón social
          deben coincidir con SUNAT.
        </p>
        <Maqueta caption="Formulario de datos de la empresa.">
          <MockForm cols={2}>
            <MockField label="Razón social (SUNAT) *" value="FARMACIA EJEMPLO E.I.R.L." demo={demo} />
            <MockField label="Nombre comercial" value="BOTICA CENTRAL" demo={demo} />
            <MockField label="RUC (11 dígitos) *" value="20123456789" demo={demo} />
            <MockField label="Tipo de contribuyente" type="select" value="Persona jurídica (RUC 20…)" demo={demo} />
            <MockField label="Dirección *" value="Av. Tacna 1234" demo={demo} />
            <MockField label="Distrito" value="Lima" demo={demo} />
          </MockForm>
        </Maqueta>
      </Paso>

      <Paso n={3} titulo="Módulos (lo más útil del día a día)">
        <Lista items={[
          { t: 'Visibilidad de módulos', d: 'oculta del menú lo que tu botica no usa (no borra nada).' },
          { t: 'POS offline (PWA)', d: 'activa o desactiva el modo sin internet en este equipo.' },
          { t: 'Instalar como aplicación', d: 'instala el POS como app con ícono propio.' },
        ]} />
        <Maqueta caption="Interruptor del POS offline y botón de instalar.">
          <div style={{ display: 'grid', gap: 10, maxWidth: 420 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 11px', border: '1.5px solid var(--line)', borderRadius: 10 }}>
              <input type="checkbox" checked readOnly onClick={demo} />
              <span style={{ fontSize: 16 }}>📴</span>
              <span style={{ flex: 1 }}><strong style={{ fontSize: 12.5 }}>Modo offline en esta caja</strong><div className="muted" style={{ fontSize: 11 }}>Activo: la app carga sin internet y encola las ventas.</div></span>
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--primary)' }}>Habilitado</span>
            </label>
            <MockButton demo={demo} variant="primary">📲 Instalar en este equipo</MockButton>
          </div>
        </Maqueta>
        <Callout tone="tip">El manual completo del modo offline está en el acceso <strong>Punto de venta</strong> de estos manuales.</Callout>
      </Paso>

      <Paso n={4} titulo="Ticketera, Temas y Atajos">
        <Lista items={[
          { t: 'Ticketera', d: 'conecta la impresora por USB/serial o usa impresión por navegador.' },
          { t: 'Temas', d: 'cambia la apariencia del sistema.' },
          { t: 'Atajos', d: 'consulta los atajos de teclado (Ctrl+K abre el buscador de acciones).' },
        ]} />
      </Paso>
    </div>
  );
}
