// ══════════════════════════════════════════════════════════════════════════
// Pantallas de excepción del armazón: sesión caducada, sin empresa, avisos de
// suplantación / vista previa de rol y cierre de la sesión de soporte.
//
// Salieron de App.jsx (plan de rendimiento, entrada JS): casi nunca se pintan
// y pesaban en cada arranque. App las monta con `lazyOverlay` solo cuando
// hacen falta; el chunk entra en el núcleo perezoso de `pjg-assets.json`
// (precache del service worker) y se precalienta tras la vista de aterrizaje,
// así que también abren sin red.
// ══════════════════════════════════════════════════════════════════════════
import React from 'react';
import { apiFetch, getImpersonation, endImpersonation, clearPreviewRole } from '../core/shared.jsx';
import { writeRouteString } from '../core/router.js';

function SessionExpiredScreen({ onRelogin }) {
  return (
    <div style={{
      minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24,
      background: 'radial-gradient(circle at top, #f3f7ff 0%, #e5eefc 42%, #dbeafe 100%)',
    }}>
      <div style={{
        width: 'min(420px, 100%)', background: '#fff', borderRadius: 20,
        border: '1px solid rgba(15,45,85,.1)', boxShadow: '0 30px 80px rgba(15,45,85,.16)',
        padding: 30, textAlign: 'center',
      }}>
        <div style={{ fontSize: 40, marginBottom: 10 }}>🔒</div>
        <h2 style={{ margin: '0 0 8px', color: '#0f2d55' }}>Tu sesión ha caducado</h2>
        <p style={{ margin: '0 0 22px', color: '#475569', fontSize: 14, lineHeight: 1.6 }}>
          Por seguridad tu sesión expiró. Inicia sesión de nuevo para continuar.
        </p>
        <button
          onClick={onRelogin}
          style={{
            width: '100%', padding: '12px 16px', borderRadius: 12, border: 'none',
            background: 'linear-gradient(135deg, #0f2d55, #185fa5)', color: '#fff',
            fontWeight: 700, fontSize: 15, cursor: 'pointer',
          }}
        >
          Ir a iniciar sesión
        </button>
      </div>
    </div>
  );
}

function NoCompanyLanding({ onCreateCompany, onOpenAdmin }) {
  return (
    <div style={{
      minHeight: '100vh',
      display: 'grid',
      placeItems: 'center',
      background: 'radial-gradient(circle at top, #f3f7ff 0%, #e5eefc 42%, #dbeafe 100%)',
      padding: 24,
    }}>
      <div style={{
        width: 'min(640px, 100%)',
        background: 'rgba(255,255,255,.92)',
        border: '1px solid rgba(15, 45, 85, .08)',
        borderRadius: 24,
        boxShadow: '0 30px 80px rgba(15, 45, 85, .14)',
        padding: 32,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 18 }}>
          <div style={{
            width: 64,
            height: 64,
            borderRadius: 18,
            background: 'linear-gradient(135deg, #0f2d55, #185fa5)',
            color: '#fff',
            display: 'grid',
            placeItems: 'center',
            fontSize: 28,
            flex: '0 0 auto',
          }}>🏥</div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '.08em', textTransform: 'uppercase', color: '#185fa5' }}>
              Sin empresa vinculada
            </div>
            <h1 style={{ margin: '4px 0 0', fontSize: 30, lineHeight: 1.1, color: '#0f2d55' }}>
              Crea la empresa desde SuperAdmin
            </h1>
          </div>
        </div>

        <p style={{ margin: '0 0 20px', fontSize: 15, lineHeight: 1.65, color: '#475569' }}>
          Este dominio todavía no tiene una empresa asociada. Primero crea la empresa en SuperAdmin, amárrala al subdominio o dominio alias y después podrás entrar al login normal.
        </p>

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button
            onClick={onCreateCompany}
            style={{
              padding: '13px 18px',
              borderRadius: 12,
              border: 'none',
              background: 'linear-gradient(135deg, #0f2d55, #185fa5)',
              color: '#fff',
              fontWeight: 800,
              cursor: 'pointer',
              boxShadow: '0 12px 24px rgba(15, 45, 85, .18)',
            }}
          >
            Crear empresa en SuperAdmin
          </button>
          <button
            onClick={onOpenAdmin}
            style={{
              padding: '13px 18px',
              borderRadius: 12,
              border: '1.5px solid #cbd5e1',
              background: '#fff',
              color: '#0f2d55',
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            Abrir panel SuperAdmin
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Aviso permanente mientras se está viendo el sistema con la sesión de otro.
 * Va fijo arriba y no se puede cerrar a propósito: olvidarse de que estás
 * dentro de la cuenta de otra persona es justo lo que no debe pasar.
 */
function ImpersonationBanner({ toast }) {
  const imp = getImpersonation();
  const [saliendo, setSaliendo] = React.useState(false);
  if (!imp) return null;

  const volver = async () => {
    setSaliendo(true);
    // Cerrar en el servidor revoca el token prestado; si falla (se cayó la red
    // o ya expiró) igual se restaura la sesión propia: el token del admin
    // nunca se tocó y el prestado muere solo a los 30 minutos.
    try { await apiFetch('/apphub/apps/role-simulator/impersonate/stop', { method: 'POST' }); }
    catch { /* el token caduca por su cuenta */ }
    endImpersonation();
    writeRouteString('users_roles/simulador', { replace: true });
    window.location.reload();
  };

  return (
    <div
      role="status"
      style={{
        position: 'sticky', top: 0, zIndex: 60,
        display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
        padding: '8px 16px', background: '#7c2d12', color: '#fff',
        borderBottom: '2px solid #9a3412', fontSize: 13,
      }}
    >
      <span style={{ fontSize: 15 }}>👁</span>
      <span>
        Estás viendo el sistema como <strong>{imp.usuario?.name}</strong>
        {imp.usuario?.role ? <> · <strong>{imp.usuario.role}</strong></> : null}
        <span style={{ opacity: .8 }}> — solo lectura</span>
      </span>
      <span style={{ flexGrow: 1 }} />
      <button
        onClick={volver}
        disabled={saliendo}
        style={{
          padding: '5px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
          color: '#7c2d12', background: '#fff', border: '1.5px solid #fff', borderRadius: 9,
        }}
      >{saliendo ? 'Volviendo…' : 'Volver a mi sesión'}</button>
    </div>
  );
}

// Vista previa de ROL: pinta el sistema como lo ve un rol (sidebar, dashboards,
// costos/botones ocultos) sin cambiar tu sesión. Tu token sigue siendo el tuyo;
// esto solo cambia lo que se DIBUJA. Sales con un clic.
function PreviewRoleBanner({ previewRole }) {
  if (!previewRole) return null;
  const salir = () => {
    clearPreviewRole();
    writeRouteString('users_roles/simulador', { replace: true });
    window.location.reload();
  };
  return (
    <div
      role="status"
      style={{
        position: 'sticky', top: 0, zIndex: 60,
        display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
        padding: '8px 16px', background: '#3730a3', color: '#fff',
        borderBottom: '2px solid #4338ca', fontSize: 13,
      }}
    >
      <span style={{ fontSize: 15 }}>🎭</span>
      <span>
        Vista previa — estás viendo el sistema como lo ve el rol <strong style={{ textTransform: 'capitalize' }}>{previewRole}</strong>
        <span style={{ opacity: .8 }}> · solo el aspecto (tu sesión sigue siendo la tuya)</span>
      </span>
      <span style={{ flexGrow: 1 }} />
      <button
        onClick={salir}
        style={{
          padding: '5px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
          color: '#3730a3', background: '#fff', border: '1.5px solid #fff', borderRadius: 9,
        }}
      >Salir de la vista previa</button>
    </div>
  );
}

// La sesión de SOPORTE fue cerrada por el titular (desde el link del WhatsApp de
// aviso). Modal a pantalla completa con cuenta regresiva; al llegar a 0 cierra
// la sesión y lleva al login. No se puede cerrar a mano: soporte ya no manda.
function SoporteCerradoModal({ onDone }) {
  const [seg, setSeg] = React.useState(5);
  React.useEffect(() => {
    if (seg <= 0) { onDone(); return; }
    const t = setTimeout(() => setSeg((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [seg]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div role="alertdialog" aria-modal="true" style={{
      position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(8,13,20,.72)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
      backdropFilter: 'blur(3px)',
    }}>
      <div style={{
        background: '#fff', color: '#0f1b2a', borderRadius: 16, maxWidth: 400, width: '100%',
        padding: '30px 26px', textAlign: 'center', boxShadow: '0 20px 60px rgba(0,0,0,.35)',
      }}>
        <div style={{ fontSize: 46 }}>🔒</div>
        <h2 style={{ margin: '10px 0 6px', fontSize: 20 }}>Sesión de soporte cerrada</h2>
        <p style={{ margin: 0, color: '#64748b', fontSize: 14.5, lineHeight: 1.5 }}>
          El titular cerró este acceso de soporte. Por seguridad, la sesión terminará ahora.
        </p>
        <div style={{
          margin: '18px auto 4px', width: 64, height: 64, borderRadius: '50%',
          border: '3px solid #e2e8f0', borderTopColor: '#3730a3',
          display: 'grid', placeItems: 'center', fontSize: 24, fontWeight: 800, color: '#3730a3',
          fontVariantNumeric: 'tabular-nums',
        }}>{seg}</div>
        <p style={{ margin: '10px 0 0', fontSize: 12.5, color: '#94a3b8' }}>
          Volviendo al inicio de sesión…
        </p>
      </div>
    </div>
  );
}

export { SessionExpiredScreen, NoCompanyLanding, ImpersonationBanner, PreviewRoleBanner, SoporteCerradoModal };
