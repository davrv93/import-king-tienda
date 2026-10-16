import * as Shared from '../../core/shared.jsx';
import { useManualDemo, Maqueta, Paso, Lista, Callout, MockKpi, MockTable, MockBadge } from '../manualKit.jsx';

const { React } = Shared;

// Manual del Dashboard: la pantalla de inicio con el pulso del día.
export function ManualDashboard({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        El Dashboard es tu pantalla de inicio: muestra cómo va la botica hoy en un vistazo, con accesos
        rápidos a lo más usado.
      </Callout>

      <Paso n={1} titulo="Los indicadores del periodo">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Las tarjetas de arriba resumen la salud financiera del negocio. El color de la barra izquierda
          avisa cuando algo requiere atención.
        </p>
        <Maqueta caption="Tarjetas KPI del Dashboard (Resumen visual del negocio).">
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
            <MockKpi label="Ventas" value="S/ 18,420" tone="ok" />
            <MockKpi label="Costo de ventas" value="S/ 11,050" />
            <MockKpi label="Utilidad bruta" value="S/ 7,370" tone="ok" />
            <MockKpi label="Margen bruto" value="40.0%" />
            <MockKpi label="Ticket promedio" value="S/ 24.80" />
            <MockKpi label="Riesgo stock" value="12" tone="warning" />
          </div>
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="Las secciones del tablero">
        <Lista items={[
          { t: '📊 Ventas por mes y Tendencia', d: 'cómo evoluciona la venta en el tiempo.' },
          { t: 'Top 5 productos', d: 'lo que más se vende del periodo.' },
          { t: 'Riesgo de inventario y Próximos vencimientos', d: 'stock crítico y lotes por caducar.' },
          { t: '📑 Documentos por enviar a SUNAT', d: 'comprobantes pendientes de envío.' },
          { t: '🎂 Próximos cumpleaños (30 días)', d: 'clientes para saludar o fidelizar.' },
        ]} />
        <Maqueta caption="Tabla de riesgo de inventario / próximos vencimientos.">
          <MockTable
            columns={['Semáforo', 'Medicamento', 'Lote', 'Vence', 'Stock', 'Precio']}
            rows={[
              [<MockBadge tone="danger">●</MockBadge>, 'Amoxicilina 500mg', 'A-118', '09/2026', '4', 'S/ 4.20'],
              [<MockBadge tone="warning">●</MockBadge>, 'Ibuprofeno 400mg', 'IB-77', '11/2026', '9', 'S/ 2.10'],
            ]}
          />
        </Maqueta>
      </Paso>

      <Callout tone="tip">Revisa el Dashboard al abrir tu turno: en segundos sabes qué necesita atención.</Callout>
    </div>
  );
}
