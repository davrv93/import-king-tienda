// @vitest-environment jsdom
// Aprendizaje del bot (BotAprendizaje.jsx): ayudas puras, resumen, lista de casos con lo que dijo el cliente / lo que hizo el bot /
// lo que sugiere Gemini, aprobar, editar, descartar, probar, analizar (con el interruptor apagado pide permiso), el aviso del dato
// que falta con su enlace, y que el CSS no lleve colores a mano ni la pantalla diálogos nativos.
import React from 'react';
import { readFileSync } from 'node:fs';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const confirmar = vi.fn(async () => true);
vi.mock('../core/shared.jsx', () => ({
  apiFetch: vi.fn(),
  asArray: (v) => (Array.isArray(v) ? v : []),
  Badge: ({ children }) => <span data-badge>{children}</span>,
  Button: ({ children, onClick, disabled, variant, size, ...r }) => <button type="button" onClick={onClick} disabled={disabled} {...r}>{children}</button>,
  Field: ({ label, children, hint }) => <label>{label}{children}{hint ? <small>{hint}</small> : null}</label>,
  Kpi: ({ title, value, detail }) => <div data-kpi={title}><span>{title}</span><strong>{value}</strong><small>{detail}</small></div>,
  fetchApiBlob: vi.fn(),
}));
import { apiFetch } from '../core/shared.jsx';
const { default: BotAprendizaje, kpisDe, corta, fechaCorta, borradorDe, sucioDe, clientesTxt, ETQ_TIPO, ETQ_SENAL } = await import('../components/BotAprendizaje.jsx');

afterEach(cleanup);
beforeEach(() => { apiFetch.mockReset(); confirmar.mockClear(); });

const Interruptor = ({ on, onChange, titulo, children, disabled }) => (
  <label><input type="checkbox" checked={!!on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><b>{titulo}</b><small>{children}</small></label>
);

const INTENCIONES = [{ id: 'pago_datos', glosa: 'pide los datos para pagar' }, { id: 'silencio', glosa: 'asiente sin pedir nada' }, { id: 'gracias', glosa: 'agradece' }];
const yape = {
  id: 7, tipo: 'frase_intencion', estado: 'pendiente', senal: 'auditoria', texto: 'hola, ¿me pasas el número de Yape para pagar mi pedido?',
  contexto: [{ de: 'cliente', texto: 'quiero 3 khamrah' }, { de: 'bot', texto: 'Son 3 unidades mi king' }],
  lo_que_hizo: { intencion: 'orden_estado', regla: '§10.5', respuesta: 'Para ver tu orden mi king, pásame tu código OV01-…' },
  sugerencia: { intencion: 'pago_datos', frases: ['me pasas tu yape', 'a que numero yapeo', 'cual es tu yape'], motivo: 'Pidió el Yape y el bot lo tomó por una consulta de orden.', respuesta: null, dato_faltante: 'pagos.yape', confianza: 0.9, descartes: [] },
  veces: 3, clientes: ['…101', '…205'], ultima_vez: '2026-10-21 03:20:00', modelo: 'gemini-3.5-flash-lite', aplicable: true, intentos: 0,
};
const hueco = {
  id: 9, tipo: 'sin_respuesta', estado: 'pendiente', senal: 'hueco', texto: 'buenas, quiero 2 khamrah', contexto: [],
  lo_que_hizo: { causa: 'lid_sin_celular', detalle: 'Escribe con un identificador de WhatsApp (LID) sin celular y el bot no corrió.' },
  sugerencia: { motivo: 'La persona escribe con nombre de usuario (LID) y no se resolvió su celular.', frases: [], mecanico: true }, veces: 2, clientes: ['…901'], aplicable: false, intentos: 0,
};
const dato = { id: 11, tipo: 'dato_faltante', estado: 'pendiente', senal: 'config', texto: 'Falta Yape', veces: 4, dato: { clave: 'pagos.yape', etiqueta: 'Yape', seccion: 'pagos', cargado: false }, sugerencia: { dato_faltante: 'pagos.yape', frases: [] }, lo_que_hizo: {}, contexto: [], clientes: [] };
const resumen = { interruptor: true, clave: true, turnos_analizados: 120, pendientes: 2, aprobadas: 5, sin_respuesta: 2, no_entendidos_7d: { n: 6, de: 100, pct: 6 }, gemini: { llamadas_hoy: 1, tope_dia: 12, tokens_hoy: 5000 }, ultima: null };
const respuesta = (items, extra = {}) => ({ items, total: items.length, pagina: 1, paginas: 1, resumen, intenciones: INTENCIONES, disponible: true, ...extra });

function montar(props = {}) {
  apiFetch.mockImplementation(async (path) => {
    if (String(path).includes('?tipo=dato_faltante')) return respuesta([dato]);
    if (String(path).includes('/aprendizaje?')) return respuesta([yape, hueco]);
    throw new Error('ruta inesperada ' + path);
  });
  const aviso = vi.fn();
  const onIrA = vi.fn();
  const onEncender = vi.fn(async () => true);
  render(<BotAprendizaje aviso={aviso} dialog={{ confirm: confirmar, prompt: async () => null, alert: async () => true }} Interruptor={Interruptor}
    abierta onToggle={() => {}} onIrA={onIrA} encendido onEncender={onEncender} {...props} />);
  return { aviso, onIrA, onEncender };
}

describe('ayudas de Aprendizaje', () => {
  it('los KPI cuentan lo importante y avisan en rojo cuando el bot falla mucho', () => {
    const k = kpisDe(resumen);
    expect(k.map((x) => x.title)).toEqual(['No entendidos (7 días)', 'Pendientes', 'Aprobadas', 'Sin respuesta']);
    expect(k[0]).toMatchObject({ value: '6 %', detail: '6 de 100 respuestas', tone: 'warning' });
    expect(kpisDe({ ...resumen, no_entendidos_7d: { n: 20, de: 100, pct: 20 } })[0].tone).toBe('danger');
    expect(kpisDe({ ...resumen, no_entendidos_7d: { n: 1, de: 100, pct: 1 } })[0].tone).toBe('success');
    expect(kpisDe({ pendientes: 0 })[0]).toMatchObject({ value: '—', tone: 'neutral' });
  });

  it('el cliente se muestra solo con 3 dígitos, las fechas cortas y los textos largos se recortan', () => {
    expect(clientesTxt(['…101', '…205'])).toBe('…101, …205');
    expect(fechaCorta('2026-10-21 03:20:00')).toMatch(/21\/10.*03:20/);
    expect(corta('a'.repeat(300), 20)).toHaveLength(20);
  });

  it('el borrador sale de la sugerencia y detecta cambios', () => {
    const b = borradorDe(yape);
    expect(b).toEqual({ intencion: 'pago_datos', frases: yape.sugerencia.frases, respuesta: '' });
    expect(sucioDe(yape, b)).toBe(false);
    expect(sucioDe(yape, { ...b, frases: [...b.frases, 'otra'] })).toBe(true);
    expect(sucioDe(yape, { ...b, frases: [...b.frases, '  '] })).toBe(false);
  });

  it('todos los tipos y señales tienen etiqueta en español', () => {
    for (const t of ['frase_intencion', 'alias_perfume', 'dato_faltante', 'respuesta_mala', 'sin_respuesta', 'regla_nueva']) expect(ETQ_TIPO[t]).toBeTruthy();
    for (const s of ['derivacion', 'desconocido', 'reconduce', 'repite', 'respuesta_repetida', 'embedding_difiere', 'baja_confianza', 'auditoria', 'hueco', 'captura_sin_lectura', 'config']) expect(ETQ_SENAL[s]).toBeTruthy();
  });
});

describe('pantalla Aprendizaje', () => {
  it('muestra la barra de resumen, el aviso del Yape con su enlace y los casos', async () => {
    const { onIrA } = montar();
    await screen.findByText(/hola, ¿me pasas el número de Yape/);
    expect(screen.getByRole('group', { name: 'Resumen del aprendizaje' })).toBeTruthy();
    expect(screen.getByText('6 %')).toBeTruthy();
    expect(screen.getByText('Al bot le falta un dato')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ir a Pagos' }));
    expect(onIrA).toHaveBeenCalledWith('pagos');
    // el caso: lo que dijo, lo que hizo el bot, lo que sugiere Gemini
    expect(screen.getByText('Entendió: orden_estado')).toBeTruthy();
    expect(screen.getByText(/Para ver tu orden mi king/)).toBeTruthy();
    expect(screen.getByText('Gemini sugiere')).toBeTruthy();
    expect(screen.getByText('pago_datos')).toBeTruthy();
    expect(screen.getByText('me pasas tu yape')).toBeTruthy();
    expect(screen.getByText(/3 veces · …101, …205/)).toBeTruthy();
    // el hueco no se aprueba: se marca como revisado y explica la causa
    const h = screen.getByRole('article', { name: 'Caso 9' });
    expect(within(h).getAllByText(/nombre de usuario \(LID\)/).length).toBeGreaterThanOrEqual(1);
    expect(within(h).queryByRole('button', { name: 'Aprobar' })).toBeNull();
    expect(within(h).getByRole('button', { name: 'Ya lo revisé' })).toBeTruthy();
  });

  it('Aprobar manda el estado y avisa que la frase exacta ya vale', async () => {
    const { aviso } = montar();
    await screen.findByText(/hola, ¿me pasas/);
    apiFetch.mockResolvedValueOnce({ ok: true, caso: { ...yape, estado: 'aprobada' }, resumen });
    fireEvent.click(within(screen.getByRole('article', { name: 'Caso 7' })).getByRole('button', { name: 'Aprobar' }));
    await waitFor(() => expect(aviso).toHaveBeenCalledWith('Aprobada: desde ahora el bot reconoce esa frase exacta.', 'success'));
    const [ruta, init] = apiFetch.mock.calls.find(([r, o]) => o?.method === 'PUT');
    expect(ruta).toBe('/botica/whatsapp/bot/aprendizaje/7');
    expect(init.body).toEqual({ estado: 'aprobada' });
    expect(await screen.findByText('Aprobada')).toBeTruthy();
  });

  it('Editar permite cambiar la intención y las frases; «Guardar y aprobar» las manda juntas', async () => {
    const { aviso } = montar();
    await screen.findByText(/hola, ¿me pasas/);
    const c = screen.getByRole('article', { name: 'Caso 7' });
    fireEvent.click(within(c).getByRole('button', { name: 'Editar' }));
    fireEvent.change(within(c).getByRole('combobox'), { target: { value: 'gracias' } });
    fireEvent.change(within(c).getByLabelText('Frase 1'), { target: { value: 'pasame tu yape porfa' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Quitar la frase 3' }));
    fireEvent.click(within(c).getByRole('button', { name: '+ Frase' }));
    fireEvent.change(within(c).getByLabelText('Frase 3'), { target: { value: 'dame el yape' } });
    apiFetch.mockResolvedValueOnce({ ok: true, caso: { ...yape, estado: 'aprobada' }, resumen });
    fireEvent.click(within(c).getByRole('button', { name: 'Guardar y aprobar' }));
    await waitFor(() => expect(aviso).toHaveBeenCalled());
    const [, init] = apiFetch.mock.calls.find(([, o]) => o?.method === 'PUT');
    expect(init.body.estado).toBe('aprobada');
    expect(init.body.sugerencia).toEqual({ intencion: 'gracias', frases: ['pasame tu yape porfa', 'a que numero yapeo', 'dame el yape'], respuesta: '' });
  });

  it('un rechazo del servidor (frase con datos, conflicto) sale como aviso rojo y el caso no cambia', async () => {
    const { aviso } = montar();
    await screen.findByText(/hola, ¿me pasas/);
    apiFetch.mockRejectedValueOnce(Object.assign(new Error('La frase «x» ya está aprobada como «gracias» en el caso #3.'), { status: 422 }));
    fireEvent.click(within(screen.getByRole('article', { name: 'Caso 7' })).getByRole('button', { name: 'Aprobar' }));
    await waitFor(() => expect(aviso).toHaveBeenCalledWith('La frase «x» ya está aprobada como «gracias» en el caso #3.', 'danger'));
    expect(within(screen.getByRole('article', { name: 'Caso 7' })).getByRole('button', { name: 'Aprobar' })).not.toBeDisabled();
  });

  it('Descartar manda el estado descartada', async () => {
    const { aviso } = montar();
    await screen.findByText(/hola, ¿me pasas/);
    apiFetch.mockResolvedValueOnce({ ok: true, caso: { ...yape, estado: 'descartada' }, resumen });
    fireEvent.click(within(screen.getByRole('article', { name: 'Caso 7' })).getByRole('button', { name: 'Descartar' }));
    await waitFor(() => expect(aviso).toHaveBeenCalledWith('Descartada.', 'success'));
    expect(apiFetch.mock.calls.find(([, o]) => o?.method === 'PUT')[1].body).toEqual({ estado: 'descartada' });
  });

  it('«Probar ahora» enseña lo que contesta ahora y lo que contestaría con la sugerencia, sin enviar nada', async () => {
    montar();
    await screen.findByText(/hola, ¿me pasas/);
    apiFetch.mockResolvedValueOnce({
      probable: true, texto: yape.texto,
      ahora: { intencion: 'orden_estado', regla: '§10.5', respuestas: ['Para ver tu orden mi king, pásame tu código'], derivar: false },
      con_sugerencia: { intencion_aprendida: 'pago_datos', intencion: 'pago_datos', regla: '§10.5', respuestas: ['Puedes depositar a la cuenta mi king'], derivar: false },
    });
    fireEvent.click(within(screen.getByRole('article', { name: 'Caso 7' })).getByRole('button', { name: 'Probar ahora' }));
    const p = await screen.findByRole('region', { name: 'Resultado de la prueba' });
    expect(within(p).getByText('Ahora contesta')).toBeTruthy();
    expect(within(p).getByText('Si apruebas (pago_datos)')).toBeTruthy();
    expect(within(p).getByText(/Puedes depositar a la cuenta/)).toBeTruthy();
    expect(within(p).getByText(/no envía nada a nadie/)).toBeTruthy();
    const llamada = apiFetch.mock.calls.find(([r]) => String(r).endsWith('/probar'));
    expect(llamada[1].method).toBe('POST');
  });

  it('«Analizar ahora» corre el lote y cuenta lo encontrado en un aviso', async () => {
    const { aviso } = montar();
    await screen.findByText(/hola, ¿me pasas/);
    apiFetch.mockImplementation(async (path, init) => {
      if (String(path).endsWith('/analizar')) return { ok: true, resultado: { nuevos: 3, sugeridos: 2, llamadas: 1, error: null }, resumen };
      if (String(path).includes('?tipo=dato_faltante')) return respuesta([dato]);
      return respuesta([yape]);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Analizar ahora' }));
    await waitFor(() => expect(aviso).toHaveBeenCalledWith('Listo: 3 casos nuevos, 2 sugerencias de Gemini (1 llamada).', 'success'));
    expect(apiFetch.mock.calls.find(([r]) => String(r).endsWith('/analizar'))[1].body).toEqual({ dias: 2, tope: 40 });
    expect(confirmar).not.toHaveBeenCalled();
  });

  it('con el interruptor apagado pide permiso antes de mandar nada a Gemini; si dices que no, no analiza', async () => {
    const { onEncender } = montar({ encendido: false });
    await screen.findByText(/hola, ¿me pasas/);
    confirmar.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Analizar ahora' }));
    await waitFor(() => expect(confirmar).toHaveBeenCalled());
    expect(confirmar.mock.calls[0][0].text).toMatch(/celulares, DNI, RUC, cuentas, correos/);
    expect(onEncender).not.toHaveBeenCalled();
    expect(apiFetch.mock.calls.some(([r]) => String(r).endsWith('/analizar'))).toBe(false);
  });

  it('con el interruptor apagado y un sí, lo enciende y analiza', async () => {
    const { onEncender, aviso } = montar({ encendido: false });
    await screen.findByText(/hola, ¿me pasas/);
    apiFetch.mockImplementation(async (path) => (String(path).endsWith('/analizar') ? { ok: true, resultado: { nuevos: 0, sugeridos: 0, llamadas: 0, aviso: 'Sin clave de Gemini' }, resumen } : respuesta([])));
    fireEvent.click(screen.getByRole('button', { name: 'Analizar ahora' }));
    await waitFor(() => expect(onEncender).toHaveBeenCalledWith(true));
    await waitFor(() => expect(aviso).toHaveBeenCalledWith('Sin clave de Gemini', 'warning'));
  });

  it('el estado vacío explica qué es y cómo se llena', async () => {
    apiFetch.mockImplementation(async (path) => (String(path).includes('?tipo=dato_faltante') ? respuesta([]) : respuesta([], { resumen: { ...resumen, pendientes: 0, no_entendidos_7d: { n: 0, de: 0, pct: null } } })));
    render(<BotAprendizaje aviso={() => {}} dialog={{ confirm: confirmar }} Interruptor={Interruptor} abierta onToggle={() => {}} onIrA={() => {}} encendido onEncender={async () => true} />);
    expect(await screen.findByText('Todavía no hay nada que revisar')).toBeTruthy();
    expect(screen.getByText(/Gemini propone la intención correcta/)).toBeTruthy();
    expect(screen.getByText(/Analizar ahora/, { selector: 'b' })).toBeTruthy();
  });

  it('cambiar el interruptor llama a onEncender con el valor nuevo', async () => {
    const { onEncender } = montar();
    await screen.findByText(/hola, ¿me pasas/);
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(onEncender).toHaveBeenCalledWith(false));
  });
});

describe('reglas del sistema de diseño', () => {
  const css = readFileSync('src/styles/vistas/aprendizaje.css', 'utf8');
  const jsx = readFileSync('src/components/BotAprendizaje.jsx', 'utf8');

  it('el CSS no lleva colores a mano: todo sale de tokens', () => {
    const sinComentarios = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(sinComentarios).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(sinComentarios).not.toMatch(/\brgba?\(|\bhsla?\(/);
  });

  it('la pantalla no usa diálogos nativos ni !important', () => {
    expect(jsx).not.toMatch(/window\.(alert|confirm|prompt)|(^|[^.\w])(alert|confirm|prompt)\(/m);
    expect(css).not.toMatch(/!important/);
  });

  it('las clases que se arman con plantilla (apr-tipo-…) están protegidas de la purga', () => {
    const purga = readFileSync('purgecss.micro.js', 'utf8');
    expect(purga).toMatch(/\/\^apr-\//);
    expect(jsx).toMatch(/apr-tipo-\$\{caso\.tipo\}/);
    for (const t of Object.keys(ETQ_TIPO)) expect(css).toContain(`.apr-tipo-${t}`);
  });
});
