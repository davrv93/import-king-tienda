# Conocimiento del bot — 21 de octubre de 2026

Disponible en **Tienda → WhatsApp → Bot → Conocimiento**.
Publicado en https://import-king.org/sistema/pf_whatsapp; el acceso antiguo de
jmd-learn.online/import-king redirige a Import King.

Permite cargar PDF, Word `.docx` y texto, sugerir hasta 12 preguntas en borrador,
aprobar respuestas con variantes y adjunto, importar CSV o pegar pares,
responder desde documentos, gestionar preguntas sin respuesta, editar y probar
flujos, publicar borradores y añadir las opciones 6–9 del menú.
Los Word antiguos `.doc` deben guardarse como `.docx`.

El conocimiento queda apagado por defecto. Los silencios, adjuntos, reclamos,
derivaciones y productos identificados conservan prioridad. El catálogo sigue
siendo la fuente de precios y stock de perfumes. Todo pasa por el Verificador.
Las conversaciones iniciadas conservan su definición de flujo al publicar otra
versión. Desactivar el flujo sí detiene su uso.

Gemini recibe la pregunta enmascarada para redactar con fragmentos. Cada intento
real consume cuota por empresa, incluidos PDF, sugerencias, reintentos y
simulaciones: 8 por minuto y 400 por día. Sin reserva de cuota no se llama.

## Evidencia

- `bot_king_conocimiento.php`: **29/29**, incluidos aislamiento de empresa,
  ambigüedad, CSV, Word directo, versiones, catálogo, privacidad, cifras y cuota.
- Bot anterior: **141/141**; memoria: **24/24**; guiones: **44/44**.
- Pruebas frontend existentes de guiones y aprendizaje: **35/35**.
- `frontend/qa/conocimiento.mjs`: navegador real local, pestañas, guardado por API,
  modal de preguntas, editor de flujos y ausencia de desborde en cinco temas a 390px.
- Build de producción con `VITE_BUSINESS_MODE=perfumeria` y base `/sistema/` correcto.
- Producción: API 401 sin sesión, 200 con sesión; simulador 200. Verificación
  autenticada ejecutada dentro del servidor con token temporal eliminado al terminar.
- La transferencia de una sesión de producción al equipo fue rechazada por la
  revisión automática. Se usaron la comprobación autenticada en servidor y la carga
  pública en navegador; no se exportó la credencial.

`envoltura-zafiro-prueba.pdf` es ficticio y está marcado **NO USAR EN VENTAS**.
`prueba-real.jsonl` registra una ejecución con Gemini real: transcripción del PDF,
tres borradores, aprobación de uno y una respuesta redactada:

> ¡Hola, mi king! La envoltura Zafiro QA se prepara en 48 horas.

El dato aparece en el PDF. El ensayo revierte los datos y elimina su archivo;
no se cargó el material ficticio en producción ni se enviaron mensajes de WhatsApp.

## Repetir pruebas locales

Desde `import-king-tienda/` con el contenedor local levantado:

```bash
docker exec ik_tienda_backend php tests/manual/bot_king_conocimiento.php
# Consume llamadas reales de Gemini; revierte los datos de prueba.
docker exec ik_tienda_backend php tests/manual/bot_king_conocimiento_real.php
# Sesión temporal de navegador; eliminarla después.
docker exec -u www-data ik_tienda_backend php tests/manual/conocimiento_sesion_qa.php
cd frontend
node qa/conocimiento.mjs
cd ..
docker exec -u www-data ik_tienda_backend php tests/manual/conocimiento_sesion_qa.php limpiar
```

El despliegue sigue `DEPLOY.md` §10 y el modo `conocimiento` del script versionado.
PHP se copia con lista explícita, con respaldo anterior, sin borrados masivos;
las migraciones preceden a las rutas. El frontend se hornea aparte. No se cambian
interruptores del negocio durante el despliegue.
