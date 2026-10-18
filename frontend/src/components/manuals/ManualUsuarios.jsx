import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTabs, MockTable, MockBadge,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de Equipo y accesos: personas, roles y configuración de accesos.
export function ManualUsuarios({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Aquí gestionas quién entra al sistema y qué puede hacer. Cada pestaña tiene una función:
        <strong> Usuarios</strong> (personas), <strong>Accesos y roles</strong> (configuración) y
        <strong> Simulador</strong> (verificación).
      </Callout>

      <Paso n={1} titulo="Usuarios">
        <Maqueta caption="Pestañas y tabla de usuarios.">
          <MockTabs tabs={['Usuarios', 'Roles']} active={0} demo={demo} />
          <MockTable
            columns={['Nombre', 'Email', 'DNI', 'Rol', 'Estado', 'Acciones']}
            rows={[
              ['David Roncal', 'david@mitienda.pe', '44112233', <MockBadge tone="info">Administrador</MockBadge>, <MockBadge tone="ok">Activo</MockBadge>, <MockButton demo={demo} small>Editar</MockButton>],
              ['Ana Vega', 'ana@mitienda.pe', '45998877', <MockBadge>Vendedor</MockBadge>, <MockBadge tone="ok">Activo</MockBadge>, <MockButton demo={demo} small>Editar</MockButton>],
            ]}
          />
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="Crear o editar un usuario">
        <Maqueta caption="Formulario de usuario.">
          <MockForm cols={2}>
            <MockField label="Nombre completo *" value="Ana Vega" demo={demo} />
            <MockField label="Email *" value="ana@mitienda.pe" demo={demo} />
            <MockField label="DNI" value="45998877" demo={demo} />
            <MockField label="Número de teléfono" value="987112233" demo={demo} />
            <MockField label="Contraseña *" type="password" value="••••••••" demo={demo} hint="Al editar: dejar vacío para no cambiarla" />
            <MockField label="Rol" type="select" value="Vendedor" demo={demo} />
          </MockForm>
          <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
            <input type="checkbox" checked readOnly onClick={demo} /> Usuario activo
          </div>
        </Maqueta>
      </Paso>

      <Paso n={3} titulo="Roles y accesos">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          En <strong>Accesos y roles</strong> activas perfiles, creas roles propios desde uno base y
          defines módulos, acciones y alcances para cada uno.
        </p>
        <Lista items={[
          { t: 'Administrador', d: 'acceso total.' },
          { t: 'Encargado', d: 'operación, catálogo, cumplimiento y reportes.' },
          { t: 'Vendedor', d: 'POS, caja, clientes y catálogo.' },
          { t: 'Compras', d: 'abastecimiento, proveedores e inventario.' },
          { t: 'Visualizador', d: 'solo lectura de reportes y analítica.' },
        ]} />
      </Paso>

      <Callout tone="warning">Da a cada persona el rol mínimo que necesita: es la forma más simple de proteger tu información.</Callout>
    </div>
  );
}
