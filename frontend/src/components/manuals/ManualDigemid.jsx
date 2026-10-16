import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTabs, MockTable, MockBadge,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de Alertas DIGEMID: alertas sanitarias con bloqueo automático.
export function ManualDigemid({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="danger" title="Para qué sirve">
        Las Alertas DIGEMID son avisos sanitarios oficiales. Un producto o lote con alerta activa
        <strong> se bloquea automáticamente</strong> y no se puede vender en el POS.
      </Callout>

      <Paso n={1} titulo="Alertas y sincronizaciones">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          La pestaña <strong>Alertas</strong> lista los avisos; <strong>Sincronizaciones</strong> muestra
          cada actualización desde la fuente oficial. Arriba: refrescar, sincronizar ahora, registrar
          alerta manual.
        </p>
        <Maqueta caption="Pestañas y acciones.">
          <MockTabs tabs={['Alertas (24)', 'Sincronizaciones (8)']} active={0} demo={demo} />
          <MockToolbar>
            <MockButton demo={demo} variant="ghost" small>⟳ Sincronizar ahora</MockButton>
            <MockButton demo={demo} variant="ghost" small>➕ Registrar alerta manual</MockButton>
          </MockToolbar>
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="Leer la tabla de alertas">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          La columna <strong>Inventario</strong> te dice si tienes ese producto en stock (lo más urgente).
          La severidad y el estado ayudan a priorizar.
        </p>
        <Maqueta caption="Columnas y chips de la tabla de alertas.">
          <MockTable
            columns={['Código', 'Descripción', 'Lote', 'Inventario', 'Sev.', 'Estado']}
            rows={[
              ['AL-091', 'Producto falsificado', 'F-2201', <MockBadge tone="danger">2 prod.</MockBadge>, <MockBadge tone="danger">alta</MockBadge>, <MockBadge tone="danger">activa</MockBadge>],
              ['AL-088', 'Nota de seguridad', '—', <span className="muted">ninguno</span>, <MockBadge tone="warning">media</MockBadge>, <MockBadge tone="warning">revisar</MockBadge>],
            ]}
          />
        </Maqueta>
        <Lista items={[
          { t: 'Ver PDF / portal', d: 'abre el documento oficial de la alerta.' },
          { t: 'Suspender / habilitar', d: 'bloquea o libera la venta del producto afectado.' },
        ]} />
      </Paso>

      <Paso n={3} titulo="Registrar una alerta manual">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Si necesitas inmovilizar un producto por tu cuenta, usa el modal "Nueva alerta / inmovilización".
          El toggle suspende y deshabilita el producto del punto de venta.
        </p>
        <Maqueta caption="Formulario de nueva alerta.">
          <MockForm cols={2}>
            <MockField label="Lote afectado" value="F-2201" demo={demo} />
            <MockField label="Fecha de publicación" type="select" value="21/07/2026" demo={demo} />
            <MockField label="Código alerta" value="AL-092" demo={demo} />
            <MockField label="Producto" value="Amoxicilina 500mg" demo={demo} />
            <MockField label="Tipo" type="select" value="Producto falsificado" demo={demo} hint="Falsificado · Vencido · Retiro del mercado · Nota de seguridad · Interna" />
            <MockField label="Severidad" type="select" value="Alta" demo={demo} />
          </MockForm>
          <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
            <input type="checkbox" checked readOnly onClick={demo} /> ⛔ Suspender y deshabilitar del punto de venta
          </div>
          <div style={{ marginTop: 10 }}><MockButton demo={demo} variant="danger" small>Registrar alerta</MockButton></div>
        </Maqueta>
      </Paso>
    </div>
  );
}
