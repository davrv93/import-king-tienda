import * as Shared from '../core/shared.jsx';

const { React, Button } = Shared;

/**
 * Manual de usuario: POS offline (PWA).
 * Vive en Configuración → 📚 Manuales. Las maquetas están "calcadas" de la UI
 * real (mismas clases y estilos que POSView / OfflineStatusChip /
 * OfflinePosPanel) con datos de ejemplo: al hacer clic avisan que son una
 * demostración, no ejecutan nada.
 */

const dot = (color) => ({ width: 8, height: 8, borderRadius: '50%', background: color, display: 'inline-block', flex: 'none' });

function Maqueta({ children, caption }) {
  return (
    <div style={{ margin: '10px 0 4px' }}>
      <div style={{
        display: 'inline-block', maxWidth: '100%', padding: 14, borderRadius: 12,
        border: '1.5px dashed var(--line)', background: 'var(--panel-2, rgba(120,130,150,.06))',
      }}>
        {children}
      </div>
      {caption && <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>▲ {caption}</div>}
    </div>
  );
}

function ChipDemo({ color, label, error, onClick }) {
  return (
    <button type="button" className="pos-sale-chip" onClick={onClick}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
      <span style={dot(color)} />
      {label && <span>{label}</span>}
      {error && <span style={{ color: '#e5484d', fontWeight: 700 }}>⚠{error}</span>}
    </button>
  );
}

export function ManualOfflinePos({ toast }) {
  const demo = () => toast?.('Esto es una maqueta del manual — en la pantalla real sí funciona.', 'info');

  const fmtRow = (name, total, time, status, errorMsg) => (
    <div style={{ borderTop: '1px solid rgba(120,130,150,.18)', padding: '8px 0', display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontWeight: 600 }}>{name}</span>
        <span style={{ fontWeight: 700, flex: 'none' }}>{total}</span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, opacity: .75 }}>
        <span>{time}</span>
        <span style={{ color: status === 'Rechazada' ? '#e5484d' : '#f5a524', fontWeight: 600 }}>{status}</span>
      </div>
      {errorMsg && <div style={{ color: '#e5484d', fontSize: 12 }}>{errorMsg}</div>}
      <div style={{ display: 'flex', gap: 6 }}>
        {status === 'Rechazada' && <button type="button" className="pos-sale-chip" onClick={demo}>Reintentar</button>}
        <button type="button" className="pos-sale-chip" onClick={demo}>Descartar</button>
      </div>
    </div>
  );

  return (
    <div>
      <h2>📴 Manual — POS offline (PWA)</h2>
      <p className="muted">
        El POS sigue vendiendo aunque se corte el internet: la app abre desde caché, usa el último
        catálogo conocido y guarda las ventas en una <strong>cola local</strong> que se sincroniza sola
        al volver la conexión. El cajero no hace nada especial: <strong>vende igual que siempre</strong>.
      </p>

      <div className="state-card success" style={{ marginTop: 4 }}>
        <strong>✅ Qué puedes CONSULTAR sin conexión</strong>
        <p>
          Además de vender, sin internet puedes leer los últimos datos sincronizados de:
          <strong> Alertas DIGEMID</strong>, <strong>Retiros del mercado</strong> y los
          <strong> Reportes</strong> (ventas, compras, items POS, productos por caducar y el tablero
          ejecutivo). Verás un aviso "📴 mostrando los últimos datos sincronizados" con su fecha.
        </p>
      </div>

      {/* ── 1. El chip ── */}
      <div className="settings-group">
        <h3>1 · El chip de estado (tu semáforo)</h3>
        <p className="muted" style={{ fontSize: 12 }}>
          Está en la barra superior del Punto de venta, junto al selector de caja. Haz clic en él para
          ver la cola de sincronización.
        </p>
        <Maqueta caption="Los 4 estados del chip, tal como se ven en el POS.">
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <ChipDemo color="#30a46c" onClick={demo} /><small className="muted">Todo bien (solo el punto verde)</small>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <ChipDemo color="#e5484d" label="Sin conexión" onClick={demo} /><small className="muted">Estás offline: se puede vender</small>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <ChipDemo color="#f5a524" label="2 por sincronizar" onClick={demo} /><small className="muted">Volvió internet, enviando ventas</small>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <ChipDemo color="#f5a524" label="1 por sincronizar" error="1" onClick={demo} /><small className="muted">⚠ Hay una venta rechazada: revísala</small>
            </span>
          </div>
        </Maqueta>
      </div>

      {/* ── 2. Vender sin internet ── */}
      <div className="settings-group">
        <h3>2 · Vender sin internet — paso a paso</h3>
        <ol style={{ fontSize: 13, lineHeight: 1.7, paddingLeft: 20, margin: '8px 0' }}>
          <li>Busca el producto y agrégalo al carrito <strong>igual que siempre</strong>.</li>
          <li>Elige comprobante (boleta, factura o nota de venta) y pago: <strong>efectivo, Yape, Plin o tarjeta</strong>.</li>
          <li>Pulsa <strong>Cobrar</strong>. Verás este aviso:</li>
        </ol>
        <Maqueta caption="Aviso que confirma que la venta quedó guardada localmente.">
          <div style={{ background: '#1c2536', color: '#fff', padding: '10px 14px', borderRadius: 10, fontSize: 13, display: 'inline-block' }}>
            📴 Sin conexión: venta guardada en la cola local. Se enviará y numerará al volver internet.
          </div>
        </Maqueta>
        <ol start={4} style={{ fontSize: 13, lineHeight: 1.7, paddingLeft: 20, margin: '8px 0' }}>
          <li>El <strong>ticket se imprime normal</strong> (es provisional: el número definitivo de serie lo asigna el sistema al sincronizar).</li>
          <li>En la lista de ventas del día, la venta aparece marcada así hasta que se envía:</li>
        </ol>
        <Maqueta caption="Estado de la venta en la lista mientras espera conexión.">
          <span className="badge warning">pendiente_sync</span>
        </Maqueta>
      </div>

      {/* ── 3. La cola ── */}
      <div className="settings-group">
        <h3>3 · La cola de sincronización</h3>
        <p className="muted" style={{ fontSize: 12 }}>
          Se abre haciendo clic en el chip. La sincronización es <strong>automática</strong> (al volver la
          conexión y cada minuto); el botón "Sincronizar ahora" es solo para no esperar.
        </p>
        <Maqueta caption="Panel de la cola con una venta pendiente y una rechazada.">
          <div style={{
            width: 320, maxWidth: '100%', background: 'var(--panel-bg, #fff)',
            border: '1px solid rgba(120,130,150,.25)', borderRadius: 10,
            boxShadow: '0 12px 32px rgba(0,0,0,.18)', padding: 12, fontSize: 13, textAlign: 'left',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
              <strong>🟢 En línea</strong>
              <button type="button" className="pos-sale-chip" onClick={demo}>Sincronizar ahora</button>
            </div>
            <div style={{ opacity: .8, marginBottom: 8 }}>1 pendiente(s) · 1 con error · 12 sincronizada(s)</div>
            {fmtRow('Cliente varios', 'S/ 24.50', '10:22 21/07', 'Pendiente')}
            {fmtRow('TORRES QUISPE MARIA', 'S/ 128.00', '10:05 21/07', 'Rechazada', 'Stock insuficiente por lotes FEFO: Paracetamol 500mg')}
          </div>
        </Maqueta>
        <ul style={{ fontSize: 13, lineHeight: 1.7, paddingLeft: 20, margin: '8px 0' }}>
          <li><strong style={{ color: '#f5a524' }}>Pendiente</strong>: aún no llega al servidor. No hagas nada, se envía sola.</li>
          <li><strong style={{ color: '#e5484d' }}>Rechazada</strong>: el servidor no la aceptó (lo típico: otra caja vendió el mismo stock). Lee el motivo y decide: <strong>Reintentar</strong> (si ya se corrigió la causa) o <strong>Descartar</strong> (la venta no se registrará — anúlala con el cliente).</li>
        </ul>
      </div>

      {/* ── 4. Lo que NO funciona offline ── */}
      <div className="settings-group">
        <h3>4 · Lo que NO está disponible sin conexión</h3>
        <p className="muted" style={{ fontSize: 12 }}>
          Estas opciones necesitan validar datos en el servidor. Si las tocas estando offline, el POS
          las bloquea con este aviso:
        </p>
        <Maqueta caption="Popup de bloqueo (ejemplo con Crédito).">
          <div style={{ maxWidth: 440, background: 'var(--panel-bg, #fff)', border: '1px solid var(--line)', borderRadius: 12, overflow: 'hidden', boxShadow: '0 12px 32px rgba(0,0,0,.18)', textAlign: 'left' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>📴 No disponible sin conexión</strong>
              <button type="button" onClick={demo} style={{ border: 'none', background: 'none', fontSize: 16, cursor: 'pointer', opacity: .6 }}>×</button>
            </div>
            <div style={{ padding: 16 }}>
              <div className="state-card danger">
                <strong>La venta al crédito necesita conexión con el servidor</strong>
                <p>La venta al crédito verifica en el servidor la línea y la deuda vigente del cliente antes de prestar.</p>
                <p>Mientras tanto puedes seguir vendiendo normal: boleta, factura o nota de venta con efectivo, Yape, Plin o tarjeta.</p>
              </div>
            </div>
            <div style={{ padding: '10px 16px', borderTop: '1px solid var(--line)', textAlign: 'right' }}>
              <Button onClick={demo}>Cerrar</Button>
            </div>
          </div>
        </Maqueta>
        <ul style={{ fontSize: 13, lineHeight: 1.7, paddingLeft: 20, margin: '8px 0' }}>
          <li><strong>Descuentos y promociones</strong> — el descuento exacto se cotiza en el servidor.</li>
          <li><strong>Crédito</strong> — requiere verificar línea de crédito y deuda del cliente.</li>
          <li><strong>Nota de crédito</strong> — se emite y numera en el servidor.</li>
          <li><strong>📷 Venta por foto</strong> — la IA que reconoce productos corre en el servidor.</li>
          <li><strong>📲 Servicios de agente</strong> — recargas, pagos y giros son operaciones en línea.</li>
        </ul>
      </div>

      {/* ── 5. Activar / desactivar ── */}
      <div className="settings-group">
        <h3>5 · Activar o desactivar el modo offline</h3>
        <p className="muted" style={{ fontSize: 12 }}>
          En <strong>Configuración → 🧩 Módulos → POS offline (PWA)</strong>. Es una preferencia de
          <strong> cada equipo</strong> (cada caja decide), no de toda la empresa. Viene activado.
        </p>
        <Maqueta caption="Interruptor tal como aparece en Configuración → Módulos.">
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 11px', border: '1.5px solid var(--line)', borderRadius: 10, cursor: 'pointer', minWidth: 300 }}>
            <input type="checkbox" checked readOnly onClick={demo} />
            <span style={{ fontSize: 16 }}>📴</span>
            <span style={{ flex: 1, textAlign: 'left' }}>
              <strong style={{ fontSize: 13 }}>Modo offline en esta caja</strong>
              <div className="muted" style={{ fontSize: 11 }}>Activo: la app carga sin internet y las ventas offline se encolan con ticket provisional.</div>
            </span>
            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--primary)' }}>Habilitado</span>
          </label>
        </Maqueta>
        <p className="muted" style={{ fontSize: 12 }}>
          Al <strong>desactivarlo</strong> se borran de ese equipo el catálogo local, la caché de la app y la
          copia de sesión — pero las ventas pendientes de la cola <strong>no se pierden</strong>: se siguen
          enviando hasta sincronizarse.
        </p>
      </div>

      {/* ── 6. Instalar como app ── */}
      <div className="settings-group">
        <h3>6 · Instalar el POS como aplicación</h3>
        <p className="muted" style={{ fontSize: 12 }}>
          Instalada, la app tiene ícono propio ("PjgPOS"), abre a pantalla completa sin barra del
          navegador y arranca aunque no haya internet.
        </p>
        <Maqueta caption="Botón de instalación en Configuración → Módulos.">
          <Button variant="primary" onClick={demo}>📲 Instalar en este equipo</Button>
        </Maqueta>
        <ul style={{ fontSize: 13, lineHeight: 1.7, paddingLeft: 20, margin: '8px 0' }}>
          <li><strong>PC (Chrome/Edge):</strong> el botón de arriba, o el ícono de instalar (⊕) al final de la barra de direcciones.</li>
          <li><strong>Android:</strong> Chrome → menú ⋮ → "Instalar aplicación".</li>
          <li><strong>iPhone/iPad:</strong> Safari → Compartir → "Añadir a pantalla de inicio".</li>
        </ul>
      </div>

      {/* ── 7. Reglas de oro ── */}
      <div className="settings-group">
        <h3>7 · Reglas de oro</h3>
        <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
          {[
            ['🌅', 'Empieza el día CON internet', 'El login y la apertura de caja necesitan servidor. Con la caja abierta y el POS cargado, ya puede caerse la red.'],
            ['🚪', 'No cierres sesión sin conexión', 'Sin internet no hay forma de volver a entrar hasta que regrese.'],
            ['🧾', 'El ticket offline es provisional', 'El número definitivo de la serie lo asigna el sistema al sincronizar. La boleta/factura electrónica se envía a SUNAT después, como siempre.'],
            ['⚠️', 'Revisa las rechazadas el mismo día', 'Una venta rechazada no está registrada: reintenta o anúlala con el cliente. El sistema no deja cerrar caja mientras haya ventas sin sincronizar.'],
          ].map(([icon, title, body]) => (
            <div key={title} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '9px 11px', border: '1.5px solid var(--line)', borderRadius: 10 }}>
              <span style={{ fontSize: 16 }}>{icon}</span>
              <span>
                <strong style={{ fontSize: 13 }}>{title}</strong>
                <div className="muted" style={{ fontSize: 12 }}>{body}</div>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
