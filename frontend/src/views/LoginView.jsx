import * as Shared from '../core/shared.jsx';
import { logoSrcDeEmpresa, fondoLoginSrcDeEmpresa, logoUrlParaMarca } from '../core/logoEmpresa.js';
import { BUSINESS_BRANDING, BUILD_BUSINESS_MODE } from '../core/businessMode.js';
const BUILD_BRAND = BUSINESS_BRANDING[BUILD_BUSINESS_MODE] || BUSINESS_BRANDING.farmacia;
// Login EXCLUSIVO del build market: identidad propia (nada de farmacia).
// Paleta inspirada en Mime de Benetnasch (Saint Seiya): armadura lila/
// lavanda, lira dorada y un viento suave — cielo claro, nunca oscuro.
const IS_MARKET_LOGIN = BUILD_BUSINESS_MODE === 'market';
const IS_FRIGO = BUILD_BUSINESS_MODE === 'frigorifico';

// ── Presets de GIRO DE NEGOCIO ───────────────────────────────────────────────
// El login se tematiza por EMPRESA (config loginGiro > business_type de la
// company > modo del build): en un pod compartido conviven boticas, cafés y
// frigoríficos, y a un frigorífico no se le muestran cruces ni pastillas.
// emoji null = conserva la cruz clásica de farmacia como logo de respaldo.
export const GIRO_PRESETS = {
  farmacia:    { nombre: 'Farmacia / botica',  eyebrow: 'SISTEMA FARMACÉUTICO',          emoji: null,  badges: ['SUNAT ✓', 'DIGEMID ✓', 'Multi-caja', 'Térmica ESC/POS'] },
  frigorifico: { nombre: 'Frigorífico',        eyebrow: 'FRIGORÍFICO · CADENA DE FRÍO',  emoji: '🥩', badges: ['SUNAT ✓', 'Cadena de frío ✓', 'Multi-cámara', 'Térmica ESC/POS'] },
  minimarket:  { nombre: 'Minimarket',         eyebrow: 'MINIMARKET · PUNTO DE VENTA',   emoji: '🛒', badges: ['SUNAT ✓', 'Escáner EAN ✓', 'Multi-caja', 'Ticket ESC/POS'] },
  cafeteria:   { nombre: 'Cafetería',          eyebrow: 'CAFÉ · PEDIDOS EN LÍNEA',       emoji: '☕', badges: ['SUNAT ✓', 'Tienda web ✓', 'Pedidos WhatsApp', 'Ticket ESC/POS'] },
  tienda:      { nombre: 'Tienda / comercio',  eyebrow: 'TIENDA · PUNTO DE VENTA',       emoji: '🛍️', badges: ['SUNAT ✓', 'Tienda web ✓', 'Multi-caja', 'Ticket ESC/POS'] },
  servicios:   { nombre: 'Servicios',          eyebrow: 'SERVICIOS · AGENDA Y COBROS',   emoji: '🗓️', badges: ['SUNAT ✓', 'Agenda ✓', 'Cobros', 'Comprobantes'] },
  perfumeria:  { nombre: 'Perfumería',         eyebrow: 'PERFUMERÍA · TIENDA WEB',       emoji: '🧴', badges: ['SUNAT ✓', 'Tienda web ✓', 'Pedidos con orden', 'Ticket ESC/POS'] },
  lavanderia:  { nombre: 'Lavandería',         eyebrow: 'LAVANDERÍA · CUIDADO DE PRENDAS', emoji: '🧺', badges: ['SUNAT ✓', 'Etiqueta QR ✓', 'Tracking al cliente', 'WhatsApp ✓'] },
};

function resolverGiro(company) {
  const explicito = company?.loginGiro || company?.login_giro;
  if (explicito && GIRO_PRESETS[explicito]) return GIRO_PRESETS[explicito];
  const bt = String(company?.businessType || company?.business_type || '').toLowerCase();
  if (bt === 'frigorifico') return GIRO_PRESETS.frigorifico;
  if (bt === 'market') return GIRO_PRESETS.minimarket;
  if (bt && bt !== 'farmacia' && GIRO_PRESETS[bt]) return GIRO_PRESETS[bt];
  if (IS_FRIGO) return GIRO_PRESETS.frigorifico;
  if (BUILD_BUSINESS_MODE === 'market') return GIRO_PRESETS.minimarket;
  if (GIRO_PRESETS[BUILD_BUSINESS_MODE]) return GIRO_PRESETS[BUILD_BUSINESS_MODE];
  return GIRO_PRESETS.farmacia;
}
const MARKET_ACCENT = '#7a68c9';
function applyMarketBrand(b) {
  if (!IS_MARKET_LOGIN) return b;
  return {
    ...b,
    sub: (b.sub && !/farmac/i.test(b.sub)) ? b.sub : BUILD_BRAND.tagline,
    animation: 'lyre',
    accentColor: MARKET_ACCENT,
    bgImage: '',
    bgOverlay: true,
  };
}
const {
  React,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  NAV_IDS,
  NAV_ITEMS,
  PURCHASE_VIEW_TABS,
  SALES_VIEW_TABS,
  asArray,
  cartLineKey,
  fmtDate,
  IGV,
  intFmt,
  money,
  promoRewardLabel,
  promoScopeLabel,
  today,
  Badge,
  Button,
  DataTable,
  Drawer,
  Field,
  Kpi,
  Modal,
  SearchableSelect,
  ToastContainer,
  UxFlowGuide,
  UxQuickFilters,
  UxTabGroups,
  useToast,
  euleMascot,
  loadCompanies,
  loadActiveCompanyId,
  getActiveCompany,
  getTicketCfgFromCompany,
  readCertMetadata,
  getStoredAuth,
  setStoredAuth,
  computeEffectiveStock,
  normalizeProductRow,
  normalizeProductRows,
  productToApiPayload,
  normalizeSalePayload,
  apiFetch,
  downloadApiFile,
  splitTax,
  normalizeInventoryPayload,
  normalizeSalesAdvancedPayload,
  compactCode,
  currentDateTime,
  htmlEscape,
  getTicketCfg,
  setTicketCfg,
  ticketCSS,
  formatComprobante,
  tipoComprobante,
  codigoTipoDoc,
  labelPago,
  safeStableJson,
  usePersistentState,
  useHashRoute,
  Breadcrumbs,
  CashStatusTicker,
  CompanySwitcher,
  TopbarMoreMenu,
  AppShell,
  API_BASE,
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_SECRET,
  FULL_ONBOARDING_KEY,
  POS_LAYOUT_KEY,
  POS_BESTSELLERS_CONFIG_KEY,
  POS_BESTSELLERS_DEFAULT_CONFIG,
  POS_PROMO_CONTEXT_DEFAULT,
  COMPANIES_KEY,
  ACTIVE_COMPANY_KEY,
  COMPANY_TEMPLATE,
  COMPANY_DEMO,
  AUTH_STORAGE_KEY,
  inflightApiGetRequests,
  DOC_SERIES_TYPES,
  posDocTypeToSeriesType,
  seriesPreview,
  seriesMatchesDoc,
  TICKET_CFG_KEY,
  DEFAULT_TICKET_CFG,
  DIGEMID_ALERTS_INITIAL,
  PURCHASES_INITIAL,
  SALES_RUNTIME_SEED,
  DELIVERY_STATUSES,
  productSelectLabel,
  productSelectMeta,
  providerSelectLabel,
  providerSelectMeta,
  poSelectLabel,
  poSelectMeta,
  BOTTOM_NAV
} = Shared;

/* ─── LLAVE DE CONFIGURACIÓN DE BRANDING DEL LOGIN ─── */
const LOGIN_BRAND_KEY = 'pjg_loginBrand';

function getLoginBrand() {
  try {
    const stored = localStorage.getItem(LOGIN_BRAND_KEY);
    if (stored) return JSON.parse(stored);
  } catch {}
  // Fallback: leer de la compañía activa
  try {
    const companies = loadCompanies();
    const activeId = loadActiveCompanyId();
    const active = companies.find(c => c.id === activeId) || companies[0] || null;
    if (!active) {
      return { name: BUILD_BRAND.appName, sub: BUILD_BRAND.tagline, logoData: '', animation: 'particles', accentColor: '#1e3a5f' };
    }
    return {
      name: active.nombreComercial || 'EuleFarma',
      sub: active.actividadEconomica || BUILD_BRAND.tagline,
      logoData: logoSrcDeEmpresa(active),
      animation: 'particles',
      accentColor: '#1e3a5f',
    };
  } catch {}
  return { name: BUILD_BRAND.appName, sub: BUILD_BRAND.tagline, logoData: '', animation: 'particles', accentColor: '#1e3a5f' };
}

function saveLoginBrand(brand) {
  try { localStorage.setItem(LOGIN_BRAND_KEY, JSON.stringify(brand)); } catch {}
}

const LOGIN_MODE_META = {
  email: {
    label: 'Correo institucional',
    hint: 'Ingresa con tu correo corporativo.',
    placeholder: 'usuario@empresa.pe',
    autocomplete: 'username',
  },
  username: {
    label: 'Usuario institucional',
    hint: 'Ingresa con tu usuario autorizado.',
    placeholder: 'usuario.corporativo',
    autocomplete: 'username',
  },
  document: {
    label: 'Documento o código',
    hint: 'Usa tu DNI, código interno o número de empleado.',
    placeholder: '12345678',
    autocomplete: 'off',
  },
  sso: {
    label: 'Acceso institucional',
    hint: 'Acceso centralizado de la institución.',
    placeholder: 'usuario@institucion.pe',
    autocomplete: 'username',
  },
};

function resolveInstitutionalLoginSettings(company) {
  let source = company || {};
  if (!source || !Object.keys(source).length) {
    try {
      const companies = JSON.parse(localStorage.getItem(COMPANIES_KEY) || '[]');
      const activeId = localStorage.getItem(ACTIVE_COMPANY_KEY) || '';
      source = companies.find(c => c.id === activeId) || companies[0] || {};
    } catch {
      source = {};
    }
  }
  const config = source.config_json || {};
  const enabled = source.institutional_login_enabled ?? config.institutional_login_enabled ?? false;
  const type = String(source.institutional_login_type ?? config.institutional_login_type ?? 'email') || 'email';
  const meta = LOGIN_MODE_META[type] || LOGIN_MODE_META.email;
  return {
    enabled: !!enabled,
    type,
    label: source.institutional_login_label || config.institutional_login_label || meta.label,
    hint: source.institutional_login_hint || config.institutional_login_hint || meta.hint,
    placeholder: meta.placeholder,
    autocomplete: meta.autocomplete,
  };
}

/* ─── DATOS DETERMINISTAS DE ANIMACIONES ─── */
const ANIM = {
  particles: Array.from({ length: 22 }, (_, i) => ({
    left: `${4 + i * 4.4}%`,
    size: 4 + (i * 7 % 11),
    delay: (i * 0.7) % 6,
    dur: 9 + (i * 1.3) % 9,
  })),
  wind: Array.from({ length: 18 }, (_, i) => ({
    top: `${3 + i * 5.4}%`,
    w: 60 + (i * 37 % 120),
    delay: (i * 0.9) % 7,
    dur: 4 + (i * 1.1) % 5,
    opacity: 0.12 + (i * 0.03) % 0.2,
  })),
  leaves: Array.from({ length: 16 }, (_, i) => ({
    left: `${2 + i * 6.1}%`,
    size: 12 + (i * 5 % 14),
    delay: (i * 0.8) % 7,
    dur: 7 + (i * 1.5) % 8,
    rot: i * 22,
  })),
  lyreWind: Array.from({ length: 10 }, (_, i) => ({
    top: `${8 + i * 9.2}%`,
    w: 90 + (i * 43 % 150),
    delay: (i * 1.1) % 6,
    dur: 6 + (i * 1.3) % 5,
    opacity: 0.10 + (i * 0.04) % 0.16,
  })),
};

const LEAF_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M17 8C8 10 5.9 16.17 3.82 19.72L5.71 21l1-1.5A4.49 4.49 0 008 20c9 0 15-9 9-18-1 2-2 4-4 5 1 1 4 1 4 1z"/></svg>`;

/* ─── PANEL IZQUIERDO CON ANIMACIONES ─── */
function AnimBg({ type, accentColor }) {
  const col = accentColor || '#1e3a5f';
  if (type === 'lyre') {
    // Login market: solo VIENTO SUAVE sobre el cielo lavanda — ráfagas
    // translúcidas que cruzan lento, sin adornos adicionales.
    return (
      <div className="lv-anim-root" aria-hidden="true">
        <style>{`
          @keyframes lv-wind-soft {
            0%   { transform: translateX(-30%) skewX(-8deg); opacity: 0; }
            20%  { opacity: var(--wind-op, .16); }
            80%  { opacity: var(--wind-op, .16); }
            100% { transform: translateX(150%) skewX(-8deg); opacity: 0; }
          }
        `}</style>
        {ANIM.lyreWind.map((w, i) => (
          <div key={`w${i}`} style={{
            position: 'absolute', top: w.top, left: 0, width: w.w * 1.6, height: 2,
            borderRadius: 3, '--wind-op': w.opacity + 0.06,
            background: 'linear-gradient(90deg, transparent, #ffffff, rgba(201,162,75,.45), transparent)',
            filter: 'blur(0.4px)',
            animation: `lv-wind-soft ${w.dur + 2}s ease-in-out ${w.delay}s infinite`,
          }} />
        ))}
      </div>
    );
  }
  if (type === 'heartbeat') {
    return (
      <div className="lv-anim-root" aria-hidden="true" style={{ display: 'flex', alignItems: 'center' }}>
        <style>{`
          @keyframes lv-heartbeat-scroll {
            0%   { transform: translateX(0); }
            100% { transform: translateX(-600px); }
          }
          @keyframes lv-heartbeat-glow {
            0%, 100% { opacity: .5; }
            50%      { opacity: 1; }
          }
        `}</style>
        <svg width="100%" height="140" viewBox="0 0 1200 120" preserveAspectRatio="none" style={{ opacity: .8 }}>
          <g style={{ animation: 'lv-heartbeat-scroll 6s linear infinite' }}>
            {[0, 1].map(rep => (
              <polyline
                key={rep}
                points={`${rep * 600},60 ${60 + rep * 600},60 ${75 + rep * 600},60 ${85 + rep * 600},15 ${95 + rep * 600},105 ${110 + rep * 600},10 ${125 + rep * 600},60 ${600 + rep * 600},60`}
                fill="none"
                stroke={col}
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ animation: 'lv-heartbeat-glow 1.6s ease-in-out infinite' }}
              />
            ))}
          </g>
        </svg>
      </div>
    );
  }
  if (type === 'wind') {
    return (
      <div className="lv-anim-root" aria-hidden="true">
        <style>{`
          @keyframes lv-wind {
            0%   { transform: translateX(-110px); opacity: 0; }
            10%  { opacity: 1; }
            90%  { opacity: 1; }
            100% { transform: translateX(calc(50vw + 120px)); opacity: 0; }
          }
        `}</style>
        {ANIM.wind.map((l, i) => (
          <div key={i} style={{
            position: 'absolute',
            top: l.top,
            left: '-130px',
            width: l.w + 'px',
            height: '2px',
            borderRadius: '99px',
            background: `linear-gradient(90deg, transparent, ${col}55, transparent)`,
            opacity: l.opacity,
            animation: `lv-wind ${l.dur}s ${l.delay}s linear infinite`,
          }} />
        ))}
      </div>
    );
  }
  if (type === 'leaves') {
    return (
      <div className="lv-anim-root" aria-hidden="true">
        <style>{`
          @keyframes lv-leaf {
            0%   { transform: translateY(-40px) rotate(0deg); opacity: 0; }
            10%  { opacity: .85; }
            85%  { opacity: .7; }
            100% { transform: translateY(calc(100vh + 40px)) rotate(360deg); opacity: 0; }
          }
        `}</style>
        {ANIM.leaves.map((l, i) => (
          <div key={i} style={{
            position: 'absolute',
            top: '-40px',
            left: l.left,
            width: l.size + 'px',
            height: l.size + 'px',
            color: col + 'cc',
            animation: `lv-leaf ${l.dur}s ${l.delay}s ease-in-out infinite`,
            animationTimingFunction: 'cubic-bezier(.4,0,.6,1)',
          }} dangerouslySetInnerHTML={{ __html: LEAF_SVG }} />
        ))}
      </div>
    );
  }
  /* default: particles */
  return (
    <div className="lv-anim-root" aria-hidden="true">
      <style>{`
        @keyframes lv-float {
          0%, 100% { transform: translateY(0px) scale(1); opacity: .7; }
          50%       { transform: translateY(-18px) scale(1.15); opacity: 1; }
        }
        @keyframes lv-rise {
          0%   { transform: translateY(0); opacity: 0; }
          10%  { opacity: .8; }
          90%  { opacity: .6; }
          100% { transform: translateY(calc(-100vh - 30px)); opacity: 0; }
        }
      `}</style>
      {ANIM.particles.map((p, i) => (
        <div key={i} style={{
          position: 'absolute',
          bottom: '-10px',
          left: p.left,
          width: p.size + 'px',
          height: p.size + 'px',
          borderRadius: '50%',
          background: col,
          opacity: .5,
          animation: `lv-rise ${p.dur}s ${p.delay}s ease-in infinite`,
        }} />
      ))}
    </div>
  );
}


/* ─── LOGIN VIEW PRINCIPAL ─── */
function LoginView({ onLogin, preloadedCompany = null, onBackToAdmin = null, dark = false }) {
  const isDemoCompany = preloadedCompany?.slug === 'demo';
  const [email, setEmail]       = useState(isDemoCompany ? 'admin@demo.pjgfact.pe' : '');
  const [password, setPassword] = useState(isDemoCompany ? 'PjgFactdemo2026*' : '');
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState('');
  const [showPwd, setShowPwd]   = useState(false);
  const [brand, setBrand] = useState(() => {
    if (preloadedCompany) return applyMarketBrand({
      name: preloadedCompany.nombreComercial || preloadedCompany.nombre_comercial || 'JMD Salud',
      sub: preloadedCompany.actividadEconomica || BUILD_BRAND.tagline,
      logoData: logoSrcDeEmpresa(preloadedCompany),
      bgImage: fondoLoginSrcDeEmpresa(preloadedCompany),
      animation: preloadedCompany.loginAnimation || preloadedCompany.login_animation || 'particles',
      style: preloadedCompany.loginStyle || preloadedCompany.login_style || 'left',
      accentColor: preloadedCompany.accentColor || preloadedCompany.accent_color || '#1e3a5f',
      bgOverlay: (preloadedCompany.loginBgOverlay ?? preloadedCompany.login_bg_overlay) !== false
    });
    return applyMarketBrand(getLoginBrand());
  });

  // Indicador visual de botica preseleccionada
  const isCompanyMode = !!preloadedCompany;
  const institutionalLogin = useMemo(
    () => resolveInstitutionalLoginSettings(preloadedCompany),
    [
      preloadedCompany?.id,
      preloadedCompany?.institutional_login_enabled,
      preloadedCompany?.institutional_login_type,
      preloadedCompany?.institutional_login_label,
      preloadedCompany?.institutional_login_hint,
    ],
  );

  const giro = resolverGiro(preloadedCompany);
  const rawAccent = brand.accentColor || '#1e3a5f';
  // Solo aceptamos hex válido; cualquier valor roto cae al azul por defecto.
  const accentColor = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(rawAccent).trim())
    ? String(rawAccent).trim()
    : '#1e3a5f';

  // Luminancia del acento (0 = negro, 1 = blanco). Si una empresa configuró un
  // acento muy claro (o blanco), el botón "INICIAR SESIÓN" quedaba blanco con
  // texto blanco → invisible. En ese caso oscurecemos el fondo del botón para
  // garantizar contraste con el texto blanco, sin cambiar el resto de la marca.
  const accentLuminance = (() => {
    let h = accentColor.slice(1);
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const r = parseInt(h.slice(0, 2), 16) / 255;
    const g = parseInt(h.slice(2, 4), 16) / 255;
    const b = parseInt(h.slice(4, 6), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  })();
  // Acento seguro para el botón: si es demasiado claro, usamos el azul base.
  const buttonAccent = accentLuminance > 0.72 ? '#1e3a5f' : accentColor;

  // Derivar colores del acento
  const accentDark  = accentColor; // cabecera/botón
  const accentLight = accentColor + '18'; // hover sutil

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      // Hotfix OAuth:
      // No usamos apiFetch para login porque apiFetch puede adjuntar sesión vieja.
      // El backend espera client_id/client_secret + username/password.
      try {
        sessionStorage.removeItem('pjg_oauth_session');
        localStorage.removeItem('access_token');
        localStorage.removeItem('token');
      } catch {}

      const loginEmail = String(email || '').trim().toLowerCase();

      const body = {
        grant_type: 'password',
        client_id: OAUTH_CLIENT_ID || 'pjg-local-client',
        client_secret: OAUTH_CLIENT_SECRET || 'pjg-local-secret',
        username: loginEmail,
        password: String(password || ''),
        scope: '*',
      };

      // API_BASE respeta VITE_API_BASE_URL: en el build market apunta a
      // /market/api (backend-market); antes estaba hardcodeado '/api' y el
      // login del market caía en el backend de farmacia (usuario inexistente).
      const res = await fetch(`${API_BASE}/oauth/token`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(preloadedCompany?.slug ? { 'X-Tenant-Slug': preloadedCompany.slug } : {}),
        },
        body: JSON.stringify(body),
      });

      const ct = res.headers.get('content-type') || '';
      const payload = ct.includes('application/json') ? await res.json() : await res.text();

      if (!res.ok) {
        const msg =
          payload?.error_description ||
          payload?.message ||
          payload?.error ||
          `HTTP ${res.status}`;
        throw new Error(msg);
      }

      const token = payload?.access_token || payload?.token;

      if (!token) {
        throw new Error('Login correcto, pero la API no devolvió access_token.');
      }

      const auth = {
        ...payload,
        access_token: token,
        token,
        token_type: payload?.token_type || 'Bearer',
        user: payload?.user || {
          email: loginEmail,
          name: loginEmail === 'admin@pjg.test' ? 'Administrador' : loginEmail,
        },
        logged_at: new Date().toISOString(),
        // Timestamp absoluto para que apiFetch pueda expirar la sesión de forma
        // proactiva sin esperar un 401 del backend.
        expiresAt: Number.isFinite(Number(payload?.expires_in))
          ? Date.now() + Number(payload.expires_in) * 1000
          : null,
      };

      // Login "genérico" del dominio principal: si la compañía real del
      // usuario no es la que ya se muestra aquí (p.ej. entró con las
      // credenciales de otra botica desde pjgfactsalud.com.pe), lo mandamos
      // a su propio subdominio en vez de dejarlo "logueado" en el dominio
      // equivocado. El token viaja en el fragmento de la URL (no llega al
      // servidor) para que el subdominio destino lo adopte sin pedir
      // contraseña de nuevo.
      // En despliegues por PATH (BASE_URL '/frigorifico/', '/staging/') NO hay
      // subdominio propio: el handoff a un host distinto sacaría al usuario de
      // su path (p.ej. lo mandaría a demo). Se queda en el mismo origen+base.
      const onPathBase = (import.meta.env.BASE_URL || '/') !== '/';
      // Solo se salta al dominio que la empresa DECLARA en companies.domain_alias.
      // Antes, si no declaraba ninguno, se inventaba uno con el slug
      // (`<slug>.pjgfactsalud.com.pe`) dando por hecho que toda empresa tiene su
      // subdominio; es falso: el certificado del EC2 no es comodín (cubre solo
      // boticalima, console, demo y jenkins) y la mayoría de slugs
      // —boticalima2, innomax, boticaate, frigorifico— no tienen ni registro DNS.
      // El usuario acababa expulsado a un host inexistente y sin poder volver,
      // porque el token ya se había ido en el fragmento de esa URL rota.
      // Sin alias declarado la respuesta correcta es quedarse donde entró: el
      // tenant no depende del host, TenantMiddleware resuelve SIEMPRE la empresa
      // del usuario autenticado (paso 0) por encima del X-Tenant-Slug del nginx.
      const targetHost = auth.company?.domainAlias || null;
      // El handoff solo tiene sentido entrando ya desde la familia real de
      // dominios (pjgfactsalud.com.pe): en local/otros hosts de prueba no
      // hay "tu subdominio real" al cual saltar, y hacerlo de todos modos
      // saca al usuario de prueba directo a producción.
      const inProdFamily = window.location.hostname.toLowerCase().endsWith('pjgfactsalud.com.pe');
      if (inProdFamily && !onPathBase && targetHost && targetHost.toLowerCase() !== window.location.host.toLowerCase()) {
        const handoff = encodeURIComponent(JSON.stringify(auth));
        window.location.href = `${window.location.protocol}//${targetHost}/#sso=${handoff}`;
        return;
      }

      setStoredAuth(auth);

      // Ya no se copia el token a `access_token`, `token` ni `user`
      // (auditoría 13-09-2026 · C-06): eran tres claves más que robar con un
      // XSS y el cierre de sesión no borraba ninguna, así que el token de la
      // persona anterior seguía en el navegador compartido de la botica. La
      // sesión vive en una sola clave, `pjg_oauth_session[_offline]`.

      if (auth.company) {
        const updated = {
          ...brand,
          name:        auth.company.nombreComercial || auth.company.nombre_comercial || brand.name,
          // URL del logo, no el base64 (56 kB en localStorage, plan 2.4).
          logoData:    logoUrlParaMarca(auth.company) || brand.logoData,
          accentColor: auth.company.accentColor     || auth.company.accent_color     || brand.accentColor,
        };
        setBrand(applyMarketBrand(updated));
        saveLoginBrand(updated);
      }

      onLogin(auth);
    } catch (err) {
      setError(err?.message || 'Correo o contraseña incorrectos.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <style>{`
        .lv-root {
          display: grid;
          grid-template-columns: minmax(0, 1.45fr) minmax(320px, 480px);
          min-height: 100vh;
          min-height: 100dvh;
          width: 100%;
          max-width: 100%;
          overflow-x: clip;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        }

        /* Estilo "derecha": el formulario queda a la izquierda y la
           ilustración/fondo a la derecha (mismo layout, orden invertido). */
        .lv-root--mirror.lv-root { grid-template-columns: minmax(320px, 480px) minmax(0, 1.45fr); }
        .lv-root--mirror .lv-left  { order: 2; }
        .lv-root--mirror .lv-right { order: 1; }

        /* Estilo "centro": fondo/imagen a pantalla completa con la tarjeta
           del formulario flotando centrada encima. */
        .lv-root--center.lv-root { grid-template-columns: 1fr; position: relative; }
        .lv-root--center .lv-left { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 0; }
        .lv-root--center .lv-left-illus { display: none; }
        .lv-root--center .lv-right {
          position: relative; z-index: 1;
          margin: auto; align-self: center; justify-self: center;
          width: 92%; max-width: 440px;
          border-radius: 20px;
          box-shadow: 0 24px 64px rgba(0,0,0,.35);
        }

        /* ── Panel izquierdo: ilustración + animación ── */
        .lv-left {
          position: relative;
          min-height: 100vh;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 48px 40px;
          background: linear-gradient(145deg, #f0f6ff 0%, #e8f0fe 50%, #dbeafe 100%);
        }
        .lv-left-illus {
          position: relative;
          z-index: 2;
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          gap: 18px;
        }
        .lv-illus-badge {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 6px 18px;
          border-radius: 99px;
          font-size: 12px;
          font-weight: 700;
          letter-spacing: .06em;
          text-transform: uppercase;
          color: #fff;
          margin-bottom: 4px;
        }
        .lv-illus-logo {
          width: 88px;
          height: 88px;
          border-radius: 22px;
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 12px 32px rgba(0,0,0,.18);
          overflow: hidden;
          background: #fff;
          padding: 8px;
        }
        .lv-illus-logo img { width: 100%; height: 100%; object-fit: contain; }
        .lv-illus-name {
          font-size: clamp(22px, 2.4vw, 32px);
          font-weight: 900;
          line-height: 1.1;
          letter-spacing: -.02em;
        }
        .lv-illus-sub {
          font-size: 14px;
          font-weight: 500;
          opacity: .72;
          max-width: 300px;
          line-height: 1.5;
        }
        .lv-illus-pills {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          justify-content: center;
          margin-top: 12px;
        }
        .lv-pill {
          padding: 5px 14px;
          border-radius: 99px;
          font-size: 12px;
          font-weight: 700;
          background: rgba(255,255,255,.65);
          border: 1px solid rgba(255,255,255,.9);
          backdrop-filter: blur(4px);
        }
        .lv-anim-root {
          position: absolute;
          inset: 0;
          pointer-events: none;
          overflow: hidden;
          z-index: 1;
        }

        /* ── Panel derecho: formulario ── */
        .lv-right {
          width: auto;
          min-width: 0;
          min-height: 100vh;
          background: #fff;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: 48px 40px;
          position: relative;
          box-shadow: -8px 0 40px rgba(0,0,0,.07);
        }
        .lv-right-inner {
          width: 100%;
          max-width: 420px;
        }
        .lv-welcome {
          font-size: 13px;
          color: #94a3b8;
          font-weight: 500;
          margin-bottom: 4px;
        }
        .lv-title {
          font-size: clamp(20px, 2vw, 28px);
          font-weight: 900;
          letter-spacing: -.02em;
          color: #1a202c;
          margin: 0 0 6px;
          line-height: 1.15;
        }
        .lv-subtitle {
          font-size: 13px;
          color: #64748b;
          margin: 0 0 18px;
          line-height: 1.45;
        }
        .lv-login-pill {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 7px 12px;
          border-radius: 99px;
          background: var(--lv-accent-light, #1e3a5f12);
          border: 1px solid rgba(30, 58, 95, .14);
          color: var(--lv-accent, #1e3a5f);
          font-size: 11px;
          font-weight: 800;
          letter-spacing: .04em;
          text-transform: uppercase;
          margin-bottom: 12px;
          max-width: 100%;
        }

        /* Campos */
        .lv-field { margin-bottom: 16px; }
        .lv-label {
          display: block;
          font-size: 12px;
          font-weight: 700;
          color: #475569;
          margin-bottom: 6px;
          text-transform: uppercase;
          letter-spacing: .05em;
        }
        .lv-input-wrap {
          position: relative;
          display: flex;
          align-items: center;
        }
        .lv-field-icon {
          position: absolute;
          left: 13px;
          color: #94a3b8;
          width: 16px;
          height: 16px;
          flex-shrink: 0;
          pointer-events: none;
        }
        .lv-input {
          width: 100%;
          padding: 11px 14px 11px 40px;
          border-radius: 10px;
          border: 1.5px solid #e2e8f0;
          font-size: 14px;
          font-weight: 500;
          color: #1a202c;
          background: #f8fafc;
          outline: none;
          transition: border-color .15s, background .15s, box-shadow .15s;
          box-sizing: border-box;
        }
        .lv-input:focus {
          border-color: var(--lv-accent, #1e3a5f);
          background: #fff;
          box-shadow: 0 0 0 3px var(--lv-accent-light, #1e3a5f18);
        }
        .lv-input-pwd { padding-right: 44px; }
        .lv-input-noicon { padding-left: 14px; }
        .lv-eye {
          position: absolute;
          right: 10px;
          background: none;
          border: none;
          cursor: pointer;
          color: #94a3b8;
          display: flex;
          align-items: center;
          padding: 4px;
          border-radius: 6px;
        }
        .lv-eye:hover { color: #475569; }

        /* Error */
        .lv-error {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 10px 14px;
          border-radius: 10px;
          background: #fff1f2;
          border: 1.5px solid #fecaca;
          color: #b91c1c;
          font-size: 13px;
          font-weight: 600;
          margin-bottom: 14px;
        }

        /* Botón principal */
        .lv-btn {
          width: 100%;
          padding: 13px 20px;
          border-radius: 12px;
          border: none;
          color: #fff;
          font-size: 15px;
          font-weight: 800;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          letter-spacing: .01em;
          transition: opacity .15s, transform .1s;
          margin-top: 6px;
        }
        .lv-btn:hover:not(:disabled) { opacity: .92; transform: translateY(-1px); }
        .lv-btn:active:not(:disabled) { transform: translateY(0); }
        .lv-btn:disabled { opacity: .65; cursor: not-allowed; }
        .lv-spinner {
          width: 18px; height: 18px;
          border: 2px solid rgba(255,255,255,.35);
          border-top-color: #fff;
          border-radius: 50%;
          animation: lv-spin .7s linear infinite;
        }
        @keyframes lv-spin { to { transform: rotate(360deg); } }

        /* Acceso rápido (demo users) */
        .lv-users { margin-top: 22px; }
        .lv-users-sep {
          display: flex;
          align-items: center;
          gap: 10px;
          margin-bottom: 12px;
        }
        .lv-users-sep::before, .lv-users-sep::after {
          content: ''; flex: 1; height: 1px; background: #e2e8f0;
        }
        .lv-users-label { font-size: 11px; font-weight: 700; color: #94a3b8; text-transform: uppercase; letter-spacing: .06em; white-space: nowrap; }
        .lv-users-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
        .lv-user-chip {
          display: flex; align-items: flex-start; gap: 10px;
          padding: 10px 12px; border-radius: 12px;
          border: 1.5px solid #e2e8f0; background: #f8fafc;
          cursor: pointer; text-align: left; transition: all .15s;
          min-width: 0;
        }
        .lv-user-chip:hover { border-color: var(--lv-accent, #1e3a5f); background: var(--lv-accent-light, #1e3a5f12); }
        .lv-user-avatar {
          width: 32px; height: 32px; border-radius: 10px;
          display: flex; align-items: center; justify-content: center;
          font-size: 13px; font-weight: 800; color: #fff; flex-shrink: 0;
          margin-top: 1px;
        }
        .lv-user-info { display: flex; flex-direction: column; overflow: hidden; min-width: 0; }
        .lv-user-role { font-size: 11px; font-weight: 800; color: #1a202c; line-height: 1.2; }
        .lv-user-email { font-size: 10px; color: #64748b; overflow-wrap: anywhere; line-height: 1.3; }

        /* Footer note + botón de customizar */
        .lv-footer { margin-top: 24px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
        .lv-footer-note { font-size: 11px; color: #cbd5e1; }
        .lv-customize-btn {
          font-size: 11px; color: #94a3b8; background: none; border: none; cursor: pointer;
          display: flex; align-items: center; gap: 4px; padding: 4px 8px; border-radius: 6px;
          transition: all .15s;
        }
        .lv-customize-btn:hover { background: #f1f5f9; color: #475569; }

        /* Responsive */
        @media (max-width: 1040px) {
          .lv-root { grid-template-columns: minmax(0, 1fr) minmax(320px, 420px); }
        }
        @media (max-width: 860px) {
          .lv-root { grid-template-columns: 1fr; }
          .lv-left { min-height: 34vh; }
          .lv-right { min-height: auto; }
        }
        @media (max-width: 760px) {
          .lv-left { display: none; }
          .lv-right { width: 100%; min-width: unset; box-shadow: none; padding: 32px 20px; }
          .lv-right-inner { max-width: 100%; }
        }
      `}</style>

      {/* Variante oscura — login "genérico" del dominio principal, a tono
          con la landing (fondo casi negro, superficies translúcidas). No
          toca .lv-root/.lv-left/etc. directamente: solo aplica bajo
          .lv-root--dark, así que el login normal de cada botica (subdominio
          propio) no se ve afectado. */}
      {(dark && !IS_MARKET_LOGIN && !IS_FRIGO) ? (
        <style>{`
          .lv-root--dark .lv-left {
            background: radial-gradient(circle at 50% 20%, #0d1b33 0%, #050608 65%);
          }
          .lv-root--dark .lv-illus-logo { background: rgba(255,255,255,.06); }
          .lv-root--dark .lv-illus-name { color: #f5f6f8; }
          .lv-root--dark .lv-illus-sub { color: #ffffffbb; }
          .lv-root--dark .lv-pill { background: rgba(255,255,255,.08); border-color: rgba(255,255,255,.14); color: #f5f6f8; }
          .lv-root--dark .lv-right { background: #050608; box-shadow: -8px 0 40px rgba(0,0,0,.35); }
          .lv-root--dark .lv-welcome { color: #ffffff66; }
          .lv-root--dark .lv-title { color: #f5f6f8; }
          .lv-root--dark .lv-subtitle { color: #ffffff88; }
          .lv-root--dark .lv-label { color: #ffffff99; }
          .lv-root--dark .lv-input {
            background: rgba(255,255,255,.04);
            border-color: rgba(255,255,255,.12);
            color: #f5f6f8;
          }
          .lv-root--dark .lv-input:focus { background: rgba(255,255,255,.07); }
          .lv-root--dark .lv-field-icon,
          .lv-root--dark .lv-eye { color: #ffffff66; }
          .lv-root--dark .lv-eye:hover { color: #f5f6f8; }
          .lv-root--dark .lv-users-sep::before,
          .lv-root--dark .lv-users-sep::after { background: rgba(255,255,255,.12); }
          .lv-root--dark .lv-users-label { color: #ffffff66; }
          .lv-root--dark .lv-user-chip { background: rgba(255,255,255,.04); border-color: rgba(255,255,255,.12); }
          .lv-root--dark .lv-user-chip:hover { background: rgba(255,255,255,.07); }
          .lv-root--dark .lv-user-role { color: #f5f6f8; }
          .lv-root--dark .lv-user-email { color: #ffffff77; }
          .lv-root--dark .lv-footer-note { color: #ffffff55; }
          .lv-root--dark .lv-customize-btn { color: #ffffff77; }
          .lv-root--dark .lv-customize-btn:hover { background: rgba(255,255,255,.08); color: #f5f6f8; }
        `}</style>
      ) : null}

      {/* Tema del login MARKET — claro, lavanda y dorado (jamás oscuro).
          Solo aplica bajo .lv-root--market: los logins de farmacia no
          cambian en absoluto. */}
      {IS_MARKET_LOGIN ? (
        <style>{`
          .lv-root--market .lv-left {
            background:
              radial-gradient(circle at 78% 12%, #fdf3dd 0%, transparent 34%),
              radial-gradient(circle at 18% 85%, #d9cdf5 0%, transparent 45%),
              linear-gradient(168deg, #f4effc 0%, #e4dbf7 46%, #c9bbee 100%);
          }
          .lv-root--market .lv-illus-logo {
            background: rgba(255,255,255,.85);
            box-shadow: 0 14px 36px rgba(122,104,201,.28) !important;
          }
          .lv-root--market .lv-illus-name { color: #5d4aa8 !important; }
          .lv-root--market .lv-illus-sub { color: #7a68c9cc !important; }
          .lv-root--market .lv-pill {
            background: rgba(255,255,255,.72);
            border-color: #c9a24b66;
            color: #6b57bd !important;
            box-shadow: 0 4px 14px rgba(201,162,75,.16);
          }
          .lv-root--market .lv-right {
            background: linear-gradient(180deg, #fffdfa 0%, #f7f4fd 100%);
            box-shadow: -8px 0 40px rgba(122,104,201,.12);
          }
          .lv-root--market .lv-welcome { color: #c9a24b; letter-spacing: .14em; }
          .lv-root--market .lv-title { color: #4a3a8c; }
          .lv-root--market .lv-subtitle { color: #7a68c9aa; }
          .lv-root--market .lv-label { color: #6b57bd; }
          .lv-root--market .lv-input {
            background: #ffffff;
            border-color: #d9cdf5;
            color: #3d3170;
          }
          .lv-root--market .lv-input:focus {
            border-color: #c9a24b;
            box-shadow: 0 0 0 3px rgba(201,162,75,.18);
          }
          .lv-root--market .lv-field-icon, .lv-root--market .lv-eye { color: #9d8bdd; }
          .lv-root--market .lv-footer-note { color: #9d8bdd99; }
        `}</style>
      ) : null}

      {/* CSS variables dinámicas según acento */}
      <style>{`:root { --lv-accent: ${accentDark}; --lv-accent-light: ${accentDark}18; }`}</style>

      <div className={[
        'lv-root',
        (dark && !IS_MARKET_LOGIN && !IS_FRIGO) ? 'lv-root--dark' : '',
        IS_MARKET_LOGIN ? 'lv-root--market' : '',
        brand.style === 'right' ? 'lv-root--mirror' : '',
        brand.style === 'center' ? 'lv-root--center' : '',
      ].filter(Boolean).join(' ')}>

        {/* ── PANEL IZQUIERDO ── */}
        <div
          className="lv-left"
          style={brand.bgImage ? {
            // Si bgOverlay está desactivado, se muestra la imagen tal cual, sin
            // el filtro de color de acento encima. Con overlay activo (default)
            // se mantiene el degradado para legibilidad del logo/texto.
            backgroundImage: brand.bgOverlay === false
              ? `url(${brand.bgImage})`
              : `linear-gradient(180deg, ${accentColor}cc, ${accentColor}ee), url(${brand.bgImage})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
          } : undefined}
        >
          {!brand.bgImage && <AnimBg type={brand.animation || 'particles'} accentColor={accentColor} />}

          <div
            className="lv-left-illus"
            style={brand.bgImage ? {
              // Recuadro de contraste: cuando hay imagen de fondo (sobre todo
              // sin overlay de color), el texto blanco necesita un fondo oscuro
              // translúcido detrás para poder leerse sobre cualquier imagen.
              background: 'rgba(15,23,42,0.42)',
              backdropFilter: 'blur(6px)',
              WebkitBackdropFilter: 'blur(6px)',
              borderRadius: 22,
              padding: '30px 28px',
              boxShadow: '0 18px 48px rgba(0,0,0,.28)',
            } : undefined}
          >
            {/* Badge empresa — pastilla blanca con letra negra para máxima
                legibilidad sobre cualquier fondo/imagen */}
            <div className="lv-illus-badge" style={{ background: 'rgba(255,255,255,0.94)', color: '#111', textShadow: 'none' }}>
              {IS_MARKET_LOGIN ? (
                <span style={{ fontSize: 13, lineHeight: 1 }}>🛒</span>
              ) : (
                <svg width="13" height="13" viewBox="0 0 26 26" fill={accentColor}>
                  <rect x="10" y="1" width="6" height="24" rx="3"/>
                  <rect x="1" y="10" width="24" height="6" rx="3"/>
                </svg>
              )}
              {BUILD_BRAND.loginEyebrow || giro.eyebrow}
            </div>

            {/* Logo */}
            <div className="lv-illus-logo" style={{ boxShadow: `0 12px 32px ${accentColor}44` }}>
              {brand.logoData ? (
                <img src={brand.logoData} alt="Logo empresa" />
              ) : giro.emoji ? (
                <span style={{ fontSize: 40, filter: 'drop-shadow(0 4px 10px rgba(0,0,0,.25))' }} role="img" aria-label={giro.nombre}>{giro.emoji}</span>
              ) : (
                <svg width="52" height="52" viewBox="0 0 26 26" fill="none">
                  <rect x="10" y="1" width="6" height="24" rx="3" fill={accentColor}/>
                  <rect x="1" y="10" width="24" height="6" rx="3" fill={accentColor}/>
                </svg>
              )}
            </div>

            {/* Nombre */}
            <div className="lv-illus-name" style={{ color: brand.bgImage ? '#ffffff' : accentColor }}>{brand.name || 'EuleFarma'}</div>
            <div className="lv-illus-sub" style={{ color: brand.bgImage ? 'rgba(255,255,255,0.88)' : accentColor + 'bb' }}>{brand.sub || BUILD_BRAND.tagline}</div>

            {/* Pills de características */}
            <div className="lv-illus-pills">
              {(BUILD_BRAND.loginBadges || giro.badges).map(t => (
                <span key={t} className="lv-pill" style={{ color: accentColor }}>{t}</span>
              ))}
            </div>
          </div>
        </div>

        {/* ── PANEL DERECHO: FORMULARIO ── */}
        <div className="lv-right">
          {/* Botón Atrás — esquina superior izquierda de la pantalla (solo
              cuando se llega desde el panel de admin) */}
          {onBackToAdmin && (
            <button
              type="button"
              onClick={onBackToAdmin}
              style={{
                position: 'fixed',
                top: 16,
                left: 16,
                zIndex: 20,
                padding: '8px 14px',
                background: 'rgba(255,255,255,0.92)',
                border: '1px solid rgba(15,45,85,0.2)',
                borderRadius: 8,
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 600,
                color: '#0f2d55',
                boxShadow: '0 4px 14px rgba(0,0,0,.18)',
                transition: 'all .2s'
              }}
              onMouseOver={(e) => { e.currentTarget.style.background = '#fff'; }}
              onMouseOut={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.92)'; }}
              title="Volver al panel de administración"
            >
              ← Atrás
            </button>
          )}

          <div className="lv-right-inner">
            {institutionalLogin.enabled && (
              <div className="lv-login-pill">
                {institutionalLogin.label}
              </div>
            )}
            <p className="lv-welcome">Bienvenido a</p>
            <h1 className="lv-title">{brand.name || 'EuleFarma'}</h1>
            <p className="lv-subtitle">
              {institutionalLogin.enabled
                ? institutionalLogin.hint
                : (isCompanyMode ? (BUILD_BRAND.loginSubtitle || (IS_FRIGO ? 'Ingresa con un usuario de tu empresa' : IS_MARKET_LOGIN ? 'Ingresa con tu usuario del minimarket' : 'Ingresa con un usuario de esta botica')) : 'Ingresa a tu cuenta para continuar')}
            </p>

            <form onSubmit={submit}>
              {/* Email */}
              <div className="lv-field">
                <label className="lv-label">{institutionalLogin.enabled ? institutionalLogin.label : 'Correo electrónico'}</label>
                <div className="lv-input-wrap">
                  <input
                    className="lv-input lv-input-noicon"
                    type="text"   /* nunca 'email': hay usuarios sin @ (el navegador exigía el arroba) */
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    autoComplete={institutionalLogin.autocomplete}
                    inputMode={institutionalLogin.type === 'document' ? 'numeric' : 'text'}
                    placeholder={institutionalLogin.enabled ? institutionalLogin.placeholder : 'usuario@empresa.pe'}
                  />
                </div>
              </div>

              {/* Contraseña */}
              <div className="lv-field">
                <label className="lv-label">Contraseña</label>
                <div className="lv-input-wrap">
                  <input
                    className="lv-input lv-input-pwd lv-input-noicon"
                    type={showPwd ? 'text' : 'password'}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    autoComplete="current-password"
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    className="lv-eye"
                    onClick={() => setShowPwd(v => !v)}
                    aria-label={showPwd ? 'Ocultar' : 'Mostrar'}
                  >
                    {showPwd ? (
                      <svg viewBox="0 0 20 20" fill="currentColor" width="17" height="17">
                        <path fillRule="evenodd" d="M3.707 2.293a1 1 0 00-1.414 1.414l14 14a1 1 0 001.414-1.414l-1.473-1.473A10.014 10.014 0 0019.542 10C18.268 5.943 14.478 3 10 3a9.958 9.958 0 00-4.512 1.074l-1.78-1.781zm4.261 4.26l1.514 1.515a2.003 2.003 0 012.45 2.45l1.514 1.514a4 4 0 00-5.478-5.478z" clipRule="evenodd"/>
                        <path d="M12.454 16.697L9.75 13.992a4 4 0 01-3.742-3.741L2.335 6.578A9.98 9.98 0 00.458 10c1.274 4.057 5.065 7 9.542 7 .847 0 1.669-.105 2.454-.303z"/>
                      </svg>
                    ) : (
                      <svg viewBox="0 0 20 20" fill="currentColor" width="17" height="17">
                        <path d="M10 12a2 2 0 100-4 2 2 0 000 4z"/>
                        <path fillRule="evenodd" d="M.458 10C1.732 5.943 5.522 3 10 3s8.268 2.943 9.542 7c-1.274 4.057-5.064 7-9.542 7S1.732 14.057.458 10zM14 10a4 4 0 11-8 0 4 4 0 018 0z" clipRule="evenodd"/>
                      </svg>
                    )}
                  </button>
                </div>
              </div>

              {error && (
                <div className="lv-error">
                  <svg viewBox="0 0 20 20" fill="currentColor" width="15" height="15" style={{ flexShrink: 0 }}>
                    <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd"/>
                  </svg>
                  {error}
                </div>
              )}

              <button
                type="submit"
                className="lv-btn"
                disabled={loading}
                style={{ background: `linear-gradient(135deg, ${buttonAccent}, ${buttonAccent}cc)`, color: '#fff' }}
              >
                {loading ? (
                  <span className="lv-spinner" />
                ) : (
                  <>
                    <span>INICIAR SESIÓN</span>
                    <svg viewBox="0 0 20 20" fill="currentColor" width="17" height="17">
                      <path fillRule="evenodd" d="M10.293 3.293a1 1 0 011.414 0l6 6a1 1 0 010 1.414l-6 6a1 1 0 01-1.414-1.414L14.586 11H3a1 1 0 110-2h11.586l-4.293-4.293a1 1 0 010-1.414z" clipRule="evenodd"/>
                    </svg>
                  </>
                )}
              </button>
            </form>

            {/* Footer */}
            <div className="lv-footer">
              <span className="lv-footer-note">🔒 Acceso seguro · Datos protegidos</span>
              {onBackToAdmin && (
                <button className="lv-customize-btn" onClick={onBackToAdmin}>
                  ← Panel admin
                </button>
              )}
            </div>
            <div style={{ textAlign:'center', fontSize:11, color:'#94a3b8', marginTop:10 }}>
              © {new Date().getFullYear()} PJG SYSTEM S.A.C. — Todos los derechos reservados.
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

export { LoginView };
