import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTable, MockBadge, MockKpi,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de Clientes: directorio, ficha y línea de crédito.
export function ManualClientes({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Clientes es el directorio de tu tienda: registra datos, historial de compras y la línea de
        crédito. El POS usa estos datos para ventas al crédito y fidelidad.
      </Callout>

      <Paso n={1} titulo="El directorio">
        <Maqueta caption="Contadores y tabla de clientes.">
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
            <MockKpi label="Total clientes" value="482" />
            <MockKpi label="Activos" value="461" tone="ok" />
            <MockKpi label="Con documento" value="410" />
            <MockKpi label="Nuevos este mes" value="18" />
          </div>
          <MockTable
            columns={['Tipo doc', 'N° Documento', 'Nombre completo', 'Celular', 'Compras', 'Total gastado', 'Estado', 'Acciones']}
            rows={[
              ['DNI', '44556677', 'TORRES QUISPE, MARÍA', '987654321', '23', 'S/ 620.00', <MockBadge tone="ok">Activo</MockBadge>, <MockButton demo={demo} small>Editar</MockButton>],
              ['RUC', '20512345678', 'COMERCIAL SAN JOSÉ EIRL', '01-4567890', '5', 'S/ 1,240.00', <MockBadge tone="ok">Activo</MockBadge>, <MockButton demo={demo} small>Editar</MockButton>],
            ]}
          />
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="La ficha del cliente">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Con <strong>+ Nuevo cliente</strong> (o Editar) abres la ficha. La <strong>Línea de crédito</strong>
          es el límite de crédito que el cliente puede tener en ventas al crédito.
        </p>
        <Maqueta caption="Formulario de cliente.">
          <MockForm cols={2}>
            <MockField label="Nombres *" value="María" demo={demo} />
            <MockField label="Apellidos *" value="Torres Quispe" demo={demo} />
            <MockField label="Tipo documento" type="select" value="DNI" demo={demo} />
            <MockField label="N° Documento *" value="44556677" demo={demo} />
            <MockField label="Celular" value="987654321" demo={demo} />
            <MockField label="Fecha de nacimiento" type="select" value="14/03/1990" demo={demo} />
            <MockField label="Línea de crédito (S/)" value="150.00" demo={demo} hint="Límite para ventas al crédito" />
            <MockField label="Estado" type="select" value="Activo" demo={demo} />
          </MockForm>
          <div style={{ marginTop: 10 }}><MockButton demo={demo} variant="primary" small>Guardar</MockButton></div>
        </Maqueta>
      </Paso>

      <Callout tone="tip">Marca a tus clientes frecuentes para que los descuentos "solo frecuentes" se activen solos en el POS.</Callout>
    </div>
  );
}
