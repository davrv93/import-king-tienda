import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout, MockButton, MockBadge, MockTabs,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de Aplicaciones (MicroHub): catálogo de apps instalables.
export function ManualAplicaciones({ toast }) {
  const demo = useManualDemo(toast);
  const AppCard = ({ icon, name, desc, state }) => (
    <div style={{ border: '1.5px solid var(--line)', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 190 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 22 }}>{icon}</span>
        <strong style={{ fontSize: 13 }}>{name}</strong>
      </div>
      <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.4, flex: 1 }}>{desc}</div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        {state === 'active' ? <MockBadge tone="ok">Activa</MockBadge> : state === 'installed' ? <MockBadge tone="info">Instalada</MockBadge> : <MockBadge>Disponible</MockBadge>}
        {state === 'active' ? <MockButton demo={demo} small variant="ghost">Abrir</MockButton>
          : state === 'installed' ? <MockButton demo={demo} small variant="primary">Activar</MockButton>
          : <MockButton demo={demo} small variant="primary">Instalar</MockButton>}
      </div>
    </div>
  );

  return (
    <div>
      <Callout tone="info" title="En una frase">
        Aplicaciones es la tienda de módulos (microapps) que puedes instalar en tu negocio. Cada app
        instalada aparece como un acceso nuevo en el menú y tiene su propio manual aquí.
      </Callout>

      <Paso n={1} titulo="Explorar el catálogo">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Cada tarjeta es una app con su ícono, nombre, descripción y estado. Filtra por categoría con
          las pestañas de arriba.
        </p>
        <Maqueta caption="Tarjetas del catálogo de aplicaciones.">
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
            <AppCard icon="📊" name="Analítica 360" desc="Tablero integral del negocio." state="active" />
            <AppCard icon="💹" name="Rentabilidad" desc="Utilidad y margen por producto." state="installed" />
            <AppCard icon="🔮" name="Pronóstico de Demanda" desc="Estima la venta futura." state="available" />
          </div>
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="Instalar, activar y pausar">
        <Lista items={[
          { t: 'Instalar', d: 'agrega la app a tu negocio.' },
          { t: 'Activar', d: 'la enciende; su acceso aparece en el menú al instante.' },
          { t: 'Pausar', d: 'la apaga temporalmente sin desinstalarla.' },
          { t: 'Desinstalar', d: 'la retira por completo.' },
        ]} />
      </Paso>

      <Paso n={3} titulo="Dónde está su manual">
        <Callout tone="ok">
          Cuando instalas y activas una app, su manual aparece automáticamente en la sección
          <strong> 🧩 Aplicaciones instaladas</strong> del índice de estos manuales.
        </Callout>
      </Paso>
    </div>
  );
}
