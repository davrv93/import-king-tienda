import '../styles/vistas/public-cpe-search.css';
import * as Shared from '../core/shared.jsx';
import { logoSrcDeEmpresa } from '../core/logoEmpresa.js';

const { React, useEffect, useMemo, useState, Badge, Button, money, fmtDate, apiFetch } = Shared;

const fileTone = (available) => (available ? 'success' : 'warning');
const statusTone = (status, accepted) => accepted ? 'success' : ['rechazado', 'error_envio', 'anulado'].includes(status) ? 'danger' : 'warning';
const statusLabel = (status, accepted) => accepted ? 'ACEPTADO SUNAT' : (status || 'PENDIENTE').replace(/_/g, ' ').toUpperCase();
const sampleId = 'B001-000005';
const captchaChars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const documentTypes = [
  { value: 'boleta', label: 'Boleta' },
  { value: 'factura', label: 'Factura' },
  { value: 'nota_credito', label: 'Nota de credito' },
  { value: 'nota_debito', label: 'Nota de debito' },
  { value: 'guia_remision', label: 'Guia de remision' },
];

function createCaptcha(length = 5) {
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += captchaChars[Math.floor(Math.random() * captchaChars.length)];
  }
  return code;
}

function normalizeIdentifier(value) {
  return String(value || '').trim().replace(/\s+/g, '').toUpperCase();
}

function parseAmount(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const normalized = raw.replace(/[^\d.,-]/g, '').replace(',', '.');
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : null;
}

function compareAmount(left, right) {
  if (left === null || right === null) return null;
  return Math.abs(Number(left) - Number(right)) < 0.01;
}

function compareDate(left, right) {
  if (!left || !right) return null;
  return String(left).slice(0, 10) === String(right).slice(0, 10);
}

export function PublicCpeSearchView() {
  const initial = useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get('q') || '';
    } catch {
      return '';
    }
  }, []);

  const [company, setCompany] = useState(null);
  const [companyError, setCompanyError] = useState('');
  const [query, setQuery] = useState(initial);
  const [documentType, setDocumentType] = useState('boleta');
  const [saleNumber, setSaleNumber] = useState('');
  const [issueDate, setIssueDate] = useState('');
  const [totalAmount, setTotalAmount] = useState('');
  const [captchaCode, setCaptchaCode] = useState(() => createCaptcha());
  const [captchaInput, setCaptchaInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const payload = await apiFetch('/public/company');
        if (!cancelled) setCompany(payload);
      } catch (err) {
        if (!cancelled) setCompanyError(err?.message || 'No se pudo cargar la marca pública.');
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const refreshCaptcha = () => {
    setCaptchaCode(createCaptcha());
    setCaptchaInput('');
  };

  const search = async (value = query, skipCaptcha = false) => {
    const identifier = normalizeIdentifier(value || saleNumber);
    if (!identifier) {
      setError('Ingresa el folio o serie-correlativo del comprobante.');
      return;
    }
    if (!skipCaptcha && String(captchaInput || '').trim().toUpperCase() !== captchaCode) {
      setError('El codigo de seguridad no coincide.');
      refreshCaptcha();
      return;
    }

    setLoading(true);
    setError('');
    setResult(null);
    try {
      // El prefijo del /cpe/ se deriva del MISMO VITE_API_BASE_URL que usa la
      // app (/emanuelpharma/api → /emanuelpharma/cpe), para que en las
      // instancias por path la búsqueda pegue a SU backend y no al genérico.
      const cpeBase = String(import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/api\/?$/, '') + '/cpe';
      const res = await fetch(`${cpeBase}/search.json?q=${encodeURIComponent(identifier)}`, {
        headers: { Accept: 'application/json' },
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.message || `HTTP ${res.status}`);
      setResult(payload);
      setQuery(identifier);
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('q', identifier);
        window.history.replaceState(null, '', url.toString());
      } catch {}
      refreshCaptcha();
    } catch (err) {
      setError(err.message || 'No se pudo consultar el comprobante.');
      refreshCaptcha();
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initial) {
      setQuery(initial);
      setSaleNumber(initial);
      setCaptchaInput(captchaCode);
      search(initial, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const docs = Array.isArray(result?.documents) ? result.documents : [];
  const primaryDoc = docs[0] || null;
  const enteredAmount = parseAmount(totalAmount);
  const matchedAmount = primaryDoc ? compareAmount(enteredAmount, primaryDoc.total) : null;
  const matchedDate = primaryDoc ? compareDate(issueDate, primaryDoc.created_at) : null;
  const brandName = company?.nombreComercial || company?.razonSocial || 'Botica Lima';
  const brandRuc = company?.ruc ? `RUC ${company.ruc}` : 'Validacion publica SUNAT';
  const brandLogo = logoSrcDeEmpresa(company);

  return (
    <main className="public-cpe-page">
      <section className="public-cpe-hero">
        <div className="public-cpe-hero-copy">
          <span className="public-cpe-eyebrow">Consulta publica CPE</span>
          <h1>Validacion de documentos emitidos</h1>
          <p>
            Usa el folio o serie-correlativo para buscar la version online del comprobante.
            Los demas campos sirven para contrastar la informacion que SUNAT solicita.
          </p>
          {companyError ? <p className="public-cpe-note">{companyError}</p> : null}
        </div>

        <div className="public-cpe-brand">
          {brandLogo ? (
            <img src={brandLogo} alt={`Logo de ${brandName}`} />
          ) : (
            <div className="public-cpe-brand-mark">{(brandName || 'BL').slice(0, 2).toUpperCase()}</div>
          )}
          <div>
            <strong>{brandName}</strong>
            <span>{brandRuc}</span>
          </div>
        </div>
      </section>

      <section className="public-cpe-card search-card">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            search();
          }}
        >
          <div className="public-cpe-form-grid">
            <label>
              <span>Tipo de documento</span>
              <select value={documentType} onChange={(e) => setDocumentType(e.target.value)}>
                {documentTypes.map((item) => (
                  <option key={item.value} value={item.value}>{item.label}</option>
                ))}
              </select>
            </label>

            <label>
              <span>Folio</span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Ej. ${sampleId}`}
                autoFocus
              />
            </label>

            <label>
              <span>Numero de venta</span>
              <input
                value={saleNumber}
                onChange={(e) => setSaleNumber(e.target.value)}
                placeholder="Numero de venta"
              />
            </label>

            <label>
              <span>Fecha de emision</span>
              <input
                type="date"
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
              />
            </label>

            <label>
              <span>Monto total</span>
              <input
                value={totalAmount}
                onChange={(e) => setTotalAmount(e.target.value)}
                placeholder="Monto total"
                inputMode="decimal"
              />
            </label>

            <label>
              <span>Capcha</span>
              <div className="public-cpe-captcha-row">
                <input
                  value={captchaInput}
                  onChange={(e) => setCaptchaInput(e.target.value)}
                  placeholder="Codigo de seguridad"
                />
                <button type="button" className="public-cpe-captcha-box" onClick={refreshCaptcha} aria-label="Refrescar captcha">
                  {captchaCode}
                </button>
              </div>
            </label>
          </div>

          <div className="public-cpe-actions-row">
            <p className="public-cpe-help">
              Formato sugerido para el folio: <b>B001-000005</b> o <b>20612655392-03-B001-5</b>.
            </p>
            <Button variant="primary" disabled={loading}>{loading ? 'Consultando...' : 'Consultar'}</Button>
          </div>
        </form>

        {error ? <div className="public-cpe-alert danger">{error}</div> : null}
        {result && !docs.length ? <div className="public-cpe-alert warning">{result.message || 'No se encontro el documento.'}</div> : null}
      </section>

      {primaryDoc ? (
        <section className="public-cpe-card public-cpe-compare">
          <div>
            <span>Folio consultado</span>
            <strong>{query || saleNumber || '-'}</strong>
          </div>
          <div>
            <span>Fecha ingresada</span>
            <strong>{issueDate || '-'}</strong>
            <small>{matchedDate === null ? 'Sin contraste' : matchedDate ? 'Coincide' : 'No coincide'}</small>
          </div>
          <div>
            <span>Monto ingresado</span>
            <strong>{totalAmount || '-'}</strong>
            <small>{matchedAmount === null ? 'Sin contraste' : matchedAmount ? 'Coincide' : 'No coincide'}</small>
          </div>
          <div>
            <span>Estado</span>
            <strong>{statusLabel(primaryDoc.sunat_status, primaryDoc.accepted)}</strong>
            <small>{primaryDoc.latest_response?.message || 'Documento encontrado'}</small>
          </div>
        </section>
      ) : null}

      {docs.map((doc) => (
        <section className="public-cpe-card result-card" key={`${doc.source}:${doc.id}`}>
          <header className="public-cpe-result-head">
            <div>
              <h2>{doc.sunat_label} {doc.document_number}</h2>
              <p>{doc.customer_name || 'Cliente varios'} · {doc.customer_document || 'Sin documento'} · {fmtDate(doc.created_at)}</p>
            </div>
            <Badge type={statusTone(doc.sunat_status, doc.accepted)}>{statusLabel(doc.sunat_status, doc.accepted)}</Badge>
          </header>

          <div className="public-cpe-summary">
            <div><span>Tipo</span><strong>{doc.sunat_code} · {doc.sunat_label}</strong></div>
            <div><span>Base</span><strong>{money(doc.base)}</strong></div>
            <div><span>IGV</span><strong>{money(doc.igv)}</strong></div>
            <div><span>Total</span><strong>{money(doc.total)}</strong></div>
          </div>

          {doc.latest_response?.message ? <div className="public-cpe-alert success">{doc.latest_response.message}</div> : null}

          <div className="public-cpe-url-box">
            <div>
              <strong>Version online del comprobante</strong>
              <p>{doc.public_url}</p>
            </div>
            <div className="public-cpe-actions mini">
              <Button size="sm" onClick={() => navigator.clipboard?.writeText(doc.public_url)}>Copiar</Button>
              <Button size="sm" onClick={() => window.open(doc.public_url, '_blank', 'noopener,noreferrer')}>Ver documento online</Button>
            </div>
          </div>

          <div className="public-cpe-files">
            {(doc.files || []).map((file) => (
              <a
                key={file.type}
                className={`public-file-btn ${file.available ? '' : 'disabled'}`}
                href={file.available ? file.url : undefined}
                target="_blank"
                rel="noopener noreferrer"
                aria-disabled={!file.available}
              >
                <span>{file.label}</span>
                <Badge type={fileTone(file.available)}>{file.available ? 'Disponible' : 'Pendiente'}</Badge>
              </a>
            ))}
            <a className="public-file-btn" href={doc.status_json_url} target="_blank" rel="noopener noreferrer">
              <span>JSON tecnico</span>
              <Badge type="info">Ver</Badge>
            </a>
          </div>
        </section>
      ))}

      <footer className="public-cpe-footer">
        <p>
          Esta pagina es publica y usa enlaces protegidos por token para descargar archivos del comprobante.
          Si el XML o CDR aparecen pendientes, el documento todavia no tiene respuesta CDR disponible en el sistema.
        </p>
        <p className="public-cpe-copyright">
          © {new Date().getFullYear()} PJG SYSTEM S.A.C. — Todos los derechos reservados.
        </p>
      </footer>
    </main>
  );
}
