# ik-embed en Go — el mismo clasificador e5, sin Python

Medido el 19-10-2026, en el Mac (Apple silicon) y con Docker Desktop. **Nada de esto está desplegado**: ni producción, ni ssh, ni git push.
Código en `bot-embed/go/`, imagen en `bot-embed/Dockerfile.go`, exportador en `bot-embed/app/exportar_go.py`. El informe del servicio Python
(datos, intenciones, umbrales, resultados de la prueba retenida) sigue en [`INFORME.md`](INFORME.md) y sigue siendo válido: aquí cambia
**cómo se ejecuta** el modelo, no el modelo.

## 1. Qué es y qué no es

* **El MISMO modelo semántico**: `Xenova/multilingual-e5-small` `onnx/model_quantized.onnx` (int8, revisión `761b726d`, sha256 fijado en
  `descargar_modelo.py`) + la misma regresión logística entrenada en el build + los mismos umbrales y `activas.json`. Los bytes de los pesos
  salen del `.onnx` sin re-cuantizar ni re-entrenar nada.
* **Inferencia en Go puro**, `CGO_ENABLED=0`, binario estático de ~7 MB (con `-s -w`). Tokenizer SentencePiece/Unigram con su
  charsmap, red transformer de 12 capas con matmul entero, cabeza LR, umbrales, atajo de cantidad y el JSON de `POST /clasificar`.
* **Mismo contrato HTTP** que `bot-embed/app/main.py` (`POST /clasificar`, `GET /salud`, mismos errores 422/404/405, mismas claves en el mismo
  orden): `laravel/app/Support/Botica/Bot/Embedding.php` no cambia (`EMBED_URL`, timeout 1,5 s, cortacircuitos de 30 s).
* **El entrenamiento sigue siendo Python** (`app/entrenar.py`). Go solo infiere.
* No es bit-exacto con onnxruntime (ver §4): dos implementaciones de un modelo int8 con cuantización dinámica no lo son nunca, ni siquiera
  onnxruntime consigo mismo con otro nivel de optimización.

**Dónde vive: módulo propio `bot-embed/go/` (`importking/bot-embed-go`), no dentro de `backend-go/`.** Razones: (1) `backend-go` tiene un límite
de 128 MB y depende de pgx; este binario no habla con Postgres y solo necesita `golang.org/x/text` (para el NFD del atajo de cantidad);
(2) el ciclo de vida es el del modelo (se reexporta cuando se reentrena), no el de la API; (3) el contexto de build ya es `bot-embed/`, donde están
los datos, el entrenador y el exportador; (4) así `ik_backend_go` y su límite de 128 MB quedan intactos.

## 2. Arquitectura

```
build (Dockerfile.go, etapa `entrenamiento`, Python)            runtime (imagen scratch, usuario 65532)
 descargar_modelo.py  → model.onnx + tokenizer.json            /ikembed            binario Go estático
 app.entrenar         → index/clasificador.npz                 /modelo/modelo.bin        117 → 153 MB (pesos empaquetados)
 app.evaluar          → aborta si macro-F1 < 0,70              /modelo/tokenizador.bin   6,8 MB
 app.exportar_go      → /export/{modelo.bin,tokenizador.bin,   /modelo/clasificador.json 230 kB
                         clasificador.json}  ───────────────►  (modelo.bin y tokenizador.bin se mapean con mmap)
```

| Paquete | Qué hace |
|---|---|
| `interno/tokenizador` | tokens añadidos (`<s>`, `</s>`, `<pad>`, `<unk>`, `<mask>`) → normalizador `Precompiled` (decodificador del charsmap de SentencePiece: doble-array de darts-clone + tabla de cadenas, recorrido **por grafema**) → `Replace(" {2,}", " ")` → Metaspace → Unigram (Viterbi con las piezas ordenadas por bytes y búsqueda binaria de prefijos, sin construir ningún trie en RAM) → `<s> … </s>`, truncado a 128 |
| `interno/red` | embeddings uint8 (se des-cuantizan solo las filas usadas), LayerNorm, `DynamicQuantizeLinear`, `MatMulInteger`, atención fp32 con softmax, GELU exacto por `erf`, promedio y L2 |
| `interno/clasificador` | `W·v + b` (+1,5 en `cantidad` si `espera=="cantidad"`), temperatura T, umbral por intención, `activa`, `no_venta`, atajo de regex para cantidad |
| `interno/servidor` | HTTP idéntico al Python; a lo sumo `EMBED_CUPO` (2) inferencias a la vez; no registra el texto |
| `interno/binario` | lector mmap de los ficheros exportados |
| `cmd/ikembed` | el binario (`-salud` hace de HEALTHCHECK: la imagen no trae shell ni curl) |

### 2.1 Detalles que había que replicar (todos verificados contra el grafo ONNX y la librería `tokenizers`)

* **Matmul**: `MatMulInteger(a uint8 − zp_a, w int8)` acumula en int32, luego `float32(acc) · (escala_a · escala_w[n]) + sesgo`. Los pesos van en
  [−64, 64] (cuantización de 7 bits, por eso onnxruntime no satura en x86) y con punto cero 0; el punto cero de la activación se resta con
  `zp · Σ_k w` precalculado.
* **Empaquetado de 3 pesos por palabra de 64 bits** (el truco que hace viable Go puro: Go no tiene SIMD). Tres columnas contiguas comparten
  `W3[k] = w0 + w1·2^21 + w2·2^42`; un producto `a·W3[k]` suma tres MACs en tres carriles de 21 bits, que se vacían cada 64 pasos de `k`
  (`64·255·64 = 1.044.480 < 2^20`, cabe justo). El exportador **se niega** si algún peso sale de ±64. Con esto el forward completo pasó de 122 ms a 20 ms por frase de
  14 tokens (×6) con resultado idéntico bit a bit a la versión ingenua (`interno/red/lineal_test.go`, incluidos los peores casos de desbordamiento).
* **`DynamicQuantizeLinear`**: rango que incluye el 0, escala `(max−min)/255`, punto cero y valores redondeados al par (`nearbyint`).
* **Máscara de atención**: con una sola secuencia sin relleno la máscara aditiva es todo ceros, así que no suma nada. El servicio manda una frase por
  inferencia (igual que el Python), no hay lotes ni `<pad>`.
* **LayerNorm** (`ε = 1e-12`), **GELU** exacto `x·(1+erf(x/√2))·0,5`, **posiciones** `0..n−1` (el export de Xenova no usa el desplazamiento de RoBERTa),
  `token_type_ids` siempre 0 (se pliega en una fila constante).
* **Tokenizer**: los tokens añadidos se reconocen en el texto **crudo**; el charsmap se aplica por grafema (`tokenizers` lo hace así y descarta el resto
  del grafema si el prefijo que coincide es más corto); `Metaspace` con `add_prefix_space`; Unigram con `fuse_unk`, penalización de desconocido
  `min_score − 10`, desempate «el mayor puntaje estricto»; truncado a 128 **incluyendo** `<s>` y `</s>`. Como Go no trae segmentación de grafemas,
  `herramientas/generar_grafemas.py` genera `grafemas_tabla.go` (rangos de UAX #29, GB1–GB13 y GB9c) con el módulo `regex` de Python.
* **Cabeza**: aritmética float32 como numpy; `round(x, 4)` de Python; `activa` usa la confianza **ya redondeada**, `no_venta_activa` la suma **sin redondear**;
  `1.0` se serializa como `1.0` (no `1`), en JSON compacto y con el orden de claves del servicio Python.

## 3. Cómo se exporta y se reconstruye

```bash
bot-embed/go/exportar.sh                      # regenera bot-embed/go/artefactos/ con el MISMO Dockerfile.go (descarga el modelo, entrena, mide, exporta)
cd bot-embed/go && go test ./...              # ~70 s; los tests de paridad se saltan solos si faltan los artefactos
docker build -f bot-embed/Dockerfile.go -t localhost/ik-embed-go:latest bot-embed                        # imagen del host
docker build -f bot-embed/Dockerfile.go --platform linux/amd64 -t localhost/ik-embed-go:latest bot-embed  # para el EC2, desde el Mac
```

* El build es **reproducible**: reconstruir los artefactos desde cero dio `modelo.bin`, `tokenizador.bin` y `clasificador.json` con el mismo sha256
  (`5f5848d2…`, `e8cb32bc…`, `a6894fed…`). Con `--platform linux/amd64` las etapas de Python y la compilación corren nativas; solo se cruza `GOARCH`.
* `bot-embed/go/artefactos/` (153 MB) está en `.gitignore`. Los fixtures de las pruebas (2,2 MB, todo sintético) sí se versionan.
* Formatos: ver el docstring de `app/exportar_go.py` (cabecera JSON + bloques alineados a 64 bytes; `modelo.bin` y `tokenizador.bin`).

## 4. Paridad con el servicio Python

Referencias generadas con el código REAL del servicio (`Embedder`, `Clasificador`) dentro de la imagen de entrenamiento:
`bot-embed/tests/referencia_paridad.py` → `bot-embed/go/paridad/fixtures/`. Prueba retenida = `data/prueba.jsonl` (354 frases).

| Comprobación | Resultado |
|---|---|
| ids del tokenizer, 354 frases de prueba + 2.630 de entrenamiento | **100 % idénticos** (0 diferencias) |
| ids **y** normalización, 3.002 cadenas de borde/aleatorias (tildes, ñ, mayúsculas, emojis ZWJ, banderas, marcas combinantes, hangul, devanagari, controles, `<mask>`, `▁`, 600+ caracteres) | **0 diferencias** |
| lo mismo con 40.000 cadenas de fuzzing (`herramientas/fuzz_tokenizador.py`, no versionado) | **0 diferencias** |
| coseno embedding Go ↔ Python, 354 frases de prueba | **media 0,999495, mínimo 0,996640** |
| ídem, 526 frases de entrenamiento (1 de cada 5) | media 0,999574, mínimo 0,995910 |
| ídem, 118 cadenas de borde | mínimo 0,9906 (las degeneradas — vacío, `aaaa…` — son las peores; la cadena vacía no llega a la red: el servicio contesta `desconocido`) |
| intención top-1 Go = Python, prueba (con el contexto de cada línea) | **352 / 354 (99,44 %)** |
| intención top-1 Go = Python, entrenamiento (526) | 525 / 526 |
| `activa` distinta | 3 / 354 · `no_venta_activa` distinta: 0 / 354 |
| orden del top-3 distinto | 22 / 354 (empates técnicos entre 2.ª y 3.ª) · \|Δ confianza\| medio 0,0052, máximo 0,1366 |
| **exactitud / macro-F1 en la prueba retenida** | **Go 0,924 / 0,934** · Python 0,924 / 0,935 (referencia de `INFORME.md`: 0,924 / 0,935) |
| atajo de cantidad (`_norm` + regex) sobre 3.042 cadenas | 0 diferencias |

**Las discrepancias, una a una** (prueba retenida):

| Frase | Esperada | Python | Go |
|---|---|---|---|
| «precio por favor del supremacy» | `precio_consulta` | `descuento_pedido` 0,4187 | `precio_consulta` 0,4030 (**Go acierta**) |
| «hace cuanto tiempo venden perfumes» | `confianza` | `confianza` 0,5442 | `consejo_revender` 0,4712 (**Python acierta**; ambas dudosas) |
| «mandame precios de tus perfumes» | `precio_consulta` | misma intención, 0,4599 → `activa=false` | 0,5174 → `activa=true` (umbral 0,50) |
| «mi saldo no esta bien, revisalo» | `saldo_reclamo` | 0,6516 → `activa=true` | 0,5634 → `activa=false` (umbral 0,64) |

(Los dos primeros son top-1; el tercero y el cuarto solo cruzan el umbral; el segundo también cambia `activa`. En entrenamiento: «callate»
→ Go `fuera_tema` 0,5456, Python `charla` 0,4993.) Todas son frases de baja confianza que ya estaban pegadas a un umbral; ninguna con confianza alta.

**Por qué no sale idéntico, y por qué no es un error de la réplica.** Capa a capa (`paridad/traza_test.go` + `onnxruntime` con las activaciones
intermedias expuestas) las capas 0–4 coinciden con onnxruntime a ~1e-7 relativo; en la capa 5 un único valor cae del otro lado de un redondeo de
`DynamicQuantizeLinear` (un escalón uint8) y esa diferencia se propaga. La misma deriva existe dentro de onnxruntime: comparado con él mismo con
`ORT_DISABLE_ALL` (sin fusiones de LayerNorm/GELU/atención), el coseno medio es **0,999507, mínimo 0,996640** — el mismo orden que el de Go. Para
bajar de ahí habría que reproducir bit a bit los kernels fusionados de onnxruntime (su `erf` y `exp` vectorizados), lo cual no es razonable.

Comparación de servicios por HTTP (Python en 18524, Go en 18523): `python3 bot-embed/tests/comparar_servicios.py http://127.0.0.1:18524 http://127.0.0.1:18523`
(354 frases + 15 casos de contrato: vacío, solo espacios, 501 caracteres, tipos erróneos, `texto: null`, JSON roto, `GET /clasificar`, ruta inexistente…
→ mismos códigos de estado y mismas claves; el cuerpo de los 422 no es idéntico al de FastAPI, pero el cliente PHP solo mira el código).

## 5. Recursos: Python vs Go

Medido en Docker Desktop (VM arm64 Linux), contenedores con `--cpus 2`, una petición a la vez salvo donde se indica. **No se midió en x86 real**: el EC2
(t3.small, 2 vCPU con 20 % garantizado) no se tocó. La fila amd64 corre la imagen `linux/amd64` emulada, solo como cota de que el código funciona y no es
mucho más lento en x86.

| | Python (FastAPI + onnxruntime) | Go puro |
|---|---|---|
| Imagen | 675 MB | **168 MB** descomprimida · **93 MB** al transferir (`docker save`) |
| RSS tras cargar (`VmRSS` en /proc) | ~481 MB (`docker stats` 452–465 MiB) | **72 MB** |
| RSS tras 200–500 inferencias | ~481 MB | **79 MB** (`RssAnon` 10 MB; el resto son las páginas del modelo mapeado) |
| `docker stats` (excluye caché de archivos) | 452–465 MiB | 14 → 26 MiB |
| Arranque (`docker run` → `/salud` 200) | ~1,6 s | **0,31 s** (carga del modelo 40–90 ms, mmap) |
| Latencia HTTP, 1 cliente | p50 **4,0–4,4 ms**, p95 5,8–6,8 ms | p50 **22–24 ms**, p95 **33–38 ms** |
| Latencia HTTP, 4 clientes a la vez | p50 6 ms, p95 45 ms, 428 pet/s | p50 44 ms, p95 63–66 ms, 88 pet/s |
| Solo la red, 1 hilo / 2 hilos, **macOS nativo** | — | p50 21,4 / **12,9** ms · p95 33,4 / 21,6 ms |
| Solo la red, 1 / 2 hilos, linux/arm64 en Docker | — | p50 21,3 / 20,4 ms · p95 31,5 / 31,1 ms |
| Solo la red, 1 / 2 hilos, linux/**amd64 emulado** | — | p50 36,6 / 33,8 ms · p95 62,1 / 48,0 ms |

(«Solo la red» = `IK_MEDIR=1 go test -v -run Latencia ./paridad/`: tokenizer + red sobre las 354 frases de prueba, 13,6 tokens de media con «query: » y los especiales.)

Lectura honesta:

* **Go es ~5–6 veces más lento que onnxruntime** (22 ms frente a 4 ms): onnxruntime usa kernels int8 con SIMD (`sdot`/VNNI) y Go puro no tiene SIMD. Aun así
  cumple de sobra el objetivo (**p95 < 300 ms**: 33–38 ms aquí, 62 ms con x86 emulado) y queda 40× por debajo del timeout de 1,5 s del cliente PHP.
* **RAM**: 79 MB frente a 481 MB (**−84 %**). Objetivo < 250 MB: cumplido con margen. El techo teórico es ~180 MB: si el bot llega a tocar todas las filas
  del vocabulario de 250.002 tokens, las páginas de embeddings (96 MB) se hacen residentes; en la práctica son unos pocos MB. Esas páginas son de archivo
  mapeado: el kernel puede recuperarlas, no provocan OOM.
* **Con 2 hilos no siempre se gana**: nativo, 21 → 13 ms; dentro de la VM de Docker Desktop, nada (los despertares de hilo cuestan mucho allí). En el EC2 (KVM) es
  probable que se parezca más al nativo, pero **no está medido**. Por eso `EMBED_HILOS=2` es el valor por defecto (nunca empeora) y se puede bajar a 1.
* Bajo carga (4 clientes) el Go rinde 88 pet/s en este Mac; el tráfico real del bot son unos pocos mensajes por minuto.
* En un t3.small con créditos de CPU agotados (20 % garantizado) cada inferencia tardaría más; incluso 10× peor (~300 ms) cabe en el 1,5 s.

## 6. Operación

Variables de entorno de `/ikembed`: `EMBED_DIR` (`/modelo`), `EMBED_ADDR` (`:8000`), `EMBED_HILOS` (hilos de cálculo por inferencia, 2), `EMBED_CUPO`
(inferencias simultáneas, 2; el resto espera), `EMBED_ACTIVAS` (ruta de un `activas.json` para sobreescribir la lista horneada), `GOMEMLIMIT` (200MiB, solo del heap).

Local (ya configurado en `local-ik/compose.yaml`; el servicio `embed` ahora es el Go, en `127.0.0.1:18523`, y el Python queda como `embed-py`
en `127.0.0.1:18524` bajo el perfil `python`):

```bash
docker compose -p ik-tienda -f local-ik/compose.yaml --env-file local-ik/.env up -d --no-deps --build embed
docker compose -p ik-tienda -f local-ik/compose.yaml --env-file local-ik/.env --profile python up -d --no-deps --build embed-py   # solo para comparar
python3 bot-embed/tests/medir_servicio.py http://127.0.0.1:18523        # frases + latencia
python3 bot-embed/tests/medir_carga.py http://127.0.0.1:18523 4 50       # 4 clientes
docker exec ik_tienda_backend php tests/manual/embedding_probar.php      # cliente PHP real contra el servicio
```

Pruebas Go (`cd bot-embed/go && go test ./...`): paridad del tokenizer (3.002 casos) y de los vectores/intenciones (prueba, entrenamiento, bordes), matmul empaquetado contra
la referencia ingenua, `DynamicQuantizeLinear`, atajo de cantidad contra Python, contrato HTTP, concurrencia (8 goroutines dan los mismos vectores que en serie) y que el
resultado no depende del número de hilos. `IK_MEDIR=1` activa la medición de latencia. (`-race` no aplica: exige cgo.)

## 7. Reentrenar

Igual que antes — todo en Python: editar `data/entrenamiento.jsonl` (o `data/generar.py`), y reconstruir. `Dockerfile.go` vuelve a entrenar, vuelve a medir contra la prueba (aborta
si el macro-F1 < 0,70) y vuelve a exportar; no hay que tocar Go. Para redecidir las intenciones activas: `python -m app.evaluar --decidir --escribir-activas` como en `INFORME.md §6`;
`activas.json` se hornea en `clasificador.json` al exportar (o se sobreescribe en caliente con `EMBED_ACTIVAS`). Si algún día un modelo nuevo tuviera pesos fuera de ±64 o dimensiones distintas,
`exportar_go.py` se niega con un mensaje (el empaquetado de 3 carriles no sirve) en vez de producir basura silenciosa. La variante fp32 (`e5-small`) no está soportada por el exportador.

## 8. Activar en producción (NO ejecutado — requiere el sí explícito del dueño)

El bloque `ik_embed` de `despliegue-ik/compose.prod.yml` sigue **comentado**; ya apunta a la imagen Go y a `mem_limit: 256m`. Pasos, sin ejecutar:

1. En el Mac: `docker build -f bot-embed/Dockerfile.go --platform linux/amd64 -t localhost/ik-embed-go:latest bot-embed` y `docker save localhost/ik-embed-go:latest | gzip | ssh <servidor> 'gunzip | sudo docker load'` (93 MB).
2. Descomentar `ik_embed` y levantarlo SOLO: `sudo docker compose -p import-king up -d --no-deps ik_embed` (nombrar el servicio y `--no-deps`: el proyecto comparte nginx/postgres con otras cosas).
3. Comprobar sin enviar nada: `curl` a `/salud` desde la red `ik` y `sudo docker exec ik_tienda_backend php tests/manual/embedding_probar.php` (con `EMBED_URL` ya puesto en un contenedor de prueba, o tras el paso 4).
4. Descomentar `EMBED_URL: http://ik_embed:8000` en `ik_backend` y recrear SOLO el backend. Sin `EMBED_URL` el bot ni lo llama; si el servicio cae, el cliente PHP lo olvida 30 s.
5. Seguir midiendo en sombra (`activa` en la traza), como recomienda `INFORME.md`: el bot (`Motor.php`) todavía **no llama** a `Embedding`.

Rollback: parar `ik_embed` y volver a comentar `EMBED_URL`; el backend sigue con sus reglas.

## 9. Limitaciones y riesgos conocidos

* **No es bit-exacto** (§4): ~0,3 % de las frases cambian de intención top-1 y ~1 % cruza un umbral de `activa`; siempre casos de baja confianza. Si algo exigiera reproducibilidad exacta con el Python, no se
  conseguiría sin reimplementar los kernels de onnxruntime.
* **Rendimiento en x86 real sin medir.** Las cifras son de un Mac; la de amd64 es emulada. Lo más probable es 25–60 ms por frase en el t3.small; lo que está medido es que
  el código amd64 compila, arranca y da los mismos vectores (coseno medio 0,999481).
* **Grafemas**: las tablas de UAX #29 vienen del módulo `regex` de Python (Unicode más nuevo que el de `tokenizers`); solo difieren caracteres asignados muy recientemente. Cubierto con 43.000 cadenas
  de prueba sin diferencias, pero el fuzzing no es una prueba formal. GB9c (conjuntos consonánticos índicos) está implementado y probado con devanagari.
* **Tokens añadidos**: el cargador se niega a arrancar si alguno trae `normalized/lstrip/rstrip/single_word` (hoy ninguno los usa).
* **Entrada con UTF-8 inválido**: no cubierta (el JSON de entrada ya llega decodificado; los bytes inválidos se leen como U+FFFD).
* El cuerpo de los errores 422 no replica el de FastAPI; el código de estado sí.
* `ms` de la respuesta mide tokenizer + red + cabeza, como en Python; no incluye HTTP.
* Las pruebas necesitan los artefactos (`exportar.sh`, ~7 min la primera vez por la descarga y el entrenamiento); sin ellos se saltan en vez de fallar.
* `bot_king_evaluar.php` (94/94) y `bot_king_memoria.php` (24/24) **no llaman al servicio** (el motor aún no usa `Embedding`), así que su resultado no depende de este cambio; `embedding_probar.php`
  es la prueba real del cliente PHP contra el Go (10/10). En una ejecución aislada `bot_king_memoria.php` dio 23/24 y no se pudo reproducir en 11 ejecuciones posteriores (todas 24/24).

## 10. Optimizaciones pendientes (si hiciera falta más velocidad)

1. Ensamblador Go (NEON en arm64, AVX2 `vpmaddubsw` en amd64) para el producto interno: ×3–5, pero deja de ser «Go puro» y se mantiene por arquitectura.
2. Un equipo de hilos persistente con espera activa corta, para que `EMBED_HILOS=2` rinda también en VM (hoy se paga el despertar de goroutines en cada uno de los ~72 matmuls); costaría CPU en un servidor con créditos.
3. `dot4` en amd64 derrama 5 registros por iteración (el compilador de Go); un `dot4` con estrides constantes para `k=384` y `k=1536` no lo evitó (probado y descartado).
4. `erf` de GELU en float32 con polinomio (hoy `math.Erf` en float64, ~14 % del tiempo a 1 hilo): se descartó para no añadir ruido a la paridad.
