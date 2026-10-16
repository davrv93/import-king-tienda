import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, Badge, Button } from '../core/shared.jsx';

/**
 * Centro del bot de WhatsApp: vincular el número, ver quién ha escrito y
 * seguir la conversación hasta el ticket.
 *
 * POR QUÉ ESTAS TRES COSAS JUNTAS. Son los tres momentos de un mismo hilo y
 * hoy vivían separados: el número se vinculaba en Configuración, los mensajes
 * no se veían en ninguna parte y los tickets estaban en Incidencias. Cuando un
 * cliente llama diciendo «les escribí ayer», quien atiende necesita las tres a
 * la vez — y si tiene que saltar entre pantallas, no lo hace.
 *
 * EL BUZÓN ES LA PARTE QUE FALTABA. El panel enseña los tickets, o sea lo que
 * el bot llegó a formalizar. Pero quien pregunta un precio, quien manda una
 * foto y se va, o quien abandona a mitad del menú, no deja ticket: hasta ahora
 * esas conversaciones desaparecían.
 *
 * EL QR SE REFRESCA SOLO. WhatsApp lo rota cada 40-60 segundos: uno cacheado
 * se enseña muerto y quien escanea cree que el sistema está roto.
 */

const PASO_QR = 12000;   // sondeo mientras se espera el escaneo

export default function InnomaxDemoView({ toast: toastProp }) {
  // El aviso llega por prop, como en el resto de vistas: useToast() aquí
  // crearía una lista propia que ningún contenedor pinta, y los mensajes
  // se perderían en silencio.
  const toast = toastProp || (() => {});

  const [canal, setCanal] = useState(null);
  const [numero, setNumero] = useState('');
  const [cargandoCanal, setCargandoCanal] = useState(true);
  const [vinculando, setVinculando] = useState(false);

  const [buzon, setBuzon] = useState(null);
  const [soloHoy, setSoloHoy] = useState(false);
  const [busca, setBusca] = useState('');
  const [cargandoBuzon, setCargandoBuzon] = useState(true);
  const [error, setError] = useState('');

  const sondeo = useRef(null);
  const huella = useRef(null);

  // ── Canal ───────────────────────────────────────────────────────────────
  const verCanal = useCallback(async (silencioso) => {
    try {
      const r = await apiFetch('/avisos/vinculacion');
      setCanal(r);
      // La huella evita repintar el mismo QR: son ~20 KB de base64 y el
      // parpadeo hace pensar que la imagen se está rompiendo.
      if (r?.qr && r.qr !== huella.current) huella.current = r.qr;
      if (r?.estado === 'open' && sondeo.current) {
        clearInterval(sondeo.current); sondeo.current = null;
      }
    } catch (e) {
      if (!silencioso) setError(e.message || 'No se pudo leer el estado del canal.');
    } finally {
      setCargandoCanal(false);
    }
  }, []);

  const vincular = async () => {
    const n = numero.replace(/\D/g, '');
    if (!n) { toast('Escribe el celular con el que vas a escanear.', 'warn'); return; }
    setVinculando(true);
    try {
      const r = await apiFetch('/avisos/vinculacion/crear', {
        method: 'POST', body: JSON.stringify({ numero: n }),
      });
      setCanal(r);
      huella.current = null;
      toast('Escanea el código con ese celular.', 'ok');
      if (r?.estado !== 'open') {
        clearInterval(sondeo.current);
        sondeo.current = setInterval(() => verCanal(true), PASO_QR);
      }
    } catch (e) {
      toast(e.message || 'No se pudo crear la vinculación.', 'error');
    } finally {
      setVinculando(false);
    }
  };

  const desvincular = async () => {
    try {
      setCanal(await apiFetch('/avisos/vinculacion/desvincular', { method: 'POST' }));
      toast('Número desvinculado.', 'ok');
    } catch (e) {
      toast(e.message || 'No se pudo desvincular.', 'error');
    }
  };

  // ── Buzón ───────────────────────────────────────────────────────────────
  const verBuzon = useCallback(async () => {
    setCargandoBuzon(true);
    try {
      const qs = new URLSearchParams();
      if (soloHoy) qs.set('solo_hoy', '1');
      if (busca.trim()) qs.set('numero', busca.trim());
      setBuzon(await apiFetch(`/innomax/buzon${qs.toString() ? `?${qs}` : ''}`));
      setError('');
    } catch (e) {
      setError(e.message || 'No se pudo leer el buzón.');
      setBuzon(null);
    } finally {
      setCargandoBuzon(false);
    }
  }, [soloHoy, busca]);

  useEffect(() => { verCanal(false); }, [verCanal]);
  useEffect(() => { verBuzon(); }, [verBuzon]);
  useEffect(() => () => { if (sondeo.current) clearInterval(sondeo.current); }, []);

  const conectado = canal?.estado === 'open';

  return (
    <>
      {/* ── Vinculación ──────────────────────────────────────────────── */}
      <section className="panel span-12">
        <header style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', marginBottom: 14 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>Bot de WhatsApp</h2>
            <p style={{ margin: '4px 0 0', fontSize: 13.5, color: 'var(--muted,#6b7a8d)', maxWidth: '76ch' }}>
              El número por el que tus clientes reportan incidencias. El bot les responde,
              arma el ticket y te lo deja en Incidencias.
            </p>
          </div>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 13, fontWeight: 600 }}>
            <i style={{
              width: 9, height: 9, borderRadius: '50%',
              background: conectado ? '#00a651' : '#e0a109', display: 'inline-block',
            }} />
            {cargandoCanal ? 'comprobando…'
              : conectado ? `Conectado${canal?.numero ? ` · ${canal.numero}` : ''}`
              : ({ inexistente: 'Sin vincular', connecting: 'Esperando escaneo',
                   close: 'Desconectado' }[canal?.estado] || canal?.estado || 'Sin comprobar')}
          </span>
        </header>

        {!conectado && (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 240px', gap: 22, alignItems: 'start' }}>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '.7px', textTransform: 'uppercase', color: 'var(--muted,#8494a8)', marginBottom: 5 }}>
                Celular con el que vas a escanear
              </label>
              <input
                value={numero}
                onChange={(e) => setNumero(e.target.value)}
                placeholder="51987654321"
                inputMode="tel"
                maxLength={15}
                style={{ width: '100%', maxWidth: 300, padding: '9px 12px', fontSize: 14.5, borderRadius: 9, border: '1px solid var(--border,#d8dfe9)' }}
              />
              <p style={{ margin: '7px 0 12px', fontSize: 12.5, color: 'var(--muted,#6b7a8d)', maxWidth: '64ch' }}>
                Hace falta desde el inicio: WhatsApp solo entrega el <strong>código de 8
                caracteres</strong> —la alternativa para cuando no puedes escanear— si la
                sesión nació asociada a un celular.
              </p>
              <Button variant="primary" onClick={vincular} disabled={vinculando}>
                {vinculando ? 'Creando…' : 'Vincular'}
              </Button>
            </div>

            <div style={{ border: '1px solid var(--border,#d8dfe9)', borderRadius: 12, padding: 13, textAlign: 'center' }}>
              {canal?.qr ? (
                <>
                  <img src={canal.qr} alt="Código QR para vincular WhatsApp" style={{ width: '100%', maxWidth: 210, borderRadius: 7, background: '#fff' }} />
                  {canal?.codigo && (
                    <div style={{ marginTop: 9, fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 17, fontWeight: 600, letterSpacing: 2.5 }}>
                      {canal.codigo}
                      <small style={{ display: 'block', fontSize: 11, letterSpacing: 0, color: 'var(--muted,#8494a8)', fontWeight: 400, marginTop: 3 }}>
                        o escribe este código en WhatsApp
                      </small>
                    </div>
                  )}
                </>
              ) : (
                <div style={{ padding: '44px 6px', fontSize: 12.5, color: 'var(--muted,#8494a8)', lineHeight: 1.5 }}>
                  El código QR aparecerá aquí al pulsar «Vincular».
                </div>
              )}
            </div>
          </div>
        )}

        {conectado && (
          <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap' }}>
            <Button variant="ghost" onClick={() => verCanal(false)}>Comprobar estado</Button>
            <Button variant="ghost" onClick={desvincular}>Desvincular</Button>
          </div>
        )}
      </section>

      {/* ── Buzón y seguimiento ──────────────────────────────────────── */}
      <section className="panel span-12">
        <header style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Buzón de entrada</h3>
            <p style={{ margin: '3px 0 0', fontSize: 13, color: 'var(--muted,#6b7a8d)', maxWidth: '76ch' }}>
              Todo lo que te han escrito, haya acabado en ticket o no. Quien pregunta un
              precio y se va tampoco deja ticket, y esa conversación también es un cliente.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar por número"
              style={{ padding: '7px 11px', fontSize: 13.5, borderRadius: 8, border: '1px solid var(--border,#d8dfe9)', width: 170 }}
            />
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--muted,#6b7a8d)' }}>
              <input type="checkbox" checked={soloHoy} onChange={(e) => setSoloHoy(e.target.checked)} />
              Solo hoy
            </label>
            <Button variant="ghost" onClick={verBuzon}>Actualizar</Button>
          </div>
        </header>

        {buzon && (
          <p style={{ margin: '0 0 10px', fontSize: 12.5, color: 'var(--muted,#8494a8)' }}>
            {buzon.total} mensaje{buzon.total === 1 ? '' : 's'} en total · {buzon.hoy} hoy
          </p>
        )}

        {error ? (
          <div style={{ padding: '22px 4px', color: '#b4232a', fontSize: 13.5 }}>{error}</div>
        ) : cargandoBuzon ? (
          <div style={{ padding: '28px 4px', color: 'var(--muted,#8494a8)', fontSize: 13.5 }}>Cargando…</div>
        ) : !buzon?.items?.length ? (
          <div style={{ padding: '28px 4px', color: 'var(--muted,#8494a8)', fontSize: 13.5, lineHeight: 1.6 }}>
            Todavía no ha escrito nadie.
            {!conectado && ' Vincula el número de arriba para empezar a recibir mensajes.'}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
              <thead>
                <tr>
                  {['Cuándo', 'Quién', 'Mensaje', 'Ticket'].map((h) => (
                    <th key={h} style={{ textAlign: 'left', fontSize: 10, letterSpacing: '.8px', textTransform: 'uppercase', color: 'var(--muted,#8494a8)', fontWeight: 700, padding: '0 9px 7px', borderBottom: '1px solid var(--border,#e7ecf3)' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {buzon.items.map((m) => (
                  <tr key={m.id}>
                    <td style={{ padding: '9px', fontSize: 12.5, borderBottom: '1px solid var(--border,#e7ecf3)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      {(m.recibido_at || '').replace('T', ' ').slice(0, 16)}
                    </td>
                    <td style={{ padding: '9px', fontSize: 12.5, borderBottom: '1px solid var(--border,#e7ecf3)', whiteSpace: 'nowrap' }}>
                      <strong>{m.nombre || 'Sin nombre'}</strong>
                      <span style={{ display: 'block', color: 'var(--muted,#8494a8)', fontFamily: 'ui-monospace,Menlo,monospace', fontSize: 11.5 }}>
                        +{m.numero}
                      </span>
                    </td>
                    <td style={{ padding: '9px', fontSize: 12.5, borderBottom: '1px solid var(--border,#e7ecf3)', maxWidth: 420 }}>
                      {m.tipo !== 'texto' && (
                        <Badge type="info">{m.tipo}</Badge>
                      )}{' '}
                      {m.texto || <em style={{ color: 'var(--muted,#8494a8)' }}>sin texto</em>}
                    </td>
                    <td style={{ padding: '9px', fontSize: 12.5, borderBottom: '1px solid var(--border,#e7ecf3)', whiteSpace: 'nowrap' }}>
                      {m.ticket
                        ? <><strong style={{ fontFamily: 'ui-monospace,Menlo,monospace' }}>{m.ticket}</strong>{' '}<Badge type={{ resuelta: 'success', proceso: 'info', evaluacion: 'info' }[m.ticket_estado] || 'warning'}>{m.ticket_estado}</Badge></>
                        : <span style={{ color: 'var(--muted,#8494a8)' }}>—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
