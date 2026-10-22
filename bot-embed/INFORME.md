# ik-embed — clasificador de intención de ventas (Imports King)

Medido el 19-10-2026, en el Mac, sin tocar producción. Código en `bot-embed/`, cliente PHP en
`laravel/app/Support/Botica/Bot/Embedding.php`.

> **Motor Go (mismo modelo e5, sin Python):** la inferencia también está portada a Go puro (`bot-embed/go/`, imagen `Dockerfile.go`) con el mismo contrato HTTP:
> 79 MB de RAM en vez de 481 MB, imagen de 168 MB en vez de 675 MB, 22 ms por frase en vez de 4 ms, y 99,4 % de coincidencia de intención con este servicio.
> Todo lo de abajo (datos, umbrales, resultados) sigue valiendo; cómo se exporta, la tabla de paridad y la activación están en [`INFORME_GO.md`](INFORME_GO.md).
> El entrenamiento sigue siendo Python; este servicio queda como referencia (en local, `embed-py`, perfil `python`).

## 1. Qué es

e5-small multilingüe (ONNX int8, 384 dim) **congelado** + regresión logística multinomial entrenada en el build con
`data/entrenamiento.jsonl`. 31 intenciones: las 27 del vocabulario de `Intencion.php` (menos `pausa`), más `cantidad`
(el cliente responde cuántas unidades), `charla`, `fuera_tema` y `desconocido`.
Además de la intención devuelve `no_venta` = p(charla)+p(fuera_tema)+p(desconocido): las tres se confunden entre sí
pero juntas se separan bien del resto, así que ese campo es más fiable que cada una por separado para "esto no es una venta".

Definiciones que conviene saber: `fuera_alcance` = pide productos que no son perfume árabe (celulares, ropa) o perfumes de
diseñador (lo que ya hacen las reglas, deriva a asesor). `fuera_tema` = nada que ver con comprar (política, fútbol, clima,
insultos, tareas, ofertas ajenas). `charla` = cortesías, risas, "cómo estás", acuses ("ok", "dale"). `voucher` = "ya pagué,
te mando el comprobante"; `orden_estado` = "¿cómo va mi pedido?/ya pagué, confírmame".

## 2. Modelo elegido y medidas

| | |
|---|---|
| Modelo | `Xenova/multilingual-e5-small` `onnx/model_quantized.onnx` (export ONNX int8 de `intfloat/multilingual-e5-small`, MIT), revisión `761b726d`, sha256 fijado en `descargar_modelo.py` |
| Runtime | onnxruntime 1.31.0 + tokenizers 0.23.3 (sin PyTorch ni fastembed); 2 hilos; arena de memoria desactivada |
| Tamaño de la imagen | 675 MB en disco (python:3.12-slim + onnxruntime + modelo de 118 MB) |
| RAM medida (`docker stats`, tras 120 llamadas) | **454 MiB** de 700 MiB (límite) |
| Latencia, 100 llamadas | HTTP p50 **3,4 ms**, p95 5,1 ms; en el servicio p50 2 ms, p95 3 ms (cota pedida: 300 ms) |
| Arranque | calienta el modelo al iniciar; healthcheck cada 60 s |

La versión fp32 (`intfloat/multilingual-e5-small`, 470 MB) está registrada en `descargar_modelo.py` pero **no se pudo
comparar**: la descarga desde Hugging Face iba a ~6 KB/s esta tarde. El int8 ya rinde de sobra; si se quiere comparar,
`docker build --build-arg EMBED_MODELO=e5-small --target entrenamiento -t ik-embed-fp32 bot-embed`.

## 3. Datos

* `data/entrenamiento.jsonl`: **2.630 frases**, 31 intenciones, todas con ≥ 60 distintas (stock_consulta 120,
  precio_consulta 120, charla 200, fuera_tema 260, fuera_alcance 110; el resto 60–80). Generado por
  `data/generar.py` (determinista, semilla 20261019): semillas escritas a mano + huecos de perfumes (con sus errores:
  khamra, mandaryn, hayaati, yumyum, nitro wite, hawas verde, odissey…) + saludo/muletilla + ruido de dedo.
  Nombres, DNI y celulares son sintéticos (DNI `1234xxxx`, celular `9000xxxxx`). Sin datos de clientes reales.
* `data/prueba.jsonl`: **354 frases** escritas aparte, ≥ 8 por intención, con otra redacción y con perfumes que el
  entrenamiento nunca vio (Fakhar, Ameer, Eclaire, Supremacy, Raghba, Oud for Glory). 20 son "difíciles"
  (negativos duros: fuera de tema que nombra un perfume, charla con un número, mensajes largos). **Nunca** se usa para
  entrenar ni para fijar umbrales (esos salen de validación cruzada agrupada por semilla). Límite honesto: la prueba
  la escribió la misma mano que las semillas; con mensajes reales saldrá peor (ver §7).
* `data/reglas_prueba.jsonl`: lo que dicen las reglas actuales (`Intencion::clasificar`) para cada frase de la prueba,
  exportado con `tests/reglas_exportar.php` desde el backend local (empresa 2, sin preventa ni consolidado abiertos).

## 4. Resultados en la prueba retenida (354 frases)

Validación cruzada del entrenamiento (5 partes, agrupada): macro-F1 0,843, exactitud 0,819 (más dura que la prueba, porque
cada semilla es un tema distinto que el modelo no ha visto).

| política | exactitud | macro-F1 | exactitud sin charla/fuera_tema |
|---|---|---|---|
| reglas solas (`desconocido` = no aciertan) | 0,562 | 0,573 | 0,644 |
| embedding solo (argmax) | **0,924** | **0,935** | 0,932 |
| combinada pedida: reglas si deciden; si se rinden, embedding ACTIVO con confianza ≥ umbral; si no, `desconocido` | 0,692 | 0,705 | 0,773 |
| (informativo) combinada + el embedding corrige a las reglas si discrepan y conf ≥ 0,90 | 0,833 | 0,866 | 0,919 |

Lectura:
* Las reglas se rinden en 89 de 354 frases; en las otras 265 **deciden mal 76** (28 %). Los errores típicos:
  preventa_unirse→preventa_info (8, sin preventa abierta en la config de prueba), precio_consulta→stock_consulta (5),
  fuera_tema→stock_consulta (5: cualquier "quiero/tienes/dame" lo toman por pedido), consolidado_dni→consolidado_info (4),
  menu→stock_consulta (3), voucher→pago_datos (3).
* La política pedida sube de 56 % a 69 %: de las 89 en que las reglas se rinden, la combinada acierta 56 (10 son
  `desconocido` legítimo), se equivoca 1 y **se abstiene en 32** por prudencia (umbrales altos en charla/desconocido).
  Su techo está en que **no corrige** a las reglas cuando estas se equivocan; ahí está la mayor ganancia (fila informativa:
  83 %). Recomendación: empezar con la política pedida y medir en sombra (`activa` en la traza) antes de dejar que el
  embedding anule una regla.
* `no_venta` (umbral CV 0,64): precisión 0,92, recall 0,87 sobre 55 frases que no son venta (4 falsos positivos, 7 falsos negativos).
* Difíciles (20): 85 % de exactitud con el embedding.
* El contexto `espera=cantidad` aporta poco en la prueba (0,924 con y sin) porque el modelo ya reconoce los números solos;
  el atajo por expresión regular lo hace seguro (un "6" o "una docena" con la pregunta pendiente es `cantidad` con 0,99).

### Por intención (prueba retenida)

Umbral = el menor con precisión ≥ 90 % en validación cruzada (suelo 0,50; 0,99 = ninguno llega).
"Disparos" = veces que el embedding predijo esa intención con confianza ≥ umbral. "Ayuda/daña" = entre las frases en que las
reglas se rindieron, disparos acertados / equivocados.

| intención | n | reglas P/R | embedding P/R/F1 | umbral | disparos | prec. al disparar | ayuda/daña | ACTIVA |
|---|---|---|---|---|---|---|---|---|
| asesor | 10 | 1,00/0,60 | 1,00/1,00/1,00 | 0,50 | 10 | 1,00 | 2/0 | sí |
| cantidad | 12 | 1,00/0,33 | 1,00/1,00/1,00 | 0,50 | 12 | 1,00 | 8/0 | sí |
| charla | 21 | 0,00/0,00 | 0,82/0,86/0,84 | 0,98 | 2 | 1,00 | 2/0 | **no** (pocos disparos) |
| como_funciona | 10 | 1,00/0,30 | 0,90/0,90/0,90 | 0,85 | 5 | 1,00 | 4/0 | sí |
| confianza | 11 | 0,83/0,45 | 0,90/0,82/0,86 | 0,50 | 10 | 0,90 | 2/1 | sí |
| consejo_revender | 9 | 0,64/0,78 | 0,73/0,89/0,80 | 0,50 | 11 | 0,73 | 1/0 | **no** (precisión 73 %) |
| consolidado_dni | 9 | 1,00/0,44 | 1,00/1,00/1,00 | 0,50 | 9 | 1,00 | 1/0 | sí |
| consolidado_info | 9 | 0,57/0,89 | 1,00/1,00/1,00 | 0,50 | 9 | 1,00 | 0/0 | sí |
| consolidado_pedido | 9 | 1,00/0,33 | 1,00/0,89/0,94 | 0,50 | 8 | 1,00 | 0/0 | sí |
| desconocido | 10 | 0,11/1,00 | 0,91/1,00/0,95 | 0,88 | 0 | – | 0/0 | **no** (ya es el resultado por defecto) |
| descuento_pedido | 9 | 1,00/0,78 | 0,90/1,00/0,95 | 0,50 | 9 | 1,00 | 1/0 | sí |
| devolucion | 9 | 1,00/0,44 | 0,90/1,00/0,95 | 0,50 | 10 | 0,90 | 2/0 | sí |
| envio_datos | 8 | 1,00/1,00 | 1,00/1,00/1,00 | 0,50 | 8 | 1,00 | 0/0 | sí |
| envio_info | 10 | 0,56/0,50 | 1,00/1,00/1,00 | 0,53 | 10 | 1,00 | 4/0 | sí |
| fuera_alcance | 10 | 0,83/1,00 | 0,75/0,90/0,82 | 0,74 | 9 | 0,89 | 0/1 | **no** (daña: se confunde con stock_consulta de diseñadores) |
| fuera_tema | 24 | 0,00/0,00 | 0,81/0,88/0,84 | 0,91 | 11 | 1,00 | 6/0 | sí |
| gracias | 9 | 1,00/0,89 | 1,00/1,00/1,00 | 0,50 | 9 | 1,00 | 1/0 | sí |
| incidencia_envio | 9 | 0,83/0,56 | 1,00/1,00/1,00 | 0,58 | 9 | 1,00 | 1/0 | sí |
| mayorista_minimo | 11 | 1,00/0,55 | 1,00/0,91/0,95 | 0,50 | 10 | 1,00 | 1/0 | sí |
| menu | 9 | 0,00/0,00 | 1,00/1,00/1,00 | 0,50 | 9 | 1,00 | 6/0 | sí |
| orden_estado | 10 | 0,57/0,80 | 1,00/0,90/0,95 | 0,63 | 8 | 1,00 | 0/0 | sí |
| pago_datos | 9 | 0,50/0,78 | 1,00/0,78/0,88 | 0,67 | 7 | 1,00 | 1/0 | sí |
| precio_consulta | 24 | 0,82/0,75 | 1,00/0,88/0,93 | 0,50 | 20 | 1,00 | 1/0 | sí |
| preventa_info | 9 | 0,47/0,89 | 0,90/1,00/0,95 | 0,50 | 10 | 0,90 | 0/0 | sí |
| preventa_unirse | 9 | 0,00/0,00 | 0,89/0,89/0,89 | 0,56 | 8 | 1,00 | 1/0 | sí |
| remate_info | 9 | 1,00/0,78 | 1,00/1,00/1,00 | 0,50 | 9 | 1,00 | 0/0 | sí |
| saldo_reclamo | 8 | 0,75/0,75 | 0,89/1,00/0,94 | 0,64 | 9 | 0,89 | 0/0 | sí |
| saludo | 11 | 1,00/0,55 | 1,00/0,91/0,95 | 0,50 | 9 | 1,00 | 2/0 | sí |
| stock_consulta | 27 | 0,48/0,96 | 0,96/0,81/0,88 | 0,80 | 17 | 1,00 | 0/0 | sí |
| stock_lista | 11 | 0,83/0,91 | 0,83/0,91/0,87 | 0,77 | 9 | 0,89 | 0/0 | sí |
| voucher | 9 | 0,00/0,00 | 0,90/1,00/0,95 | 0,50 | 10 | 0,90 | 2/0 | sí |

**ACTIVAS (27)**: todas menos `charla`, `consejo_revender`, `desconocido`, `fuera_alcance` (en `data/activas.json`).
Regla fijada de antemano: ACTIVA si al disparar acierta ≥ 85 % sobre ≥ 4 disparos de la prueba y, donde las reglas se
rinden, no se equivoca más veces de las que acierta. Es lo único que se decidió mirando la prueba (los umbrales no).

Confusiones del embedding (las más repetidas, ≤ 2 cada una): stock_consulta→fuera_tema/charla, fuera_tema→fuera_alcance,
saludo→charla, precio_consulta→{como_funciona, stock_consulta, descuento_pedido}, preventa_unirse→preventa_info,
consolidado_pedido→stock_lista. Errores con disparo ACTIVO en la prueba: 6 de ~270 (p. ej. "cotizame lo que baje del
catalogo" → stock_lista con 0,98; "cuanto esta el dolar" → saldo_reclamo).

## 5. Servicio y cliente

* `POST /clasificar {"texto","contexto":{"ultima_intencion","espera"}}` → `{intencion, confianza, top[3], activa, modelo,
  ms, no_venta, no_venta_activa}`; `GET /salud`. Texto máx. 500 car.; no registra textos (solo intención, confianza, ms);
  un worker; a lo sumo 2 inferencias simultáneas. `ultima_intencion` se acepta pero **todavía no se usa** (no se midió).
* `Embedding::clasificar($texto, $contexto)` → array o `null`. `EMBED_URL` vacío = apagado; timeout total 1,5 s;
  cortacircuitos de 30 s por Cache; no lanza nunca. Verificado: con el servicio parado, el primer intento cuesta ≤ 1,5 s
  y los siguientes devuelven `null` en 0 ms.

## 6. Cómo construir, correr y activar

```bash
# Local (ya hecho): construye (descarga modelo, entrena, mide; aborta si el macro-F1 de la prueba < 0,70) y levanta
docker compose -p ik-tienda -f local-ik/compose.yaml --env-file local-ik/.env up -d --no-deps --build embed backend
python3 bot-embed/tests/medir_servicio.py                        # frases + latencia
docker exec ik_tienda_backend php tests/manual/embedding_probar.php

# Re-medir / re-decidir ACTIVAS (data/ montado para que escriba activas.json)
docker build --target entrenamiento -t ik-embed-train bot-embed
docker run --rm -v $PWD/bot-embed/data:/app/data ik-embed-train python -m app.evaluar --decidir --escribir-activas
# Regenerar los datos / las reglas de referencia
python3 bot-embed/data/generar.py
docker cp bot-embed/data/prueba.jsonl ik_tienda_backend:/tmp/prueba.jsonl
docker exec -i ik_tienda_backend php < bot-embed/tests/reglas_exportar.php > bot-embed/data/reglas_prueba.jsonl
```

Producción (**no hecho**, requiere el sí del dueño): el bloque `ik_embed` de `despliegue-ik/compose.prod.yml` está comentado,
con los pasos: construir la imagen para linux/amd64 en el Mac, `docker save | ssh | docker load`, descomentar el servicio,
levantarlo con `--no-deps`, y solo entonces descomentar `EMBED_URL: http://ik_embed:8000` en `ik_backend` y recrear solo
ese contenedor. RAM esperada ≈ 0,45–0,5 GB: no encenderlo en horario de venta ni durante otro build.

## 7. Lo que NO está hecho / límites

* El bot (Motor.php) **no llama** todavía a `Embedding`; eso lo integra el otro agente. Se sugiere empezar en sombra.
* Prueba escrita por la misma mano que el entrenamiento: sobreestima. Falta una muestra de mensajes reales (anonimizados)
  para recalibrar umbrales; el vocabulario de `charla`/`fuera_tema` es abierto y es donde más se aprenderá.
* `charla` queda inactiva (su umbral de CV es 0,98 por mezclarse con fuera_tema/desconocido); para "no es venta" usar `no_venta_activa`.
* Debilidad conocida: saludo + pregunta puede salir como `saludo` ("hola buenas, tienes khamra?" → saludo 0,77). Por eso la
  política pone primero a las reglas.
* fp32 sin comparar (red lenta). `ultima_intencion` sin usar. No se cuantificó con `docker stats` bajo carga concurrente.
* ACTIVAS elegidas mirando la prueba (regla fijada antes); con datos reales conviene repetir la decisión.

## 8. Reentrenamiento del 20-10 con el catálogo real de Armaf: medido y NO adoptado

Motivo: la simulación de 100 conversaciones (`laravel/tests/manual/salidas/bot_king_conversaciones-2026-10-20-011347.md`, hallazgo 9)
mostró que el e5 no conoce los 24 nombres del catálogo local (todos Armaf: Odyssey, Club de Nuit, Yum Yum, Toffee Coffee, Go Mango, Tag Her,
Beach Party…): «tienes spectra?», «YUMYUM», «mejor solo el maleka» salían como `charla`/`fuera_tema` con 0,86. Se entrenó con Hawas/Lattafa.

Qué se añadió (`data/generar.py`, bloque «20-10: AMPLIACIÓN», listas `S2` y `PERFUMES_ARMAF`; se genera con `python3 data/generar.py --ampliar`
y queda aparte en `data/ampliacion_20-10.jsonl`, 257 frases): los 24 nombres reales con las faltas de la simulación (`odysey blck`, `tofe cofe`,
`cdn iconic`, `silage`, `malkea`…) metidos en las semillas de siempre de `stock_consulta`/`precio_consulta`, y semillas nuevas de los 16
hallazgos: cantidades con jerga/faltas/saludo delante («pnme {N}», «Hola! me llevo {N}», «la docena», «todas las que tengas», «unas {N} o {N}»),
«ya pasaron 2 semanas y nada» / «nadie me responde» (`incidencia_envio`), «hay alguien ahí? no quiero bot» / estafa / denuncia (`asesor`),
«me confirmas» / «ya lo cargaste?» (`orden_estado`), «tienes plin?» (`pago_datos`), «mandame tu cataloog» (`stock_lista`), «avisame cuando haya»
(`preventa_info`), «qué tal el clima por allá» / «cuántos años tienes» (`fuera_tema`).

Tres variantes, mismo `Dockerfile.go` (`--target artefactos`), misma prueba retenida de 354 frases:

| variante | frases | CV macro-F1 (agrupada) | prueba: exactitud | prueba: macro-F1 | difíciles (20) |
|---|---|---|---|---|---|
| base del 19-10 (la que está horneada) | 2.630 | 0,843 | **0,924** | **0,935** | 0,850 |
| 1 · regenerada con los seeds nuevos dentro de `S`, stock/precio a 150, cantidad 110 | 2.720 | **0,848** | 0,915 | 0,930 | 0,850 |
| 2 · igual con stock/precio a 120, cantidad 90 | 2.640 | 0,816 | 0,912 | 0,925 | **0,900** |
| 3 · base intacta + 257 frases de ampliación al final (`--ampliar`) | 2.887 | 0,838 | 0,910 | 0,918 | 0,850 |

Lectura: la prueba retenida **no contiene ningún nombre Armaf** (se escribió con Fakhar, Ameer, Eclaire…), así que no puede premiar lo que la
ampliación aporta y sí castiga el desplazamiento de las fronteras (más `cantidad`/`stock_consulta` con nombres de una palabra). La regla
pactada era «reexportar solo si el macro-F1 en prueba no baja»: bajó en las tres (−0,005, −0,010, −0,017), así que **el modelo horneado sigue
siendo el del 19-10** (`go/artefactos/` restaurado, md5 `5b1f4c9f…` del `clasificador.json`) y `entrenamiento.jsonl` queda como estaba.
`entrenamiento.jsonl` se regenera igual que antes (`python3 data/generar.py`, misma semilla); la ampliación solo entra con `--ampliar`.

Qué falta para decidir con datos: ampliar también `data/prueba.jsonl` con ≥ 8 frases por intención que usen los nombres reales del
catálogo (escritas aparte, otra redacción) y volver a medir; mientras tanto el hueco lo cubren (a) `Catalogo::sugerencias` (trigramas +
alias + fonética, 28/28 en `tests/manual/bot_king_buscar_perfume.php`) y (b) los guardarraíles del motor: un perfume nombrado nunca es
`charla`/`fuera_tema` aunque el e5 lo diga (`Motor::embedding`).

## 9. Datos reales para el siguiente reentrenamiento: Aprendizaje (21-10)

Desde el 21-10 el sistema junta con Gemini lo que el bot no entendió en WhatsApp y el dueño aprueba qué frases valen (pantalla Bot → Aprendizaje,
`docs/APRENDIZAJE_BOT.md`). **El reentrenamiento del e5 sigue siendo un paso manual**: nada de lo aprobado cambia el modelo horneado.

Qué sale: «Exportar para reentrenar» descarga un JSONL con el mismo formato de `data/entrenamiento.jsonl` (`{"texto","intencion","grupo"}`; `grupo` =
`<intencion>:apr<id del caso>`, para que la validación cruzada agrupada no separe variantes de una misma frase). Solo frases ya enmascaradas y
aprobadas; «silencio» (acuses como «ya mi rey») se exporta como `charla`, que es la clase del e5. Las intenciones `nueva:…` no se exportan.

Cómo usarlo (a mano, y SIN tocar `entrenamiento.jsonl`):

1. Guarda el archivo en `bot-embed/data/aprendizaje_AAAA-MM-DD.jsonl`.
2. Ábrelo y mira cada línea: la aprobó una persona, pero un nombre propio escrito en medio de una frase no se detecta con reglas.
3. Haz una variante: `entrenamiento.jsonl` + ese archivo (mismo patrón que la ampliación del 20-10, §8) y construye con `Dockerfile.go --target artefactos`.
4. Mídela con la **misma prueba retenida** de 354 frases (`data/prueba.jsonl`). Regla de §8: se adopta solo si el macro-F1 en prueba no baja.
   Frases reales no son parte de la prueba: antes de decidir pasa unas cuantas (otra redacción) a `prueba.jsonl` para que la medición las vea.
5. Si se adopta: reexportar `go/artefactos/`, reconstruir la imagen del clasificador y recrear solo ese contenedor (ver §6).

Mientras tanto lo aprobado sí funciona en el bot, pero como frase **exacta** (texto normalizado idéntico) y no como parecido: el e5 no se entera.

