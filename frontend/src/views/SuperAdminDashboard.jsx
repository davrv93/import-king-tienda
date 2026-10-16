import { envVal } from '../core/runtimeEnv.js';
import * as Shared from '../core/shared.jsx';
const {
  React, useState, useEffect, useCallback,
  apiFetch, money, today, Button, Modal, Field, Badge, useToast, ToastContainer,
  saveCompanies, saveActiveCompanyId,
} = Shared;

// ── Definición canónica de planes (debe coincidir con DB) ──────────────────────
const PLANS = [
  {
    id: 'emprendedor',
    name: 'Plan Emprendedor',
    price: 99,
    color: '#0f6e56',
    bg: '#e1f5ee',
    badge: '🌱',
    maxUsers: 3,
    maxInvoicesMonth: 300,
    features: [
      'Hasta 300 boletas/facturas al mes',
      '3 usuarios',
      'Capacitación presencial',
      'Vinculación a SUNAT',
      'Notas de crédito / débito',
      'Cotización',
      'Presentación / unidad caja / blíster',
      'Alertas de caducidad y agotados',
      'Alerta de venta con receta',
      'Reporte de gestión',
      'Fidelización y descuentos',
      'Registro de productos con DIGEMID',
      'Multi-lotes en productos',
      'Asistente de Botica IA',
      'Alertas DIGEMID',
      'Registro de clientes',
    ],
    notIncluded: [
      'Observatorio de precios',
      'Recargas de Yape',
      'Transferencias entre locales',
      'Guía de remisión',
      'Cuentas por pagar (proveedores)',
      'Cuentas por cobrar (proveedores)',
    ],
  },
  {
    id: 'ejecutivo',
    name: 'Plan Ejecutivo',
    price: 149,
    color: '#185fa5',
    bg: '#e6f1fb',
    badge: '⚡',
    maxUsers: 6,
    maxInvoicesMonth: null,
    features: [
      'Boletas / facturas ILIMITADAS',
      '6 usuarios',
      'Capacitación presencial',
      'Vinculación a SUNAT',
      'Notas de crédito / débito',
      'Cotización',
      'Presentación / unidad caja / blíster',
      'Observatorio de precios',
      'Alertas de caducidad y agotados',
      'Alerta de venta con receta',
      'Reporte de gestión',
      'Fidelización y descuentos',
      'Registro de productos con DIGEMID',
      'Multi-lotes en productos',
      'Asistente de Botica IA',
      'Alertas DIGEMID',
      'Registro de clientes',
      'Recargas de Yape',
      'Transferencias entre locales',
      'Guía de remisión',
      'Cuentas por pagar (proveedores)',
    ],
    notIncluded: ['Cuentas por cobrar (proveedores)'],
  },
  {
    id: 'corporativo',
    name: 'Plan Corporativo',
    price: 199,
    color: '#7c3aed',
    bg: '#eeedfe',
    badge: '🏆',
    maxUsers: 12,
    maxInvoicesMonth: null,
    features: [
      'Boletas / facturas ILIMITADAS',
      '12 usuarios',
      'Capacitación presencial',
      'Vinculación a SUNAT',
      'Notas de crédito / débito',
      'Cotización',
      'Presentación / unidad caja / blíster',
      'Observatorio de precios',
      'Alertas de caducidad y agotados',
      'Alerta de venta con receta',
      'Reporte de gestión',
      'Fidelización y descuentos',
      'Registro de productos con DIGEMID',
      'Multi-lotes en productos',
      'Asistente de Botica IA',
      'Alertas DIGEMID',
      'Registro de clientes',
      'Recargas de Yape',
      'Transferencias entre locales',
      'Guía de remisión',
      'Cuentas por pagar (proveedores)',
      'Cuentas por cobrar (proveedores)',
    ],
    notIncluded: [],
  },
];

const SA_KEY  = 'pjg_superadmin_session';
// La clave ya no está en el bundle ni en /env.js: la teclea el operador y solo
// la valida el servidor (auditoría 13-09-2026 · C-01). El formulario de abajo
// no compara nada en el navegador; prueba la clave contra la API y entra solo
// si el servidor la acepta.

// ── Helper: obtener plan por id ────────────────────────────────────────────────
function getPlan(id) { return PLANS.find(p => p.id === id) || PLANS[0]; }

function normalizeLoginHost(company = {}) {
  const raw = String(company.domain_alias || company.domainAlias || '').trim().toLowerCase();
  if (!raw) {
    return company.slug ? `${company.slug}.pjgfactsalud.com.pe` : '';
  }
  if (/^https?:\/\//.test(raw)) {
    try {
      return new URL(raw).host;
    } catch {
      return raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    }
  }
  const host = raw.replace(/\/.*$/, '');
  return host.includes('.') ? host : `${host}.pjgfactsalud.com.pe`;
}

function buildLoginUrl(company = {}) {
  if (typeof window === 'undefined') return '';
  const host = normalizeLoginHost(company);
  return host ? `${window.location.protocol}//${host}` : window.location.origin;
}

// El superadmin puede correr en varios entornos (local, otros hosts de
// prueba) además de producción real. normalizeLoginHost() siempre arma un
// subdominio *.pjgfactsalud.com.pe — correcto quien accede desde ahí mismo,
// pero en cualquier otro host te saca del entorno que estás probando y te
// deja en producción real, con "empresa no encontrada" porque esa empresa
// local no existe ahí. Fuera de pjgfactsalud.com.pe, en vez de saltar de
// dominio, seleccionamos la empresa vía localStorage (mismo mecanismo que
// usa el login normal) y entramos por el mismo origen.
function isProductionHost() {
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname.toLowerCase();
  return h === 'pjgfactsalud.com.pe' || h.endsWith('.pjgfactsalud.com.pe');
}

function enterCompanyLocally(company) {
  saveCompanies([company]);
  saveActiveCompanyId(company.id);
  return window.location.origin + '/login';
}

// ── Componente de tarjeta de plan ──────────────────────────────────────────────
function PlanCard({ plan, selected, onSelect }) {
  return (
    <div
      onClick={() => onSelect(plan.id)}
      style={{
        border: selected ? `2.5px solid ${plan.color}` : '1.5px solid var(--line)',
        background: selected ? plan.bg : 'var(--surface)',
        borderRadius: 14, padding: '18px 20px', cursor: 'pointer',
        transition: 'all .15s', flex: 1, minWidth: 200,
        boxShadow: selected ? `0 4px 16px ${plan.color}22` : 'none',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ fontSize: 22 }}>{plan.badge}</span>
        <strong style={{ fontSize: 15, color: plan.color }}>{plan.name}</strong>
        {selected && <span style={{ marginLeft: 'auto', background: plan.color, color: '#fff', borderRadius: 99, padding: '2px 10px', fontSize: 11, fontWeight: 700 }}>✓ Seleccionado</span>}
      </div>
      <div style={{ fontSize: 22, fontWeight: 900, color: plan.color, marginBottom: 4 }}>
        S/ {plan.price}<span style={{ fontSize: 12, fontWeight: 500, color: 'var(--muted)' }}>/mes</span>
      </div>
      <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 10 }}>
        {plan.maxUsers} usuarios · {plan.maxInvoicesMonth ? `hasta ${plan.maxInvoicesMonth} comprobantes` : 'comprobantes ilimitados'}
      </div>
      <div style={{ fontSize: 11, color: 'var(--muted)' }}>
        {plan.features.slice(0, 5).map(f => (
          <div key={f} style={{ display: 'flex', gap: 4, marginBottom: 2 }}>
            <span style={{ color: plan.color }}>✓</span> {f}
          </div>
        ))}
        {plan.features.length > 5 && <div style={{ color: plan.color, fontWeight: 700 }}>+{plan.features.length - 5} más…</div>}
      </div>
    </div>
  );
}

// ── Modal: crear / editar botica ───────────────────────────────────────────────
function CompanyModal({ open, onClose, onSave, editing }) {
  const [form, setForm] = useState({
    slug: '', nombre_comercial: '', razon_social: '', ruc: '',
    telefono: '', email: '', direccion: '', plan_id: 'emprendedor',
    accent_color: '#1e3a5f', domain_alias: '',
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (editing) setForm({ ...form, ...editing });
    else setForm({ slug:'', nombre_comercial:'', razon_social:'', ruc:'', telefono:'', email:'', direccion:'', plan_id:'emprendedor', accent_color:'#1e3a5f', domain_alias:'' });
  }, [editing, open]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const submit = async () => {
    if (!form.slug || !form.nombre_comercial || !form.ruc) return;
    setSaving(true);
    try { await onSave(form); onClose(); }
    finally { setSaving(false); }
  };

  if (!open) return null;
  const loginHost = normalizeLoginHost(form);
  const loginUrl = buildLoginUrl(form);
  return (
    <Modal open width="xl" title={editing ? `Editar — ${editing.nombre_comercial}` : 'Nueva botica / farmacia'} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" onClick={submit} disabled={saving}>{saving ? 'Guardando…' : editing ? 'Guardar cambios' : 'Crear botica'}</Button></>}>
      <div className="form-grid" style={{ gap: 14 }}>
        <div className="state-card info span-12" style={{ display:'flex', justifyContent:'space-between', gap:16, alignItems:'flex-start', flexWrap:'wrap' }}>
          <div style={{ minWidth: 240, flex: 1 }}>
            <strong>🏥 Datos de la botica</strong>
            <p>Completa los datos básicos y define cómo se abrirá la consola. El slug se usa como subdominio y el dominio de acceso puede ser propio.</p>
          </div>
          <div style={{ minWidth: 260, padding:'12px 14px', borderRadius:14, background:'rgba(15,45,85,.06)', border:'1px solid rgba(15,45,85,.12)' }}>
            <div style={{ fontSize:12, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:6 }}>Login de la consola</div>
            <div style={{ fontWeight:800, color:'var(--text)' }}>{loginHost || 'Define un dominio'}</div>
            <div style={{ fontSize:12, color:'var(--muted)', marginTop:4 }}>{loginUrl}</div>
          </div>
        </div>
        <Field label="Slug (subdominio) *"><input value={form.slug} onChange={e => set('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g,''))} placeholder="ej: capital, botica-norte" disabled={!!editing} /></Field>
        <Field label="Dominio de acceso / login"><input value={form.domain_alias || ''} onChange={e => set('domain_alias', e.target.value.toLowerCase().trim())} placeholder="botica-norte.pjgfactsalud.com.pe" /></Field>
        <Field label="Nombre comercial *"><input value={form.nombre_comercial} onChange={e => set('nombre_comercial', e.target.value)} placeholder="JMD Salud Norte" /></Field>
        <Field label="Razón social"><input value={form.razon_social} onChange={e => set('razon_social', e.target.value)} placeholder="EMPRESA S.A.C." /></Field>
        <Field label="RUC *"><input value={form.ruc} onChange={e => set('ruc', e.target.value)} maxLength={11} placeholder="20XXXXXXXXX" /></Field>
        <Field label="Teléfono"><input value={form.telefono} onChange={e => set('telefono', e.target.value)} /></Field>
        <Field label="Email"><input type="email" value={form.email} onChange={e => set('email', e.target.value)} /></Field>
        <Field label="Dirección"><input value={form.direccion} onChange={e => set('direccion', e.target.value)} /></Field>
        <Field label="Color de marca">
          <div style={{ display:'flex', gap:10, alignItems:'center' }}>
            <input type="color" value={form.accent_color} onChange={e => set('accent_color', e.target.value)} style={{ width:44, height:44, border:'2px solid var(--line)', borderRadius:8, padding:2, cursor:'pointer' }} />
            {['#1e3a5f','#0f6e56','#7c3aed','#b91c1c','#92400e','#0f6e56'].map(c =>
              <button key={c} onClick={() => set('accent_color', c)} style={{ width:26, height:26, borderRadius:'50%', background:c, border: form.accent_color===c ? '3px solid var(--fg)' : '2px solid transparent', cursor:'pointer' }} />
            )}
          </div>
        </Field>
        <div className="span-12">
          <p style={{ fontWeight:700, fontSize:12, color:'var(--muted)', textTransform:'uppercase', letterSpacing:'.05em', marginBottom:8 }}>Plan de servicio</p>
          <div style={{ display:'flex', gap:10, flexWrap:'wrap' }}>
            {PLANS.map(plan => <PlanCard key={plan.id} plan={plan} selected={form.plan_id===plan.id} onSelect={v => set('plan_id', v)} />)}
          </div>
        </div>
        <div className="span-12" style={{ display:'flex', gap:12, alignItems:'center', justifyContent:'space-between', padding:'14px 16px', borderRadius:14, background:'rgba(15,45,85,.04)', border:'1px solid rgba(15,45,85,.08)' }}>
          <div>
            <div style={{ fontSize:12, textTransform:'uppercase', letterSpacing:'.08em', color:'var(--muted)', marginBottom:4 }}>Abrir consola</div>
            <div style={{ fontSize:13, color:'var(--text-2)' }}>El botón <strong>Ingresar</strong> llevará a este dominio de login.</div>
          </div>
          <Button type="button" variant="primary" onClick={() => window.open(loginUrl, '_blank', 'noopener,noreferrer')} disabled={!loginUrl}>
            🔑 Abrir login
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ── Modal: subdominio y credenciales de acceso de una botica ───────────────────
// La contraseña solo se muestra si el backend pudo verificarla (Hash::check)
// contra los patrones conocidos de los seeders; si el usuario la cambió
// manualmente, se marca como "desconocida" en vez de arriesgar un dato falso.
// El modal «Ver accesos» se retiró el 13-09-2026 (auditoría · C-04). Pedía a
// /superadmin/companies/{id}/access-info, que probaba tres contraseñas conocidas
// contra cada usuario y devolvía la que acertaba. Era un oráculo de
// contraseñas: con la clave de superadmin —que hasta ese día era pública— se
// sacaban las credenciales de todos los administradores. Si hace falta ayudar a
// un cliente que no puede entrar, lo correcto es forzarle un cambio de clave,
// no enseñarle la suya a quien pregunte.

// ── Modal: configuración SUNAT completa de una botica ──────────────────────────
// FIX 2026-06-30: el superadmin configura RUC, datos fiscales, usuario/clave
// SOL, modo (beta/producción) y certificado digital de cualquier compañía
// desde un solo lugar, SIN pasar por la "clave maestra SUNAT" que protege
// el flujo normal de Settings dentro de cada botica — el superadmin ya tiene
// su propia capa de autenticación (X-SuperAdmin-Key).
function SunatCompanyModal({ open, onClose, company, toast }) {
  const [form, setForm] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [certFile, setCertFile] = useState(null);
  const [uploadingCert, setUploadingCert] = useState(false);

  const load = useCallback(async () => {
    if (!company?.id) return;
    setLoading(true);
    try {
      const res = await apiFetch(`/superadmin/companies/${company.id}/sunat`);
      setForm({
        mode: res.mode || 'beta',
        send_strategy: res.send_strategy || 'greenter',
        ruc: res.ruc || '',
        razon_social: res.razon_social || '',
        nombre_comercial: res.nombre_comercial || '',
        ubigeo: res.ubigeo || '',
        direccion: res.direccion || '',
        departamento: res.departamento || '',
        provincia: res.provincia || '',
        distrito: res.distrito || '',
        serie_boleta: res.serie_boleta || 'B001',
        serie_factura: res.serie_factura || 'F001',
        sol_user: res.sol_user || '',
        sol_password: '',
        certificate_password: '',
        sol_password_configured: !!res.sol_password_configured,
        certificate_password_configured: !!res.certificate_password_configured,
        certificate_uploaded: !!res.certificate_uploaded,
        certificate_path: res.certificate_path || '',
        preflight: res.preflight || null,
      });
    } catch (e) {
      toast(e?.message || 'No se pudo cargar la configuración SUNAT.', 'warning');
    } finally {
      setLoading(false);
    }
  }, [company?.id, toast]);

  useEffect(() => { if (open) load(); }, [open, load]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      await apiFetch(`/superadmin/companies/${company.id}/sunat`, {
        method: 'PUT',
        body: JSON.stringify(form),
      });
      toast('Configuración SUNAT guardada ✓', 'success');
      await load();
    } catch (e) {
      toast(e?.message || 'No se pudo guardar la configuración SUNAT.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const uploadCert = async (file) => {
    if (!file) return;
    if (!file.name.endsWith('.pfx') && !file.name.endsWith('.p12') && !file.name.endsWith('.pem')) {
      toast('Solo se aceptan archivos .pfx, .p12 o .pem', 'warning');
      return;
    }
    setUploadingCert(true);
    try {
      const fd = new FormData();
      fd.append('certificate', file);
      await apiFetch(`/superadmin/companies/${company.id}/sunat/certificate`, {
        method: 'POST',
        body: fd,
      });
      toast('Certificado subido a MinIO ✓', 'success');
      setCertFile(null);
      await load();
    } catch (e) {
      toast(e?.message || 'No se pudo subir el certificado.', 'warning');
    } finally {
      setUploadingCert(false);
    }
  };

  if (!open || !company) return null;

  return (
    <Modal open width="xl" title={`🔐 SUNAT — ${company.nombre_comercial}`} onClose={onClose}
      footer={<>
        <Button onClick={onClose}>Cerrar</Button>
        <Button variant="primary" onClick={save} disabled={saving || loading || !form}>
          {saving ? 'Guardando…' : 'Guardar configuración'}
        </Button>
      </>}>
      {loading || !form ? (
        <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8' }}>Cargando…</div>
      ) : (
        <div className="form-grid" style={{ gap: 14 }}>
          <div className="state-card info span-12">
            <strong>Sin clave maestra adicional</strong>
            <p>Como superadmin puedes editar y guardar estos datos directamente. Las claves y el certificado se cifran/almacenan de forma segura (claves con AES, certificado en MinIO) y nunca se muestran en texto plano una vez guardados.</p>
          </div>

          {form.preflight && (
            <div className={`state-card span-12 ${form.preflight.ok ? 'success' : 'warning'}`}>
              <strong>{form.preflight.ok ? 'Prevalidación lista para pruebas/envío' : 'Hay validaciones pendientes antes de enviar a SUNAT'}</strong>
              {!!form.preflight.blocking_issues?.length && (
                <div style={{ marginTop: 8 }}>
                  {form.preflight.blocking_issues.map((issue) => (
                    <div key={issue}>• {issue}</div>
                  ))}
                </div>
              )}
              {!!form.preflight.warnings?.length && (
                <div style={{ marginTop: 8, color: '#475569' }}>
                  {form.preflight.warnings.map((issue) => (
                    <div key={issue}>• {issue}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="span-12" style={{ display: 'flex', gap: 8 }}>
            {['beta', 'production'].map(m => (
              <button key={m} onClick={() => set('mode', m)}
                style={{
                  flex: 1, padding: '10px 14px', borderRadius: 10, cursor: 'pointer',
                  border: form.mode === m ? '2px solid #0f2d55' : '1.5px solid #e2e8f0',
                  background: form.mode === m ? '#e6f1fb' : '#fff',
                  fontWeight: 700, color: form.mode === m ? '#0f2d55' : '#64748b',
                }}>
                {m === 'beta' ? '🧪 Beta (pruebas)' : '🚀 Producción'}
              </button>
            ))}
          </div>

          <div className="span-12" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            {[
              { id: 'greenter', title: 'Greenter', desc: 'Greenter genera, firma y envía directamente a SUNAT.' },
              { id: 'php_soap', title: 'PHP SOAP', desc: 'Greenter firma el XML y PHP/cURL lo envía manualmente al endpoint SUNAT.' },
            ].map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => set('send_strategy', option.id)}
                style={{
                  textAlign: 'left',
                  padding: '12px 14px',
                  borderRadius: 10,
                  cursor: 'pointer',
                  border: form.send_strategy === option.id ? '2px solid #0f2d55' : '1.5px solid #e2e8f0',
                  background: form.send_strategy === option.id ? '#eff6ff' : '#fff',
                }}
              >
                <div style={{ fontWeight: 800, color: '#0f2d55', marginBottom: 4 }}>{option.title}</div>
                <div style={{ fontSize: 12, color: '#64748b' }}>{option.desc}</div>
              </button>
            ))}
          </div>

          <Field label="RUC (11 dígitos) *">
            <input value={form.ruc} onChange={e => set('ruc', e.target.value.replace(/\D/g, '').slice(0, 11))} maxLength={11} placeholder="20XXXXXXXXX" />
          </Field>
          <Field label="Razón social *">
            <input value={form.razon_social} onChange={e => set('razon_social', e.target.value)} placeholder="EMPRESA S.A.C." />
          </Field>
          <Field label="Nombre comercial">
            <input value={form.nombre_comercial} onChange={e => set('nombre_comercial', e.target.value)} placeholder="BOTICA CENTRAL" />
          </Field>
          <Field label="Ubigeo (6 dígitos)">
            <input value={form.ubigeo} onChange={e => set('ubigeo', e.target.value.replace(/\D/g, '').slice(0, 6))} maxLength={6} placeholder="150101" />
          </Field>
          <Field label="Dirección"><input value={form.direccion} onChange={e => set('direccion', e.target.value)} /></Field>
          <Field label="Distrito"><input value={form.distrito} onChange={e => set('distrito', e.target.value)} /></Field>
          <Field label="Provincia"><input value={form.provincia} onChange={e => set('provincia', e.target.value)} /></Field>
          <Field label="Departamento"><input value={form.departamento} onChange={e => set('departamento', e.target.value)} /></Field>

          <Field label="Serie boleta"><input value={form.serie_boleta} onChange={e => set('serie_boleta', e.target.value.toUpperCase())} placeholder="B001" /></Field>
          <Field label="Serie factura"><input value={form.serie_factura} onChange={e => set('serie_factura', e.target.value.toUpperCase())} placeholder="F001" /></Field>

          <Field label="Usuario SOL (sin RUC)">
            <input value={form.sol_user} onChange={e => set('sol_user', e.target.value)} placeholder="MIUSUARIO" />
          </Field>
          <Field label={`Clave SOL ${form.sol_password_configured ? '(configurada — dejar vacío para no cambiar)' : ''}`}>
            <input type="password" value={form.sol_password} onChange={e => set('sol_password', e.target.value)} placeholder={form.sol_password_configured ? '••••••••' : 'Clave SOL'} />
          </Field>
          <Field label={`Clave del certificado ${form.certificate_password_configured ? '(configurada — dejar vacío para no cambiar)' : ''}`}>
            <input type="password" value={form.certificate_password} onChange={e => set('certificate_password', e.target.value)} placeholder={form.certificate_password_configured ? '••••••••' : 'Clave del .pfx/.p12 si aplica'} />
          </Field>

          <div className="span-12">
            <p style={{ fontWeight: 700, fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 8 }}>
              Certificado digital (.pfx / .p12 / .pem)
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 10, background: form.certificate_uploaded ? '#f0fdf4' : '#fef2f2', border: `1.5px solid ${form.certificate_uploaded ? '#bbf7d0' : '#fecaca'}` }}>
              <span style={{ fontSize: 20 }}>{form.certificate_uploaded ? '✅' : '⚠️'}</span>
              <div style={{ flex: 1 }}>
                <strong style={{ fontSize: 13, color: form.certificate_uploaded ? '#166534' : '#b91c1c' }}>
                  {form.certificate_uploaded ? 'Certificado cargado en MinIO' : 'Sin certificado cargado'}
                </strong>
                {form.certificate_path && <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{form.certificate_path}</div>}
              </div>
              <label style={{ padding: '8px 16px', borderRadius: 8, background: '#0f2d55', color: '#fff', fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                {uploadingCert ? 'Subiendo…' : '📁 Subir certificado'}
                <input type="file" accept=".pfx,.p12,.pem" style={{ display: 'none' }} disabled={uploadingCert}
                  onChange={e => { const f = e.target.files?.[0]; if (f) uploadCert(f); }} />
              </label>
            </div>
            <small style={{ display: 'block', marginTop: 6, color: 'var(--muted)' }}>
              Se almacena en MinIO bajo una clave exclusiva de esta compañía (sunat-certs/{company.id}/…), nunca en disco local del contenedor. Si subes `.pem`, debe venir combinado con certificado y clave privada.
            </small>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ── Modal: ver detalle de plan ─────────────────────────────────────────────────
// ── Modal: crear / editar usuario ─────────────────────────────────────────────
function UserModal({ open, onClose, onSave, editing, companies }) {
  const [form, setForm] = useState({
    name: '', email: '', password: '', company_id: '', role: 'user', is_active: true
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (editing) setForm({ ...form, ...editing });
    else setForm({ name:'', email:'', password:'', company_id:'', role:'user', is_active:true });
  }, [editing, open]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const submit = async () => {
    if (!form.name || !form.email || !form.company_id) return;
    if (!editing && !form.password) return;
    setSaving(true);
    try { await onSave(form); onClose(); }
    finally { setSaving(false); }
  };

  if (!open) return null;
  return (
    <Modal open title={editing ? `Editar usuario — ${editing.name}` : 'Nuevo usuario'} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" onClick={submit} disabled={saving || !form.name || !form.email || !form.company_id || (!editing && !form.password)}>{saving ? 'Guardando…' : 'Guardar'}</Button></>}>
      <div className="form-grid" style={{ gap: 14 }}>
        <Field label="Nombre completo *"><input value={form.name} onChange={e => set('name', e.target.value)} placeholder="Juan Pérez" /></Field>
        <Field label="Email *"><input type="email" value={form.email} onChange={e => set('email', e.target.value)} placeholder="juan@example.com" /></Field>
        {!editing && <Field label="Contraseña *"><input type="password" value={form.password} onChange={e => set('password', e.target.value)} placeholder="••••••••" /></Field>}
        <Field label="Compañía *"><select value={form.company_id} onChange={e => set('company_id', e.target.value ? parseInt(e.target.value) : '')} style={{ padding:'8px 12px', border:'1.5px solid var(--line)', borderRadius:8, fontSize:13 }}>
          <option value="">— Selecciona una compañía —</option>
          {companies.map(c => <option key={c.id} value={c.id}>{c.nombre_comercial}</option>)}
        </select></Field>
        <Field label="Rol"><select value={form.role} onChange={e => set('role', e.target.value)} style={{ padding:'8px 12px', border:'1.5px solid var(--line)', borderRadius:8, fontSize:13 }}>
          <option value="user">👤 Usuario</option>
          <option value="admin">🔑 Admin</option>
        </select></Field>
        <Field label="Estado"><select value={form.is_active ? '1' : '0'} onChange={e => set('is_active', e.target.value==='1')} style={{ padding:'8px 12px', border:'1.5px solid var(--line)', borderRadius:8, fontSize:13 }}>
          <option value="1">✅ Activo</option>
          <option value="0">⏸️ Inactivo</option>
        </select></Field>
      </div>
    </Modal>
  );
}

function PlanDetailModal({ plan, open, onClose }) {
  if (!open || !plan) return null;
  return (
    <Modal open title={`${plan.badge} ${plan.name} — S/ ${plan.price}/mes`} onClose={onClose}

      footer={<Button variant="primary" onClick={onClose}>Cerrar</Button>}>
      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>
        <div>
          <p style={{ fontWeight:700, fontSize:12, color: plan.color, textTransform:'uppercase', marginBottom:8 }}>✓ Incluido</p>
          {plan.features.map(f => <div key={f} style={{ fontSize:13, marginBottom:5, display:'flex', gap:6 }}><span style={{color:plan.color}}>✓</span>{f}</div>)}
        </div>
        {plan.notIncluded.length > 0 && (
          <div>
            <p style={{ fontWeight:700, fontSize:12, color:'var(--muted)', textTransform:'uppercase', marginBottom:8 }}>✗ No incluido</p>
            {plan.notIncluded.map(f => <div key={f} style={{ fontSize:13, marginBottom:5, color:'var(--muted)', display:'flex', gap:6 }}><span>✗</span>{f}</div>)}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ── Login de superadmin ────────────────────────────────────────────────────────
function SuperAdminLogin({ onLogin }) {
  const [pass, setPass] = useState('');
  const [err, setErr] = useState('');
  const [probando, setProbando] = useState(false);
  // Quien decide es el servidor. Se guarda la clave ANTES de probar porque
  // apiFetch la lee de sessionStorage; si el servidor dice que no, se borra.
  const submit = async (e) => {
    e.preventDefault();
    if (!pass || probando) return;
    setErr(''); setProbando(true);
    try { sessionStorage.setItem('pjg_sa_key', pass); } catch {}
    try {
      await apiFetch('/superadmin/companies');
      onLogin();
    } catch (ex) {
      try { sessionStorage.removeItem('pjg_sa_key'); } catch {}
      setErr(ex?.status === 401 ? 'Contraseña incorrecta.' : (ex?.message || 'No se pudo comprobar la clave.'));
    } finally { setProbando(false); }
  };
  return (
    <div style={{ minHeight:'100vh', display:'flex', alignItems:'center', justifyContent:'center', background:'linear-gradient(145deg,#0f2d55,#1a4a8a)' }}>
      <div style={{ background:'#fff', borderRadius:18, padding:'40px 44px', width:360, boxShadow:'0 24px 64px rgba(0,0,0,.25)' }}>
        <div style={{ textAlign:'center', marginBottom:28 }}>
          <div style={{ fontSize:36, marginBottom:8 }}>🏥</div>
          <h1 style={{ fontSize:22, fontWeight:900, color:'#0f2d55', margin:0 }}>JMD Salud</h1>
          <p style={{ color:'#64748b', fontSize:13, margin:'4px 0 0' }}>Panel de administración</p>
        </div>
        <form onSubmit={submit}>
          <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#475569', textTransform:'uppercase', letterSpacing:'.05em', marginBottom:6 }}>Contraseña de administrador</label>
          <input type="password" value={pass} onChange={e => setPass(e.target.value)} autoFocus
            style={{ width:'100%', padding:'11px 14px', borderRadius:10, border:'1.5px solid #e2e8f0', fontSize:14, outline:'none', boxSizing:'border-box', marginBottom:8 }}
            placeholder="••••••••" />
          {err && <p style={{ color:'#b91c1c', fontSize:12, margin:'0 0 8px' }}>{err}</p>}
          <button type="submit" style={{ width:'100%', padding:13, borderRadius:12, border:'none', background:'linear-gradient(135deg,#0f2d55,#1a4a8a)', color:'#fff', fontWeight:800, fontSize:15, cursor:'pointer', marginTop:4 }}>
            Ingresar al panel
          </button>
        </form>
        <p style={{ textAlign:'center', fontSize:11, color:'#cbd5e1', marginTop:20 }}>¿Es una botica? Accede desde tu subdominio</p>
      </div>
    </div>
  );
}

// ── Dashboard principal ────────────────────────────────────────────────────────
export function SuperAdminDashboard({ onEnterCompany }) {
  const [authed, setAuthed] = useState(() => {
    try { return sessionStorage.getItem(SA_KEY) === '1'; } catch { return false; }
  });
  const [companies, setCompanies] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingCompany, setEditingCompany] = useState(null);
  const [planDetailModal, setPlanDetailModal] = useState(null);
  const [sunatModalCompany, setSunatModalCompany] = useState(null);
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState('boticas'); // 'boticas' | 'planes' | 'usuarios' | 'huerfanas'
  const [orphanSales, setOrphanSales] = useState([]);
  const [orphanTotal, setOrphanTotal] = useState(0);
  const [orphanLoading, setOrphanLoading] = useState(false);
  const [orphanAssign, setOrphanAssign] = useState({});
  const [orphanRepairing, setOrphanRepairing] = useState(false);
  const { toasts, add: toast } = useToast();

  // `pjg_sa_key` ya la dejó puesta el formulario de login tras validarla contra
  // el servidor; aquí solo se marca la sesión de la pestaña.
  const login = () => {
    try { sessionStorage.setItem(SA_KEY, '1'); } catch {}
    setAuthed(true);
  };

  const loadCompanies = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/superadmin/companies');
      setCompanies(Array.isArray(res) ? res : []);
    } catch {
      // Fallback: datos de demo
      setCompanies([
        { id:1, slug:'pjg', nombre_comercial:'JMD Salud Principal', razon_social:'PJG SYSTEM S.A.C.', ruc:'20612572241', plan_id:'corporativo', is_active:true, email:'ventas@pjgsystem.pe', created_at: today },
      ]);
    } finally { setLoading(false); }
  }, []);

  const loadUsers = useCallback(async () => {
    try {
      const res = await apiFetch('/superadmin/users');
      setUsers(Array.isArray(res) ? res : []);
    } catch {
      // Fallback: datos de demo
      setUsers([
        { id:1, company_id:1, name:'Admin PJG', email:'admin@pjgsystem.pe', role:'admin', is_active:true, created_at: today },
      ]);
    }
  }, []);

  const loadOrphanSales = useCallback(async () => {
    setOrphanLoading(true);
    try {
      const res = await apiFetch('/superadmin/orphan-sales');
      setOrphanSales(Array.isArray(res?.data) ? res.data : []);
      setOrphanTotal(res?.total ?? 0);
    } catch {
      setOrphanSales([]);
      setOrphanTotal(0);
    } finally { setOrphanLoading(false); }
  }, []);

  const [planLimits, setPlanLimits] = useState({});
  const [planLimitSaving, setPlanLimitSaving] = useState(null);

  const loadPlanLimits = useCallback(async () => {
    try {
      const res = await apiFetch('/superadmin/plans');
      const map = {};
      (Array.isArray(res) ? res : []).forEach(p => { map[p.id] = p.max_invoices_month; });
      setPlanLimits(map);
    } catch { /* deja los valores por defecto locales */ }
  }, []);

  const savePlanLimit = async (planId, value) => {
    setPlanLimitSaving(planId);
    try {
      const parsed = value === '' || value === null ? null : Number(value);
      await apiFetch(`/superadmin/plans/${planId}/limit`, {
        method: 'PUT', body: JSON.stringify({ max_invoices_month: parsed }),
      });
      setPlanLimits(prev => ({ ...prev, [planId]: parsed }));
      toast('Límite actualizado.', 'success');
    } catch (e) {
      toast(e?.message || 'No se pudo actualizar el límite.', 'warning');
    } finally {
      setPlanLimitSaving(null);
    }
  };

  const [infraTools, setInfraTools] = useState([]);
  const [infraLoading, setInfraLoading] = useState(false);
  const [infraLoaded, setInfraLoaded] = useState(false);
  const [revealedTools, setRevealedTools] = useState({});

  const loadInfra = useCallback(async () => {
    setInfraLoading(true);
    try {
      const res = await apiFetch('/superadmin/infra');
      setInfraTools(Array.isArray(res?.tools) ? res.tools : []);
    } catch {
      setInfraTools([]);
    } finally { setInfraLoading(false); setInfraLoaded(true); }
  }, []);

  // ── Gestor de copias de seguridad ───────────────────────────────────────────
  const [backupItems, setBackupItems] = useState([]);
  const [backupStatus, setBackupStatus] = useState(null);
  const [backupMeta, setBackupMeta] = useState(null);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupLoaded, setBackupLoaded] = useState(false);
  const [backupRunning, setBackupRunning] = useState(false);
  const [backupDeleting, setBackupDeleting] = useState(null);

  const loadBackups = useCallback(async () => {
    setBackupLoading(true);
    try {
      const res = await apiFetch('/superadmin/backups');
      setBackupItems(Array.isArray(res?.items) ? res.items : []);
      setBackupStatus(res?.status || null);
      setBackupMeta({ env: res?.env, database: res?.database });
    } catch (e) {
      toast(e?.message || 'No se pudo cargar el estado de las copias de seguridad.', 'warning');
    } finally { setBackupLoading(false); setBackupLoaded(true); }
  }, [toast]);

  const runBackupNow = async () => {
    setBackupRunning(true);
    try {
      const res = await apiFetch('/superadmin/backups/run', { method: 'POST' });
      if (res?.ok) {
        toast(`Backup generado: ${res.backup.file} (${res.backup.size_human})`, 'success');
        loadBackups();
      } else {
        toast(res?.message || 'No se pudo generar el backup.', 'warning');
      }
    } catch (e) {
      toast(e?.message || 'No se pudo generar el backup.', 'warning');
    } finally { setBackupRunning(false); }
  };

  const downloadBackup = async (file) => {
    try {
      await Shared.downloadApiFile(`/superadmin/backups/${encodeURIComponent(file)}/download`, file);
    } catch (e) {
      toast(e?.message || 'No se pudo descargar el backup.', 'warning');
    }
  };

  const deleteBackup = async (file) => {
    if (!confirm(`¿Eliminar el backup "${file}"? Esta acción no se puede deshacer.`)) return;
    setBackupDeleting(file);
    try {
      await apiFetch(`/superadmin/backups/${encodeURIComponent(file)}`, { method: 'DELETE' });
      toast('Backup eliminado.', 'success');
      loadBackups();
    } catch (e) {
      toast(e?.message || 'No se pudo eliminar el backup.', 'warning');
    } finally { setBackupDeleting(null); }
  };

  useEffect(() => {
    if (authed) {
      loadCompanies();
      loadUsers();
      loadOrphanSales();
      loadPlanLimits();
    }
  }, [authed, loadCompanies, loadUsers, loadOrphanSales, loadPlanLimits]);

  const assignOrphanSale = async (saleId) => {
    const companyId = orphanAssign[saleId];
    if (!companyId) { toast('Selecciona una compañía primero.', 'warning'); return; }
    try {
      const res = await apiFetch(`/superadmin/orphan-sales/${saleId}`, {
        method: 'PUT', body: JSON.stringify({ company_id: companyId }),
      });
      toast(res?.message || 'Venta asignada ✓', 'success');
      await loadOrphanSales();
    } catch (err) {
      toast(err.message || 'No se pudo asignar la venta.', 'warning');
    }
  };

  const autoRepairOrphanSales = async () => {
    setOrphanRepairing(true);
    try {
      const res = await apiFetch('/superadmin/orphan-sales/auto-repair', { method: 'POST' });
      toast(`Reparadas ${res?.repaired ?? 0} venta(s) automáticamente por RUC ✓`, 'success');
      await loadOrphanSales();
    } catch (err) {
      toast(err.message || 'No se pudo reparar automáticamente.', 'warning');
    } finally { setOrphanRepairing(false); }
  };

  const saveCompany = async (form) => {
    try {
      if (form.id) {
        await apiFetch(`/superadmin/companies/${form.id}`, { method:'PUT', body:JSON.stringify(form) });
        toast('Botica actualizada ✓', 'success');
      } else {
        await apiFetch('/superadmin/companies', { method:'POST', body:JSON.stringify(form) });
        toast('Botica creada ✓', 'success');
      }
      await loadCompanies();
    } catch (err) {
      // Demo fallback
      if (form.id) {
        setCompanies(prev => prev.map(c => c.id===form.id ? { ...c, ...form } : c));
      } else {
        setCompanies(prev => [...prev, { ...form, id: Date.now(), is_active:true, created_at: today }]);
      }
      toast(form.id ? 'Botica actualizada (demo)' : 'Botica creada (demo)', 'info');
    }
  };

  const toggleActive = async (company) => {
    try {
      await apiFetch(`/superadmin/companies/${company.id}`, { method:'PUT', body:JSON.stringify({ is_active: !company.is_active }) });
    } catch {}
    setCompanies(prev => prev.map(c => c.id===company.id ? { ...c, is_active:!c.is_active } : c));
    toast(`Botica ${!company.is_active ? 'activada' : 'desactivada'}`, 'info');
  };

  const saveUser = async (form) => {
    try {
      if (form.id) {
        await apiFetch(`/superadmin/users/${form.id}`, { method:'PUT', body:JSON.stringify(form) });
        toast('Usuario actualizado ✓', 'success');
      } else {
        await apiFetch('/superadmin/users', { method:'POST', body:JSON.stringify(form) });
        toast('Usuario creado ✓', 'success');
      }
      await loadUsers();
    } catch (err) {
      // Demo fallback
      if (form.id) {
        setUsers(prev => prev.map(u => u.id===form.id ? { ...u, ...form } : u));
      } else {
        setUsers(prev => [...prev, { ...form, id: Date.now(), is_active:true, created_at: today }]);
      }
      toast(form.id ? 'Usuario actualizado (demo)' : 'Usuario creado (demo)', 'info');
    }
    setUserModalOpen(false);
    setEditingUser(null);
  };

  const deleteUser = async (userId) => {
    if (!confirm('¿Eliminar este usuario?')) return;
    try {
      await apiFetch(`/superadmin/users/${userId}`, { method:'DELETE' });
      setUsers(prev => prev.filter(u => u.id !== userId));
      toast('Usuario eliminado ✓', 'success');
    } catch {
      setUsers(prev => prev.filter(u => u.id !== userId));
      toast('Usuario eliminado (demo)', 'info');
    }
  };

  const filtered = companies.filter(c =>
    `${c.nombre_comercial} ${c.slug} ${c.ruc}`.toLowerCase().includes(search.toLowerCase())
  );

  const stats = {
    total: companies.length,
    active: companies.filter(c => c.is_active).length,
    emprendedor: companies.filter(c => c.plan_id==='emprendedor').length,
    ejecutivo: companies.filter(c => c.plan_id==='ejecutivo').length,
    corporativo: companies.filter(c => c.plan_id==='corporativo').length,
    mrr: companies.filter(c=>c.is_active).reduce((s,c)=>s+(getPlan(c.plan_id)?.price||0),0),
  };

  if (!authed) return <SuperAdminLogin onLogin={login} />;

  return (
    <div style={{ minHeight:'100vh', background:'#f0f4fa', fontFamily:'-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif' }}>
      <ToastContainer toasts={toasts} />

      {/* Header */}
      <div style={{ background:'linear-gradient(135deg,#0f2d55,#1a4a8a)', padding:'0 32px', display:'flex', alignItems:'center', height:60, gap:16 }}>
        <span style={{ fontSize:22 }}>🏥</span>
        <span style={{ color:'#fff', fontWeight:900, fontSize:18 }}>JMD Salud</span>
        <span style={{ color:'#8ab4d9', fontSize:13 }}>Panel de administración</span>
        <div style={{ marginLeft:'auto', display:'flex', gap:8 }}>
          <button
            onClick={() => { setModalOpen(true); setEditingCompany(null); }}
            style={{ padding:'7px 18px', borderRadius:8, border:'none', background:'#22c55e', color:'#fff', fontWeight:700, fontSize:13, cursor:'pointer' }}
          >+ Nueva botica</button>
          <button
            onClick={() => { try { sessionStorage.removeItem(SA_KEY); sessionStorage.removeItem('pjg_sa_key'); } catch {} setAuthed(false); }}
            style={{ padding:'7px 14px', borderRadius:8, border:'1px solid #ffffff33', background:'transparent', color:'#8ab4d9', fontSize:13, cursor:'pointer' }}
          >Salir</button>
        </div>
      </div>

      <div style={{ padding:'28px 32px' }}>

        {/* KPIs */}
        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))', gap:14, marginBottom:28 }}>
          {[
            { label:'Boticas totales', value: stats.total, icon:'🏥', color:'#1a4a8a' },
            { label:'Activas', value: stats.active, icon:'✅', color:'#0f6e56' },
            { label:'Emprendedor', value: stats.emprendedor, icon:'🌱', color:'#0f6e56' },
            { label:'Ejecutivo', value: stats.ejecutivo, icon:'⚡', color:'#185fa5' },
            { label:'Corporativo', value: stats.corporativo, icon:'🏆', color:'#7c3aed' },
            { label:'MRR estimado', value: `S/ ${stats.mrr}`, icon:'💰', color:'#b45309' },
          ].map(k => (
            <div key={k.label} style={{ background:'#fff', borderRadius:12, padding:'16px 18px', boxShadow:'0 2px 8px rgba(0,0,0,.06)' }}>
              <div style={{ fontSize:22, marginBottom:4 }}>{k.icon}</div>
              <div style={{ fontSize:22, fontWeight:900, color: k.color }}>{k.value}</div>
              <div style={{ fontSize:12, color:'#64748b' }}>{k.label}</div>
            </div>
          ))}
        </div>

        {/* Tabs */}
        <div style={{ display:'flex', gap:4, marginBottom:20 }}>
          {[{id:'boticas',label:'🏥 Boticas registradas'},{id:'planes',label:'📋 Comparativo de planes'},{id:'usuarios',label:'👥 Gestión de usuarios'},{id:'huerfanas',label:`⚠️ Ventas huérfanas${orphanTotal ? ` (${orphanTotal})` : ''}`},{id:'infra',label:'🖥️ Infraestructura'},{id:'backups',label:'💾 Copias de seguridad'}].map(t => (
            <button key={t.id} onClick={() => { setTab(t.id); if (t.id === 'infra' && !infraLoaded) loadInfra(); if (t.id === 'backups' && !backupLoaded) loadBackups(); }} style={{
              padding:'8px 20px', borderRadius:8, border:'none', cursor:'pointer', fontWeight: tab===t.id ? 700 : 500,
              background: tab===t.id ? '#0f2d55' : '#e2e8f0', color: tab===t.id ? '#fff' : '#475569',
            }}>{t.label}</button>
          ))}
        </div>

        {/* Tab: Boticas */}
        {tab === 'boticas' && (
          <div style={{ background:'#fff', borderRadius:16, boxShadow:'0 2px 12px rgba(0,0,0,.07)', overflow:'hidden' }}>
            <div style={{ padding:'16px 20px', borderBottom:'1px solid #e2e8f0', display:'flex', alignItems:'center', gap:12 }}>
              <input value={search} onChange={e=>setSearch(e.target.value)}
                placeholder="Buscar por nombre, slug o RUC…"
                style={{ flex:1, padding:'8px 14px', borderRadius:8, border:'1.5px solid #e2e8f0', fontSize:13, outline:'none' }} />
              <span style={{ fontSize:12, color:'#94a3b8' }}>{filtered.length} botica{filtered.length!==1?'s':''}</span>
            </div>

            {loading ? (
              <div style={{ padding:40, textAlign:'center', color:'#94a3b8' }}>Cargando…</div>
            ) : filtered.length === 0 ? (
              <div style={{ padding:40, textAlign:'center', color:'#94a3b8' }}>
                <div style={{ fontSize:40, marginBottom:8 }}>🏥</div>
                <p>No hay boticas registradas aún.</p>
                <button onClick={() => { setModalOpen(true); setEditingCompany(null); }}
                  style={{ padding:'10px 24px', borderRadius:10, border:'none', background:'#0f2d55', color:'#fff', fontWeight:700, cursor:'pointer', marginTop:8 }}>
                  Crear primera botica
                </button>
              </div>
            ) : filtered.map(company => {
              const plan = getPlan(company.plan_id);
              return (
                <div key={company.id} style={{ padding:'16px 20px', borderBottom:'1px solid #f1f5f9', display:'flex', alignItems:'center', gap:14, flexWrap:'wrap' }}>
                  {/* Color pill / avatar */}
                  <div style={{ width:42, height:42, borderRadius:10, background: company.accent_color || '#0f2d55', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                    <span style={{ color:'#fff', fontWeight:900, fontSize:16 }}>{(company.nombre_comercial||'?')[0]}</span>
                  </div>
                  <div style={{ flex:1, minWidth:180 }}>
                    <div style={{ fontWeight:700, fontSize:14, color:'#1a202c' }}>{company.nombre_comercial}</div>
                    <div style={{ fontSize:12, color:'#64748b' }}>{normalizeLoginHost(company)} · RUC {company.ruc}</div>
                    {company.email && <div style={{ fontSize:11, color:'#94a3b8' }}>{company.email}</div>}
                  </div>
                  {/* Plan badge */}
                  <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                    <span style={{ background: plan.bg, color: plan.color, borderRadius:99, padding:'4px 12px', fontSize:12, fontWeight:700, cursor:'pointer' }}
                      onClick={() => setPlanDetailModal(plan)}>
                      {plan.badge} {plan.name}
                    </span>
                    <span style={{ fontSize:12, fontWeight:700, color: plan.color }}>S/ {plan.price}/mes</span>
                  </div>
                  {/* Estado */}
                  <span style={{ background: company.is_active ? '#e1f5ee' : '#fee2e2', color: company.is_active ? '#0f6e56' : '#b91c1c', borderRadius:99, padding:'3px 10px', fontSize:11, fontWeight:700 }}>
                    {company.is_active ? 'Activa' : 'Inactiva'}
                  </span>
                  {/* Acciones */}
                  <div style={{ display:'flex', gap:6 }}>
                    <button
                      onClick={() => {
                        const loginUrl = isProductionHost() ? buildLoginUrl(company) : enterCompanyLocally(company);
                        if (loginUrl) {
                          window.open(loginUrl, '_blank', 'noopener,noreferrer');
                          return;
                        }
                        onEnterCompany?.(company);
                      }}
                      style={{ padding:'6px 14px', borderRadius:8, border:'none', background:'#0f2d55', color:'#fff', fontSize:12, fontWeight:700, cursor:'pointer' }}
                    >🔑 Ingresar</button>
                    <button
                      onClick={() => { setEditingCompany(company); setModalOpen(true); }}
                      style={{ padding:'6px 12px', borderRadius:8, border:'1.5px solid #e2e8f0', background:'#f8fafc', fontSize:12, cursor:'pointer' }}
                    >✏️ Editar</button>
                    <button
                      onClick={() => setSunatModalCompany(company)}
                      style={{ padding:'6px 12px', borderRadius:8, border:'1.5px solid #bfdbfe', background:'#eff6ff', fontSize:12, cursor:'pointer', color:'#1d4ed8', fontWeight:700 }}
                    >🔐 SUNAT</button>
                    <button
                      onClick={() => toggleActive(company)}
                      style={{ padding:'6px 12px', borderRadius:8, border:`1.5px solid ${company.is_active ? '#fecaca' : '#bbf7d0'}`, background: company.is_active ? '#fff1f2' : '#f0fdf4', fontSize:12, cursor:'pointer', color: company.is_active ? '#b91c1c' : '#166534' }}
                    >{company.is_active ? '⏸ Desactivar' : '▶ Activar'}</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Tab: Planes */}
        {tab === 'planes' && (
          <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:20 }}>
            {PLANS.map(plan => (
              <div key={plan.id} style={{ background:'#fff', borderRadius:16, boxShadow:'0 2px 12px rgba(0,0,0,.07)', overflow:'hidden' }}>
                <div style={{ background: plan.color, padding:'20px 22px', color:'#fff' }}>
                  <div style={{ fontSize:28, marginBottom:4 }}>{plan.badge}</div>
                  <div style={{ fontWeight:900, fontSize:18 }}>{plan.name}</div>
                  <div style={{ fontSize:28, fontWeight:900, marginTop:8 }}>S/ {plan.price}<span style={{ fontSize:13, opacity:.7 }}>/mes</span></div>
                  <div style={{ fontSize:12, opacity:.8, marginTop:4 }}>
                    {plan.maxUsers} usuarios
                  </div>
                </div>
                <div style={{ padding:'18px 22px' }}>
                  {plan.features.map(f => (
                    <div key={f} style={{ display:'flex', gap:8, marginBottom:6, fontSize:13, color:'#374151' }}>
                      <span style={{ color:plan.color, flexShrink:0 }}>✓</span>{f}
                    </div>
                  ))}
                  {plan.notIncluded.map(f => (
                    <div key={f} style={{ display:'flex', gap:8, marginBottom:6, fontSize:13, color:'#94a3b8' }}>
                      <span style={{ flexShrink:0 }}>✗</span>{f}
                    </div>
                  ))}
                  <div style={{ marginTop:14, padding:'10px 0', borderTop:'1px solid #f1f5f9' }}>
                    <label style={{ fontSize:11, fontWeight:700, color:'#64748b', textTransform:'uppercase', letterSpacing:'.05em' }}>
                      Límite de comprobantes enviados a SUNAT
                    </label>
                    <div style={{ display:'flex', gap:6, marginTop:6, alignItems:'center' }}>
                      <input
                        type="number"
                        min="0"
                        placeholder="Ilimitado"
                        defaultValue={planLimits[plan.id] ?? ''}
                        key={`${plan.id}-${planLimits[plan.id] ?? 'null'}`}
                        onBlur={e => {
                          const v = e.target.value;
                          if (Number(v) !== (planLimits[plan.id] ?? '') ) savePlanLimit(plan.id, v);
                        }}
                        style={{ width:100, padding:'6px 8px', borderRadius:8, border:'1.5px solid #e2e8f0', fontSize:13 }}
                      />
                      <span style={{ fontSize:11, color:'#94a3b8' }}>
                        {planLimitSaving === plan.id ? 'Guardando…' : (planLimits[plan.id] ? 'comprobantes' : 'vacío = ilimitado')}
                      </span>
                    </div>
                  </div>
                  <div style={{ marginTop:10, padding:'10px 0 0', borderTop:'1px solid #f1f5f9', fontSize:12, color:'#64748b' }}>
                    {companies.filter(c=>c.plan_id===plan.id && c.is_active).length} botica(s) activa(s) en este plan
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Tab: Usuarios */}
        {tab === 'usuarios' && (
          <div style={{ background:'#fff', borderRadius:16, boxShadow:'0 2px 12px rgba(0,0,0,.07)', overflow:'hidden' }}>
            <div style={{ padding:'16px 20px', borderBottom:'1px solid #e2e8f0', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
              <div style={{ display:'flex', alignItems:'center', gap:12, flex:1 }}>
                <input value={search} onChange={e=>setSearch(e.target.value)}
                  placeholder="Buscar por nombre o email…"
                  style={{ flex:1, padding:'8px 14px', borderRadius:8, border:'1.5px solid #e2e8f0', fontSize:13, outline:'none' }} />
                <span style={{ fontSize:12, color:'#94a3b8' }}>{users.length} usuario{users.length!==1?'s':''}</span>
              </div>
              <button
                onClick={() => { setEditingUser(null); setUserModalOpen(true); }}
                style={{ padding:'8px 16px', borderRadius:8, border:'none', background:'#0f2d55', color:'#fff', fontWeight:700, fontSize:13, cursor:'pointer' }}
              >+ Nuevo usuario</button>
            </div>

            {loading ? (
              <div style={{ padding:40, textAlign:'center', color:'#94a3b8' }}>Cargando…</div>
            ) : users.length === 0 ? (
              <div style={{ padding:40, textAlign:'center', color:'#94a3b8' }}>
                <div style={{ fontSize:40, marginBottom:8 }}>👥</div>
                <p>No hay usuarios registrados aún.</p>
              </div>
            ) : users.filter(u => `${u.name} ${u.email}`.toLowerCase().includes(search.toLowerCase())).map(user => {
              const company = companies.find(c => c.id === user.company_id);
              return (
                <div key={user.id} style={{ padding:'16px 20px', borderBottom:'1px solid #f1f5f9', display:'flex', alignItems:'center', gap:14, flexWrap:'wrap' }}>
                  <div style={{ width:40, height:40, borderRadius:10, background: company?.accent_color || '#0f2d55', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                    <span style={{ color:'#fff', fontWeight:900, fontSize:14 }}>{(user.name||'?')[0]}</span>
                  </div>
                  <div style={{ flex:1, minWidth:200 }}>
                    <div style={{ fontWeight:700, fontSize:14, color:'#1a202c' }}>{user.name}</div>
                    <div style={{ fontSize:12, color:'#64748b' }}>{user.email}</div>
                    {company && <div style={{ fontSize:11, color:'#94a3b8' }}>{company.nombre_comercial}</div>}
                  </div>
                  <span style={{ background: user.role === 'admin' ? '#fee2e2' : '#e6f1fb', color: user.role === 'admin' ? '#b91c1c' : '#1d4ed8', borderRadius:99, padding:'4px 12px', fontSize:12, fontWeight:700 }}>
                    {user.role === 'admin' ? '🔑 Admin' : '👤 Usuario'}
                  </span>
                  <span style={{ background: user.is_active ? '#e1f5ee' : '#fee2e2', color: user.is_active ? '#0f6e56' : '#b91c1c', borderRadius:99, padding:'3px 10px', fontSize:11, fontWeight:700 }}>
                    {user.is_active ? 'Activo' : 'Inactivo'}
                  </span>
                  <div style={{ display:'flex', gap:6 }}>
                    <button
                      onClick={() => { setEditingUser(user); setUserModalOpen(true); }}
                      style={{ padding:'6px 12px', borderRadius:8, border:'1.5px solid #e2e8f0', background:'#f8fafc', fontSize:12, cursor:'pointer' }}
                    >✏️ Editar</button>
                    <button
                      onClick={() => deleteUser(user.id)}
                      style={{ padding:'6px 12px', borderRadius:8, border:'1.5px solid #fecaca', background:'#fff1f2', fontSize:12, cursor:'pointer', color:'#b91c1c' }}
                    >🗑️ Eliminar</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Tab: Ventas huérfanas */}
        {tab === 'huerfanas' && (
          <div style={{ background:'#fff', borderRadius:16, boxShadow:'0 2px 12px rgba(0,0,0,.07)', overflow:'hidden' }}>
            <div style={{ padding:'16px 20px', borderBottom:'1px solid #e2e8f0', display:'flex', alignItems:'center', justifyContent:'space-between', gap:12, flexWrap:'wrap' }}>
              <div>
                <div style={{ fontWeight:700, fontSize:14, color:'#1a202c' }}>Ventas sin compañía asignada</div>
                <div style={{ fontSize:12, color:'#64748b' }}>
                  Estas ventas no aparecen en ningún reporte de ninguna botica porque no tienen company_id válido.
                  {orphanTotal > 0 && ` Se encontraron ${orphanTotal}.`}
                </div>
              </div>
              <div style={{ display:'flex', gap:8 }}>
                <button onClick={loadOrphanSales} disabled={orphanLoading}
                  style={{ padding:'8px 16px', borderRadius:8, border:'1.5px solid #e2e8f0', background:'#f8fafc', fontSize:13, cursor:'pointer' }}
                >🔄 Refrescar</button>
                <button onClick={autoRepairOrphanSales} disabled={orphanRepairing || orphanTotal===0}
                  style={{ padding:'8px 16px', borderRadius:8, border:'none', background:'#0f6e56', color:'#fff', fontWeight:700, fontSize:13, cursor:'pointer', opacity:(orphanRepairing||orphanTotal===0)?0.6:1 }}
                >{orphanRepairing ? 'Reparando…' : '🩹 Auto-reparar por RUC'}</button>
              </div>
            </div>

            {orphanLoading ? (
              <div style={{ padding:40, textAlign:'center', color:'#94a3b8' }}>Cargando…</div>
            ) : orphanSales.length === 0 ? (
              <div style={{ padding:40, textAlign:'center', color:'#94a3b8' }}>
                <div style={{ fontSize:40, marginBottom:8 }}>✅</div>
                <p>No hay ventas huérfanas. Todos los registros tienen compañía asignada.</p>
              </div>
            ) : orphanSales.map(sale => (
              <div key={sale.id} style={{ padding:'14px 20px', borderBottom:'1px solid #f1f5f9', display:'flex', alignItems:'center', gap:14, flexWrap:'wrap' }}>
                <div style={{ minWidth:160 }}>
                  <div style={{ fontWeight:700, fontSize:13, color:'#1a202c' }}>
                    {sale.series ? `${sale.series}-` : ''}{sale.number ?? `#${sale.id}`}
                  </div>
                  <div style={{ fontSize:11, color:'#94a3b8' }}>{sale.created_at ? String(sale.created_at).slice(0,16).replace('T',' ') : '—'}</div>
                </div>
                <div style={{ minWidth:140, fontSize:12, color:'#64748b' }}>{sale.customer_name || 'Cliente varios'}</div>
                <div style={{ minWidth:100, fontWeight:700, fontSize:13, color:'#1a202c' }}>S/ {Number(sale.total ?? 0).toFixed(2)}</div>
                <div style={{ minWidth:120, fontSize:11, color:'#94a3b8' }}>
                  RUC: {sale.company_ruc || '—'}
                  {sale.suggested_company_name && (
                    <div style={{ color:'#0f6e56', fontWeight:700 }}>Sugerido: {sale.suggested_company_name}</div>
                  )}
                </div>
                <div style={{ flex:1, minWidth:220, display:'flex', gap:8, alignItems:'center', justifyContent:'flex-end' }}>
                  <select
                    value={orphanAssign[sale.id] ?? sale.suggested_company_id ?? ''}
                    onChange={e => setOrphanAssign(prev => ({ ...prev, [sale.id]: e.target.value ? parseInt(e.target.value) : '' }))}
                    style={{ padding:'7px 10px', borderRadius:8, border:'1.5px solid #e2e8f0', fontSize:12 }}
                  >
                    <option value="">— Selecciona compañía —</option>
                    {companies.map(c => <option key={c.id} value={c.id}>{c.nombre_comercial}</option>)}
                  </select>
                  <button
                    onClick={() => assignOrphanSale(sale.id)}
                    style={{ padding:'7px 14px', borderRadius:8, border:'none', background:'#0f2d55', color:'#fff', fontWeight:700, fontSize:12, cursor:'pointer' }}
                  >Asignar</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Tab: Infraestructura */}
        {tab === 'infra' && (
          <div style={{ background:'#fff', borderRadius:16, boxShadow:'0 2px 12px rgba(0,0,0,.07)', overflow:'hidden' }}>
            <div style={{ padding:'16px 20px', borderBottom:'1px solid #e2e8f0' }}>
              <div style={{ fontWeight:700, fontSize:14, color:'#1a202c' }}>Subdominios y herramientas del servidor</div>
              <div style={{ fontSize:12, color:'#64748b' }}>Jenkins, MinIO de backups, Filebrowser, Netdata y este panel. Click en "Ver credenciales" para revelarlas.</div>
            </div>
            {infraLoading ? (
              <div style={{ padding:40, textAlign:'center', color:'#94a3b8' }}>Cargando…</div>
            ) : infraTools.map(toolItem => {
              const revealed = !!revealedTools[toolItem.name];
              return (
                <div key={toolItem.name} style={{ padding:'14px 20px', borderBottom:'1px solid #f1f5f9', display:'flex', alignItems:'center', gap:14, flexWrap:'wrap' }}>
                  <div style={{ flex:1, minWidth:220 }}>
                    <div style={{ fontWeight:700, fontSize:13, color:'#1a202c' }}>{toolItem.name}</div>
                    <a href={toolItem.url} target="_blank" rel="noopener noreferrer" style={{ fontSize:12, color:'#1d4ed8' }}>{toolItem.url}</a>
                  </div>
                  <div style={{ minWidth:260 }}>
                    {revealed ? (
                      <div style={{ fontSize:12, fontFamily:'monospace', background:'#f8fafc', border:'1px solid #e2e8f0', borderRadius:8, padding:'8px 10px' }}>
                        {toolItem.user && <div><strong>Usuario:</strong> {toolItem.user}</div>}
                        {toolItem.password
                          ? <div><strong>Clave:</strong> {toolItem.password}</div>
                          : <div style={{ color:'#94a3b8' }}>Sin clave recuperable</div>}
                        {toolItem.note && <div style={{ color:'#64748b', marginTop:4 }}>{toolItem.note}</div>}
                      </div>
                    ) : (
                      <button
                        onClick={() => setRevealedTools(prev => ({ ...prev, [toolItem.name]: true }))}
                        style={{ padding:'6px 14px', borderRadius:8, border:'1.5px solid #fde68a', background:'#fffbeb', fontSize:12, cursor:'pointer', color:'#92400e', fontWeight:700 }}
                      >🔑 Ver credenciales</button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Tab: Copias de seguridad */}
        {tab === 'backups' && (
          <div style={{ background:'#fff', borderRadius:16, boxShadow:'0 2px 12px rgba(0,0,0,.07)', overflow:'hidden' }}>
            <div style={{ padding:'16px 20px', borderBottom:'1px solid #e2e8f0', display:'flex', alignItems:'center', flexWrap:'wrap', gap:14 }}>
              <div style={{ flex:1, minWidth:240 }}>
                <div style={{ fontWeight:700, fontSize:14, color:'#1a202c' }}>Copias de seguridad de la base de datos</div>
                <div style={{ fontSize:12, color:'#64748b' }}>
                  {backupMeta ? `Backend "${backupMeta.env}" · BD "${backupMeta.database}"` : 'Cada backend respalda solo su propia base de datos.'}
                  {' '}Se genera automáticamente todos los días a las 03:15 (retención {backupStatus?.retention_days ?? 14} días) y puedes forzar una copia manual cuando quieras.
                </div>
              </div>
              <Button variant="primary" onClick={runBackupNow} disabled={backupRunning}>
                {backupRunning ? 'Generando backup…' : '💾 Backup ahora'}
              </Button>
              <Button onClick={loadBackups} disabled={backupLoading}>{backupLoading ? 'Actualizando…' : '↻'}</Button>
            </div>

            {backupStatus && (
              <div style={{ display:'flex', gap:24, flexWrap:'wrap', padding:'12px 20px', borderBottom:'1px solid #f1f5f9', background:'#f8fafc' }}>
                <div style={{ fontSize:12, color:'#475569' }}>Último backup: <strong>{backupStatus.last_backup_at ? new Date(backupStatus.last_backup_at).toLocaleString('es-PE') : 'ninguno todavía'}</strong></div>
                <div style={{ fontSize:12, color:'#475569' }}>Copias guardadas: <strong>{backupStatus.count}</strong></div>
                <div style={{ fontSize:12, color:'#475569' }}>Espacio usado: <strong>{backupStatus.total_size_human}</strong></div>
              </div>
            )}

            {backupLoading && backupItems.length === 0 ? (
              <div style={{ padding:40, textAlign:'center', color:'#94a3b8' }}>Cargando…</div>
            ) : backupItems.length === 0 ? (
              <div style={{ padding:40, textAlign:'center', color:'#94a3b8' }}>Todavía no hay copias de seguridad generadas. Usa "Backup ahora" para crear la primera.</div>
            ) : (
              <div style={{ overflowX:'auto' }}>
                <table style={{ width:'100%', borderCollapse:'collapse' }}>
                  <thead>
                    <tr style={{ background:'#f8fafc', textAlign:'left' }}>
                      <th style={{ padding:'10px 20px', fontSize:11, color:'#64748b', textTransform:'uppercase' }}>Archivo</th>
                      <th style={{ padding:'10px 20px', fontSize:11, color:'#64748b', textTransform:'uppercase' }}>Fecha</th>
                      <th style={{ padding:'10px 20px', fontSize:11, color:'#64748b', textTransform:'uppercase' }}>Tamaño</th>
                      <th style={{ padding:'10px 20px', fontSize:11, color:'#64748b', textTransform:'uppercase' }}>Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backupItems.map(b => (
                      <tr key={b.file} style={{ borderBottom:'1px solid #f1f5f9' }}>
                        <td style={{ padding:'10px 20px', fontSize:12.5, fontFamily:'monospace', color:'#1a202c' }}>{b.file}</td>
                        <td style={{ padding:'10px 20px', fontSize:12.5, color:'#475569' }}>{new Date(b.created_at).toLocaleString('es-PE')}</td>
                        <td style={{ padding:'10px 20px', fontSize:12.5, color:'#475569' }}>{b.size_human}</td>
                        <td style={{ padding:'10px 20px', display:'flex', gap:8 }}>
                          <Button size="sm" onClick={() => downloadBackup(b.file)}>⬇ Descargar</Button>
                          <Button size="sm" variant="danger" onClick={() => deleteBackup(b.file)} disabled={backupDeleting === b.file}>
                            {backupDeleting === b.file ? '…' : '🗑 Eliminar'}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div style={{ padding:'12px 20px', fontSize:11.5, color:'#94a3b8', borderTop:'1px solid #f1f5f9' }}>
              Cada archivo es un dump en formato custom de PostgreSQL (<code>-Fc</code>), restaurable con: <code>pg_restore -U usuario -d nombre_bd_nueva archivo.dump</code>. Descarga copias periódicamente fuera del servidor — esto respalda la base de datos, no reemplaza al snapshot completo del EC2.
            </div>
          </div>
        )}
      </div>

      {/* Modales */}
      <CompanyModal open={modalOpen} onClose={() => { setModalOpen(false); setEditingCompany(null); }} onSave={saveCompany} editing={editingCompany} />
      <PlanDetailModal open={!!planDetailModal} plan={planDetailModal} onClose={() => setPlanDetailModal(null)} />
      <SunatCompanyModal open={!!sunatModalCompany} company={sunatModalCompany} onClose={() => setSunatModalCompany(null)} toast={toast} />
      <UserModal open={userModalOpen} onClose={() => { setUserModalOpen(false); setEditingUser(null); }} onSave={saveUser} editing={editingUser} companies={companies} />
    </div>
  );
}

// ── Exportar PLANS para usar en gates del app ──────────────────────────────────
export { PLANS, getPlan };
export default SuperAdminDashboard;
