#!/usr/bin/env python3
"""Genera data/entrenamiento.jsonl (determinista, semilla fija).

    python3 data/generar.py            # reescribe entrenamiento.jsonl junto a este archivo
    python3 data/generar.py --ampliar  # + la ampliación del 20-10 (nombres reales de Armaf y hallazgos; ver INFORME.md §8)

Cómo se arma cada intención:
  1. SEMILLAS: frases escritas a mano como las escribe un cliente peruano por WhatsApp (minúsculas, sin tildes a
     veces, «xfa», «ps», «bro», audios transcritos). Pueden llevar huecos: {P} = nombre de perfume (con sus
     errores de tipeo), {N} = cantidad, {DNI}/{CEL} = números sintéticos, {AG} = ciudad.
  2. Se expanden: cada semilla con hueco sale con varios perfumes distintos.
  3. Envolturas (saludo delante, muletilla detrás) y «ruido de dedo» (sin tildes, sin «¿», letra repetida,
     letra comida, «q» por «que»…) con probabilidad fija. Algunas intenciones no admiten envoltura (un «6» sigue
     siendo «6»; un «hola» solo es un saludo).
  4. Se desduplica por texto normalizado y se corta en el objetivo de cada intención.

`grupo` = id de la semilla de origen: la validación cruzada agrupa por él para que dos variantes de una misma
frase nunca caigan una en entrenamiento y otra en validación (si no, la CV sale inflada).

NO hay datos reales: nombres, DNI y celulares son sintéticos (los DNI empiezan por 1234, los celulares por 9000).
El conjunto de PRUEBA (prueba.jsonl) se escribe aparte, a mano, con otra redacción, y no pasa por aquí.
"""
from __future__ import annotations

import json
import os
import random
import re
import sys
import unicodedata

SEMILLA = 20261019
AQUI = os.path.dirname(os.path.abspath(__file__))

# Perfumes y como los escribe la gente. NO incluye los que se reservan para la prueba (Fakhar, Ameer, Eclaire,
# Supremacy, Raghba, Oud for Glory, Badee, Sublime): así la prueba mide si el modelo generaliza a nombres nuevos.
PERFUMES = [
    "hawas ice", "hawas kobra", "hawas cobra", "hawas verde", "hawas diva", "hawas malibu", "hawas tropical", "hawas black",
    "hawas", "hawaz ice", "jawas ice", "hawas ice freeze", "khamrah", "khamra", "khamrah qahwa", "kamra", "yara", "yara pink",
    "yara elixir", "yara rosado", "asad", "asad bourbon", "azad", "odyssey", "odissey", "odyssey aqua", "odyssey mandarin sky",
    "mandaryn sky", "mandarin elixir", "mandarin sky", "hayaati", "haya", "yumyum", "yum yum", "club de nuit", "club de nuit elixir",
    "club de nuit intense", "beach party", "arabian sky", "eter arabian sky", "amber oud gold", "amber oud", "nitro wite",
    "nitro white", "9pm", "9 pm nigth", "liquid brun", "jasoor", "set eclaire", "set yara", "bade'e al oud", "ana abiyedh",
    "la vida es bella arabe", "the kingdom", "fakhar rose",
]
PERFUMES = [p for p in PERFUMES if not any(x in p for x in ("fakhar", "eclaire", "bade'e"))]

NOMBRES = ["juan perez", "maria quispe", "carlos ramos", "luz flores", "pedro huaman", "ana torres", "jose mamani", "rosa diaz"]
CIUDADES = ["arequipa", "cusco", "trujillo", "piura", "huancayo", "chiclayo", "iquitos", "tacna", "ayacucho", "puno", "ica", "cajamarca"]

PRE = ["", "", "", "", "hola", "hola buenas", "buenas", "buenas tardes", "buen dia", "oye", "disculpa", "mano", "bro", "causa", "mi king",
       "rey", "amigo", "oe", "hola mi king", "buenas noches", "una consulta", "consulta", "ps", "hola bro", "hola mano", "ey"]
POST = ["", "", "", "", "", "xfa", "porfa", "pe", "ps", "mano", "bro", "gracias", "mi king", "rey", "x favor", "causa", "?", "pe mano",
        "plis", "por favor", "gracias mano", "xfa mi king"]
# Envolturas que NO se aplican (la frase ya es corta y exacta o cambiaría de sentido).
SIN_PRE = {"saludo", "cantidad", "desconocido", "menu", "gracias"}
SIN_POST = {"saludo", "cantidad", "desconocido", "gracias"}

# ─────────────────────────────── SEMILLAS ───────────────────────────────
S: dict[str, list[str]] = {}

S["saludo"] = [
    "hola", "holaa", "holi", "buenas", "buenos dias", "buenas tardes", "buenas noches", "hola buenas", "hola buenas tardes",
    "hola mi king", "hola king", "wenas", "hello", "hola que tal", "hola buen dia", "buenas buenas", "hola amigo", "hola rey",
    "hey hola", "ola", "hola bro", "hola mano", "saludos", "buen dia", "holaaa", "hola buenas noches", "hola como estan",
    "buenas, como estan", "hola a todos", "hola de nuevo", "hola, buenos dias", "ey hola", "hola hola", "buenas tardes mi king",
    "hola que tal todo", "buenos dias mi king", "hola bendiciones", "holis", "hola ustedes", "buenas noches rey",
]

S["menu"] = [
    "menu", "el menu", "mandame el menu", "pasame el menu", "opciones", "que opciones hay", "ver opciones", "muestrame las opciones",
    "ayuda", "necesito ayuda", "ayudame", "inicio", "volver al inicio", "volver al menu", "regresar al menu", "menu principal",
    "que puedo hacer aqui", "que puedes hacer", "en que me puedes ayudar", "que servicios tienen", "que opciones tienen",
    "mandame las opciones otra vez", "quiero ver el menu", "el menu porfa", "las opciones xfa", "me das el menu", "otra vez el menu",
    "empezar de nuevo", "volver a empezar", "principal", "mostrar menu", "quiero volver al menu principal", "no entendi, mandame las opciones",
    "dame las opciones que hay", "que cosas puedo pedir por aqui", "como uso esto, que opciones hay", "ayuda xfa", "menu pe",
    "mandame de nuevo las opciones", "las opciones de nuevo",
]

S["stock_lista"] = [
    "que tienes en stock", "que perfumes tienen", "que hay disponible", "lista de stock", "mandame la lista de stock", "pasame la lista de perfumes",
    "que perfumes manejan", "quiero ver el catalogo", "mandame el catalogo", "el catalogo xfa", "que tienen disponible ahorita",
    "que hay en stock hoy", "lista de precios y stock", "pasame todo lo que tienes", "que me ofreces", "que vendes", "que venden",
    "que stock tienes", "stock disponible", "cual es el stock", "que perfumes hay hoy", "tienes lista de lo que hay", "mandame la lista completa",
    "que modelos tienen", "cuales perfumes tienen disponibles", "quiero ver todo lo que tienes", "muestrame lo que tienes", "que hay ahorita en lima",
    "mandame lo que hay en stock", "que tienes para entrega inmediata", "cuales son los perfumes que tienen", "pasame el stock actual",
    "que productos tienen", "que perfumes arabes tienen", "lista de perfumes disponibles", "tienes catalogo", "me pasas el catalogo de perfumes",
    "que hay en la tienda", "stock de hoy", "que perfumes hay para entrega inmediata", "mandame la lista de lo que hay pe",
    "que tienen en stock ahorita", "que trabajan", "que marcas manejan y que hay",
]

S["stock_consulta"] = [
    "tienes {P}", "tienen {P}", "hay {P}", "tienes {P}?", "hay stock de {P}", "te queda {P}", "quedan {P}", "tienen {P} disponible",
    "tienes el {P}", "tienes el {P} en stock", "ya tienes {P}", "aun tienes {P}", "todavia hay {P}", "manejas {P}", "venden {P}",
    "vendes {P}", "quiero {P}", "quisiera {P}", "necesito {P}", "busco {P}", "dame {P}", "me das {P}", "me separas {P}", "separame {P}",
    "tienes {P} o {P}", "{P} hay", "{P} tienes", "{P} disponible", "{P} en stock", "hay {P}? xfa", "tienen el {P} original", "tienes {P} nuevo",
    "me interesa el {P}", "estoy buscando el {P}", "habra {P}", "tendras {P}", "me queda {P}? cuantos hay", "cuantos {P} te quedan",
    "cuantas unidades de {P} tienes", "tienes {N} de {P}", "necesito {N} {P}", "quiero {N} {P}", "llevo {N} {P}", "ponme {N} {P}",
    "dame {N} {P} pe", "alguno de {P}", "el {P} sigue disponible", "ya llego el {P}", "no te quedara {P}", "mandame {P}",
    "tienes algo de {P}", "tienes algun {P}", "hay del {P}", "me puedes conseguir {P}", "con que {P} cuentas", "cuentas con {P}",
    "aun queda {P}", "de {P} que tienes", "tienes {P} grande", "tienes el {P} de 100ml", "tienes {P} o ya se agoto",
    "se agoto el {P}", "se acabo el {P}", "ya no hay {P}", "{P} aun hay stock", "oye tienes {P}", "tienes lattafa", "tienes algo de armaf",
    "tienes algo de rasasi", "hay de lattafa", "tienen perfumes de afnan", "tienes algo de al haramain", "tienes {P} y {P}",
    "quiero llevar {P}", "me interesa {P} y {P}", "ando buscando {P} tienes",
]

S["precio_consulta"] = [
    "a cuanto el {P}", "a cuanto esta el {P}", "cuanto cuesta {P}", "cuanto sale el {P}", "cuanto vale {P}", "precio de {P}", "precio del {P}",
    "que precio tiene {P}", "cual es el precio de {P}", "a como el {P}", "a como esta {P}", "por cuanto sale {P}", "cuanto es el {P}",
    "{P} a cuanto", "{P} cuanto", "{P} precio", "{P} a como", "cuanto cuestan los {P}", "el {P} cuanto cuesta", "me dices el precio de {P}",
    "pasame precio de {P}", "mandame el precio del {P}", "precio {P} xfa", "cuanto el {P} y el {P}", "a cuanto {P} y {P}",
    "a cuanto estan los perfumes", "que precios manejan", "cuanto cuestan sus perfumes", "me pasas los precios", "lista de precios",
    "mandame la lista de precios", "cuanto sale cada perfume", "a cuanto los vendes", "cuanto me cuesta {P}", "cuanto me sale {P}",
    "cuanto seria {P}", "cuanto seria por {N} de {P}", "cuanto sale {N} {P}", "a cuanto salen {N} {P}", "precio por {N} unidades de {P}",
    "{P} a cuanto lo tienes", "a cuanto tienes el {P}", "en cuanto esta el {P}", "en cuanto me dejas el {P}", "cuanto el {P} por unidad",
    "precio unitario del {P}", "y el {P} a cuanto", "y el {P}? cuanto", "y cuanto el {P}", "oye a cuanto el {P}", "cuanto cobras por {P}",
    "cuanto estas vendiendo {P}", "cuanto esta el {P} hoy", "precio actual de {P}", "el precio de {P} sigue igual", "cuanto es {P} al por menor",
    "que precio tienen los {P}", "cuanto estan los {P}", "dime el precio del {P} xfa", "me cotizas {P}", "cotizame {P}", "cotizacion de {P}",
    "cotizame {N} {P}", "necesito precio de {P} y {P}", "cuanto para llevar {P}", "valor del {P}", "costo del {P}", "que costo tiene {P}",
    "cuanto cuesta el {P} por docena", "a cuanto el ciento de {P}", "cuanto por mayor el {P}", "precio por mayor de {P}",
]

S["mayorista_minimo"] = [
    "cual es la compra minima", "compra minima", "cual es el pedido minimo", "desde cuantas unidades es mayorista", "a partir de cuantos es mayorista",
    "a partir de cuantas unidades hay precio mayorista", "cuanto es lo minimo que puedo comprar", "minimo de compra", "cuantas unidades minimo",
    "cuantas unidades como minimo", "venden por mayor", "tienen precio por mayor", "precio mayorista", "tienes precio de mayorista",
    "manejan mayorista", "vendes al por mayor", "desde cuantos hay descuento por mayor", "con cuantos ya es por mayor", "desde 2 unidades es mayorista",
    "se puede comprar 1 solo", "puedo comprar solo uno", "venden de uno o solo por docena", "hay minimo de compra", "cual es el minimo para mayorista",
    "cuantos perfumes tengo que llevar para precio mayorista", "cuantos tengo que llevar para que me salga mas barato", "desde que cantidad es por mayor",
    "cantidad minima de pedido", "cual es la cantidad minima", "tengo que comprar un minimo", "hay compra minima", "el minimo es 1 o 2",
    "desde cuantas unidades me lo dejas a precio de mayor", "venden por unidad o solo por mayor", "mayorista desde cuanto", "precio por mayor desde cuantos",
    "quiero comprar por mayor, cual es el minimo", "es obligatorio llevar varios", "puedo llevar solo 1 o es minimo 6", "cual es el minimo en la web",
    "a partir de cuanto se considera mayorista", "cuantos minimo para el precio mayorista",
]

S["como_funciona"] = [
    "como funciona", "como funciona todo esto", "como es el proceso", "como compro", "como hago un pedido", "como hago mi pedido", "como pido",
    "quiero hacer un pedido", "quiero comprar, como es", "primera vez que compro, como funciona", "es mi primera vez", "como se compra",
    "como trabajan", "que necesito para comprar", "como es la compra", "me explicas como es", "explicame como funciona", "como es el sistema",
    "como es la dinamica", "link del grupo", "pasame el link del grupo", "tienen grupo de whatsapp", "como me uno al grupo", "como entro a la comunidad",
    "hay comunidad", "paso a paso para comprar", "cual es el paso a paso", "como hago para comprar", "como se hacen los pedidos", "donde hago el pedido",
    "los pedidos son por la web", "como pido por la pagina", "quiero empezar a comprarles, como es", "soy nuevo, como funciona", "recien los conozco, como es la compra",
    "como es lo de la tienda web", "como hago para pedir desde la pagina", "que tengo que hacer para comprar", "como funciona la web", "hola quiero comprar, como es el tramite",
    "explicame el proceso porfa", "como es que trabajan ustedes",
]

S["confianza"] = [
    "tienes evidencia de entregas", "tienes pruebas de que entregas", "tienen fotos de entregas", "me mandas fotos de pedidos entregados", "videos de entregas",
    "tienes testimonios", "tienes referencias", "es confiable", "son confiables", "es seguro comprar aqui", "es seguro depositar", "no es estafa verdad",
    "me da miedo depositar", "me da desconfianza", "tengo miedo de que no llegue", "como se que no es estafa", "como se que me van a cumplir",
    "son originales", "los perfumes son originales", "es original", "son originales los perfumes", "tienen garantia", "hay garantia",
    "ya me han estafado antes, que garantia tengo", "me pueden mostrar entregas anteriores", "has entregado a provincia", "tienes clientes en provincia que hayan recibido",
    "demuestrame que cumples", "tienes alguna evidencia", "alguna prueba de que son serios", "no vaya a ser fraude", "es verdad que entregan", "tienen tiendas fisicas",
    "tienen local", "quien me garantiza que llega", "puedo confiar en ustedes", "alguien que haya comprado y recomiende", "tienes opiniones de clientes",
    "cuanto tiempo tienen vendiendo", "hace cuanto venden", "estan registrados o son informales", "tienen ruc", "me vendes algo falsificado o no",
]

S["preventa_info"] = [
    "como va la preventa", "hay preventa", "info de la preventa", "de que trata la preventa", "como es la preventa", "cuando cierra la preventa",
    "hasta cuando es la preventa", "aun puedo entrar a la preventa", "todavia puedo en la preventa", "sigue abierta la preventa", "aun hay preventa",
    "todavia hay preventa", "aun se puede", "aun estoy a tiempo", "dime que aun puedo", "aun puedo", "cuanto es la separacion", "cuanto es el adelanto",
    "de cuanto es el adelanto de la preventa", "cuando llegan los de la preventa", "cuando llega la preventa", "en que fecha llega la preventa",
    "mandame el flyer de la preventa", "pasame el flyer", "el flyer de la preventa", "que perfumes hay en la preventa", "que trae la preventa",
    "cuando es la fecha de pago total", "hasta cuando tengo para pagar el saldo", "que pasa si no pago el saldo de la preventa", "pierdo mi separacion si no completo",
    "cuales son las condiciones de la preventa", "cuanto hay que separar", "que porcentaje se separa", "ya cerro la preventa", "abrieron preventa",
    "cuando abren la proxima preventa", "habra otra preventa", "hay alguna preventa abierta", "cuando sale la preventa", "me cuentas de la preventa",
    "como funciona lo de separar", "aun puedo separar",
]

S["preventa_unirse"] = [
    "quiero separar {N} {P}", "quiero entrar a la preventa", "me sumo a la preventa", "me apunto a la preventa", "me apunto", "anotame en la preventa",
    "anotame {N} {P}", "separame {N} {P} de la preventa", "quiero separar", "quiero separar mi pedido", "voy a separar {N} {P}", "dame {N} {P} de la preventa",
    "puedo pagar todo de una vez", "puedo pagar todo de una", "si pago todo igual entro", "igual entro si pago todo", "entro igual pagando todo",
    "pago el total de una vez para la preventa", "quiero pagar completo la preventa", "quiero separar con el adelanto {N} {P}", "me anoto en la preventa con {N} {P}",
    "ya quiero entrar a la preventa, que hago", "como hago para entrar a la preventa", "quiero participar en la preventa", "quiero entrar, a que numero yapeo",
    "separo {N} {P} y deposito ahora", "reservame {N} {P}", "apartame {N} {P}", "me separas {N} {P} xfa", "quiero apartar {N} {P} para la preventa",
    "voy a pagar la separacion", "ya hice la separacion de {N} {P}", "quiero asegurar mi pedido de la preventa", "dame {N} {P}, a que numero yapeo",
    "listo me sumo, dame {N} {P}", "para la preventa quiero {N} {P}", "pago la separacion de {N} {P} ahorita", "quiero reservar para la preventa",
    "necesito separar {N} {P} hoy", "me quiero unir a la preventa", "pasame los datos para separar",
]

S["consolidado_info"] = [
    "que consolidado tienes", "hay consolidado", "info del consolidado", "como es el consolidado", "como funciona el consolidado", "cuando cierra el consolidado",
    "hasta cuando es el consolidado", "cuando cierran el consolidado", "que consolidado hay ahorita", "cuando abren el siguiente consolidado", "habra otro consolidado",
    "que es el consolidado", "de que trata el consolidado", "como pido en el consolidado", "como compro por consolidado", "como es lo de zimax",
    "como es la compra por zimax", "hay consolidado zimax", "cuanto es el recargo del consolidado", "cuanto cobran por perfume en el consolidado",
    "cuanto demora el consolidado en llegar", "cuando llega el consolidado", "pasame el catalogo del consolidado", "el link del catalogo del proveedor",
    "como es lo de la aduana", "pasa por aduana el consolidado", "traen perfumes de disenador en el consolidado", "hay perfumes de disenador por consolidado",
    "como es eso de la compra conjunta", "que dia cierra el consolidado", "a que hora cierra el consolidado", "el consolidado es en dolares", "consolidado como es",
    "me explicas el consolidado", "quiero entrar al consolidado, como es", "info consolidado xfa", "hay compra conjunta", "que proveedor es el consolidado",
    "ya cerro el consolidado", "aun puedo entrar al consolidado", "como va el consolidado",
]

S["consolidado_pedido"] = [
    "ya escogi mi seleccion del consolidado", "ya elegi mis perfumes del consolidado", "te mando mi seleccion del consolidado", "aqui esta mi pdf del consolidado",
    "ya descargue mi seleccion en pdf", "te envio mi pdf", "mi pedido del consolidado", "este es mi pedido del consolidado", "te paso mi seleccion", "ya baje mi pdf del catalogo",
    "mi lista del consolidado es esta", "ya arme mi pedido en el catalogo", "ya hice mi seleccion en el catalogo del proveedor", "adjunto mi pdf con lo que escogi",
    "mira lo que escogi del catalogo", "ya escogi mis perfumes en el catalogo, aqui va el pdf", "esta es mi seleccion final del consolidado", "te mando el pdf con mi pedido",
    "listo ya escogi, te mando el pdf", "mi seleccion en pdf del consolidado", "ya tengo mi lista del consolidado", "te mando lo que escogi del consolidado",
    "ya termine de escoger, te lo mando", "aqui mi pedido del catalogo de zimax", "te envio la seleccion que baje", "mi pdf del catalogo zimax",
    "ya elegi del catalogo del consolidado, como sigo", "mande mi pdf", "te acabo de mandar mi seleccion", "revisa mi seleccion del consolidado porfa",
    "ya hice mi pedido del consolidado, que sigue", "esta es mi seleccion, me la cotizas", "cotizame mi seleccion del pdf", "cuanto sale mi seleccion del consolidado",
    "te adjunto mi seleccion de zimax", "pedido del consolidado listo", "ya escogi lo mio en el consolidado", "mi pdf esta listo",
    "te mande mi pdf del consolidado, confirmame", "confirmame mi seleccion del consolidado", "ya descargue el pdf, que hago ahora",
]

S["consolidado_dni"] = [
    "tengo {N} dni", "solo tengo {N} dni", "tengo {N} dnis", "puedo mandar {N} dni", "te mando {N} dni", "tengo dni de {N} personas", "solo tengo dni mio",
    "cuantos dni necesito", "cuantos dni tengo que mandar", "un dni por cada 4 unidades?", "por que piden dni", "para que es el dni del consolidado",
    "llevo {N} unidades, cuantos dni necesito", "son {N} perfumes, cuantos dni son", "pedi {N} unidades, cuantos dni", "me falta un dni",
    "no tengo mas dni", "solo tengo mi dni, me alcanza", "mi hermano me presta su dni", "puedo usar el dni de mi mama", "el dni va por los dos lados",
    "te mando la foto del dni por ambos lados", "aqui esta mi dni por delante y por detras", "ahi te va mi dni", "mando foto de mi dni y el de mi esposa",
    "llevo {N} y tengo {N} dni, esta bien", "con {N} dni cuantos perfumes puedo llevar", "si llevo {N} perfumes necesito {N} dni?",
    "para {N} unidades cuantos dni", "se necesita dni para el consolidado", "el dni es obligatorio en el consolidado", "como completo el dni que me falta",
    "cuantos dni piden por perfume", "dni por unidades del consolidado", "mande {N} dni, falta alguno", "ya te envie mis dni del consolidado",
    "tengo un solo dni y pedi {N} unidades", "falta dni para mi pedido del consolidado",
]

S["remate_info"] = [
    "tienes remates", "hay remates", "que remates hay", "manda lista de remate", "pasame la lista de remates", "lista precio remate", "a que hora lanzas los remates",
    "cuando lanzas los remates", "cuando sale el remate", "hay remate hoy", "remate de hoy", "quiero ver los remates", "mandame los remates", "que hay en remate",
    "los remates a cuanto estan", "precios de remate", "perfumes en remate", "hay liquidacion", "tienen liquidacion de perfumes", "que saldos tienen",
    "hay saldos", "lotes en remate", "hay lotes baratos", "tienes lotes a precio bajo", "avisame cuando haya remate", "avisame cuando saques remates",
    "quiero los remates antes que el grupo", "me das prioridad en el remate", "cuando es el proximo remate", "hay remate esta semana", "remate de perfumes",
    "perfumes rematados", "dame la lista del remate xfa", "manda el remate", "ya salio el remate", "que remate tienes", "tienes algo en remate",
    "los remates cuando los publicas", "cuando publicas el remate", "lista de remates actual",
]

S["envio_info"] = [
    "hacen envios", "envian a provincia", "envian a {AG}", "hacen envio a {AG}", "como es el envio", "como envian", "por donde envian", "envian por shalom",
    "envian por olva", "envian por agencia", "cuanto cuesta el envio", "cuanto sale el envio a {AG}", "cuanto demora el envio", "cuanto tarda en llegar",
    "cuando llega a {AG}", "en cuantos dias llega", "a donde envian", "hacen delivery", "tienen delivery en lima", "puedo recoger en tienda", "se puede recoger",
    "donde recojo mi pedido", "donde es el recojo", "direccion para recoger", "recojo en almacen", "tienen almacen donde recoger", "el envio es gratis",
    "envio gratis", "cobran el envio", "quien paga el envio", "el envio lo pago yo", "que agencias manejan", "con que agencia envian", "llegan a mi ciudad",
    "envian a todo el peru", "hasta donde llegan", "mandan a {AG}", "mandan a provincia", "como llega a provincia mi pedido", "cuanto cobra shalom a {AG}",
    "hay envios a {AG}", "despachan a {AG}", "envian los fines de semana", "cuando despachan los pedidos", "los envios salen todos los dias",
]

S["envio_datos"] = [
    "{NOM} dni {DNI} cel {CEL} shalom {AG}", "nombre {NOM} dni {DNI} cel {CEL} agencia shalom {AG}", "{NOM}, {DNI}, {CEL}, shalom {AG}",
    "mis datos: {NOM} dni {DNI} cel {CEL}", "nombre completo {NOM} dni {DNI} celular {CEL} agencia shalom de {AG}", "{NOM} {DNI} {CEL} agencia {AG}",
    "1. {NOM} 2. {DNI} 3. {CEL} 4. shalom {AG}", "nombre: {NOM}\ndni: {DNI}\ncel: {CEL}\nagencia: shalom {AG}", "datos de envio: {NOM} dni {DNI} {CEL} shalom {AG}",
    "mi dni es {DNI} y mi cel {CEL}, enviar a shalom {AG}", "me lo mandas a nombre de {NOM} dni {DNI} shalom {AG}", "envialo a {AG} agencia shalom a nombre de {NOM} dni {DNI}",
    "shalom {AG} {NOM} {DNI} {CEL}", "agencia shalom {AG}, a nombre de {NOM}, dni {DNI}, cel {CEL}", "{NOM} - {DNI} - {CEL} - shalom {AG}",
    "para el envio: {NOM}, dni {DNI}, celular {CEL}, agencia {AG}", "recoge {NOM} dni {DNI} en shalom {AG}", "mandalo a shalom {AG}, recoge {NOM} con dni {DNI}",
    "mis datos para el envio {NOM} {DNI} {CEL} {AG}", "dni {DNI} cel {CEL} {NOM} agencia shalom {AG} direccion av principal", "ahi van mis datos de envio: {NOM}, {DNI}, {CEL}, {AG}",
    "nombre {NOM} / dni {DNI} / cel {CEL} / agencia shalom {AG}", "ya te paso los datos: {NOM} dni {DNI} cel {CEL} shalom de {AG}", "los datos son {NOM}, {DNI}, {CEL}, shalom {AG}",
    "enviar a nombre de {NOM} dni {DNI} telefono {CEL} agencia {AG}", "{NOM} dni {DNI} telefono {CEL} direccion calle los olivos {AG}", "datos para shalom: {NOM} {DNI} {CEL} {AG}",
    "{CEL} {NOM} {DNI} {AG} shalom", "shalom a {AG}, {NOM}, dni {DNI}", "envio a {AG}: {NOM} dni {DNI} cel {CEL}", "mi nombre es {NOM}, mi dni {DNI}, mi cel {CEL}, agencia shalom {AG}",
    "agencia shalom {AG} dni {DNI} {NOM}", "nombre {NOM} dni {DNI}", "dni {DNI} celular {CEL}", "{NOM} {CEL}", "nombre: {NOM} dni: {DNI} cel: {CEL}",
    "aqui van mis datos {NOM} {DNI} {CEL} shalom {AG}", "datos: {NOM}, dni {DNI}, shalom {AG}, cel {CEL}",
]

S["orden_estado"] = [
    "estado de mi pedido", "en que va mi pedido", "ya salio mi pedido", "donde esta mi pedido", "donde esta mi orden", "como va mi orden", "mi orden es OV01-{ORD}",
    "mi pedido es OV01-{ORD}", "OV01-{ORD}", "ov01-{ORD}", "codigo de mi pedido OV01-{ORD}", "mi codigo es OV01-{ORD}, ya pague", "ya hice mi pedido en la web OV01-{ORD}",
    "ya pague mi pedido", "ya pague, confirmame", "ya pague el pedido, esta confirmado", "confirmame el pago", "me confirmas mi pago", "ya yapee, confirmas",
    "ya deposite, por favor confirma", "ya te transferi", "ya plinee", "ya hice el deposito, valida mi pago", "valida mi pago xfa", "revisa mi pago porfa",
    "ya lo recibieron mi pago", "llego mi pago", "ya aprobaron mi pago", "mi pago ya esta aprobado", "me aprueban el pedido", "ya esta pagado mi pedido?",
    "seguimiento de mi pedido", "quiero saber como va mi pedido", "ya despacharon mi pedido", "cuando sale mi pedido", "ya lo enviaron", "ya enviaron mi orden",
    "hice mi pedido ayer, ya esta listo", "mi pedido ya esta listo", "en que estado esta mi orden", "ya salio el pedido que pague", "no me ha llegado confirmacion de mi pago",
    "pague y no me llega nada", "te pague hace rato, confirmame", "estado de la orden OV01-{ORD}",
]

S["consejo_revender"] = [
    "cuanto le gano a cada perfume", "cuanto puedo ganar por perfume", "cuanto me recomiendas ganar", "a cuanto lo vendo", "a cuanto debo vender el {P}",
    "a cuanto lo revendo", "a como los vendo", "a como puedo vender el {P}", "cual es el margen de ganancia", "que margen me recomiendas", "cuanto de ganancia le pongo",
    "quiero revender, que me recomiendas", "recien empiezo a vender perfumes, consejos", "estoy empezando en esto, dame tips", "tips para vender perfumes",
    "consejos para revender", "como vendo mas rapido", "donde los publico para vender", "donde puedo venderlos", "como vender por tiktok", "hago lives, que me recomiendas",
    "como vendo en tiktok", "como vendo por instagram", "que perfumes se venden mas", "cuales rotan mas para revender", "que me recomiendas para empezar a revender",
    "con cuanto empiezo a revender", "que perfumes me recomiendas para mi primer pedido", "cuantos perfumes compro para empezar", "quiero emprender con perfumes, como inicio",
    "soy emprendedor y quiero vender perfumes, que hago", "cuanto de utilidad deja el {P}", "le gano mucho al {P}", "a cuanto lo vendes tu al publico",
    "a que precio lo venden tus clientes", "que precio le pongo para ganar bien", "ganancia por unidad del {P}", "para revender cual me conviene, el {P} o el {P}",
    "como atraigo clientes para vender perfumes", "que consejo me das para vender", "es rentable revender perfumes", "me conviene revender el {P}",
]

S["pago_datos"] = [
    "a que numero yapeo", "a que numero te yapeo", "a que numero plineo", "numero de yape", "tu yape", "pasame tu yape", "dame el numero de yape",
    "numero de cuenta", "pasame el numero de cuenta", "me das tu cuenta", "tu numero de cuenta bcp", "cuenta bcp", "cci", "numero de cci", "cuenta interbancaria",
    "datos de pago", "pasame los datos de pago", "los datos para depositar", "donde deposito", "donde pago", "donde transfiero", "a que cuenta deposito", "a que cuenta pago",
    "como pago", "como deposito", "como te pago", "formas de pago", "que medios de pago aceptan", "aceptan yape", "aceptan plin", "puedo pagar con tarjeta",
    "a nombre de quien es la cuenta", "la cuenta es a nombre de empresa o persona", "es a persona natural", "el deposito es a empresa o a persona",
    "puedo pagar por transferencia", "pagan en efectivo contra entrega", "se puede pagar contra entrega", "pasame tu plin", "cuenta para depositar xfa",
    "mandame la cuenta para el deposito", "a donde te deposito", "datos para la transferencia", "quiero pagar, pasame los datos", "para yapear a que numero es",
    "la web no me deja subir la captura", "la pagina solo me deja tomar foto, no puedo subir la captura", "no puedo subir el voucher en la web",
]

S["gracias"] = [
    "gracias", "muchas gracias", "gracias mi king", "gracias rey", "gracias mano", "grax", "graciass", "gracias bro", "ok gracias", "listo gracias", "ya gracias",
    "mil gracias", "muchisimas gracias", "gracias por todo", "gracias por la atencion", "gracias por la info", "gracias por responder", "se agradece", "te agradezco",
    "muy amable gracias", "gracias, eso era todo", "gracias, por ahora es todo", "gracias, ya no necesito nada mas", "gracias crack", "gracias causa", "thanks",
    "gracias pe", "ok, gracias mi king", "dale gracias", "perfecto gracias", "genial gracias", "excelente, gracias", "super, gracias", "gracias por tu ayuda",
    "gracias hermano", "gracias, buen dia", "gracias, buena tarde", "gracias, hasta luego", "gracias que estes bien", "gracias, bendiciones", "agradecido mi king",
    "gracias amigo",
]

S["descuento_pedido"] = [
    "dame alguito menos", "me lo dejas mas barato", "nada menos", "algo menos", "un poco menos", "me haces un descuento", "me haces descuento", "hay descuento",
    "tienen descuento", "me haces un precio", "me das un precio especial", "precio especial para mi", "mejor precio", "cual es tu ultimo precio", "ultimo precio",
    "no me bajas un poquito", "bajame un poco", "rebajame un poco", "me rebajas", "me haces una rebajita", "una rebajita", "me lo dejas en {N}0", "me lo dejas a menos",
    "si llevo {N} me haces descuento", "llevo {N} {P}, me haces precio", "si te compro varios me bajas el precio", "por volumen hay descuento", "descuento por mayor",
    "hay descuento por cantidad", "mas barato no puedes", "esta caro, me lo dejas menos", "esta caro, hay algo menos", "estoy comprando harto, hazme precio",
    "soy cliente frecuente, descuento", "por ser cliente antiguo me haces precio", "negociamos el precio", "podemos negociar", "podemos negociar el precio",
    "dejamelo en menos y cierro", "si me lo dejas en menos te compro ahora", "ya pues, rebajame", "ya pues, un descuentito", "descuentito pe", "dame un descuentito",
    "no hay promo", "tienes alguna promocion", "alguna oferta", "oferta por llevar mas",
]

S["saldo_reclamo"] = [
    "cuanto me falta pagar", "cuanto debo", "cuanto es mi saldo", "mi saldo", "cual es mi saldo", "saldo pendiente", "tengo saldo pendiente", "cuanto es lo que me falta",
    "cuanto es lo que debo", "mandame mi saldo", "pasame el cuadro de mi saldo", "cuanto me queda por pagar", "me falta pagar algo", "cuanto me falta para completar",
    "me cobraron de mas", "creo que me cobraron de mas", "me cobraste de mas", "hay un error en mi saldo", "mi saldo no cuadra", "el monto no es el que yo pague",
    "me debes plata", "me debes una diferencia", "te debo algo", "te debo plata", "quedo debiendo algo", "cuanto es la diferencia", "falta una diferencia de pago",
    "hay una diferencia en mi pago", "me falta s/ {N}0, verdad", "mi saldito cuanto es", "quiero saber mi saldito", "dime cuanto tengo que completar", "cuanto tengo que completar",
    "cuanto me sale en total", "cuanto es el total de mi pedido", "el total de lo que debo", "ya complete mi saldo, cuanto me queda", "sobra algo de lo que pague",
    "me sobro plata en el pago", "el cobro esta mal", "me cobraron doble", "cobro doble", "la plata no me cuadra",
]

S["incidencia_envio"] = [
    "no me llego mi pedido", "no me ha llegado mi pedido", "no llego mi paquete", "mi paquete no llega", "mi pedido no aparece en la agencia", "no aparece en shalom",
    "no figura mi paquete en la agencia", "me llego roto", "llego roto el perfume", "llego abierto el paquete", "la caja llego abierta", "llego danado", "llego malogrado",
    "llego a medias mi pedido", "me llego incompleto", "me faltan perfumes", "me falto un perfume", "me falto uno en la caja", "faltan perfumes en mi pedido",
    "me enviaron mal", "me mandaron otro perfume", "me mandaron el equivocado", "me enviaron el perfume equivocado", "llego otro perfume", "se perdio mi paquete",
    "mi paquete se perdio", "se perdio mi encomienda", "mi encomienda no llega", "ya pasaron los dias y no llega", "ya paso una semana y no me llega mi pedido",
    "llego vacio el paquete", "el frasco llego quebrado", "se rompio el frasco", "llego derramado", "una caja llego mal", "tengo un reclamo del envio", "quiero hacer un reclamo",
    "reclamo por mi envio", "el paquete llego mojado", "me llego un perfume distinto al que pedi", "el paquete esta en la agencia pero me dicen que no hay nada",
    "llego solo una caja de dos",
]

S["devolucion"] = [
    "quiero la devolucion", "quiero devolver", "quiero devolver mi pedido", "quiero que me devuelvan mi plata", "quiero mi plata de vuelta", "quiero mi dinero",
    "devuelveme mi plata", "devuelvanme mi dinero", "quiero un reembolso", "reembolso", "necesito un reembolso", "ya no quiero mi pedido", "ya no quiero la compra",
    "ya no quiero el pedido, devuelveme", "quiero anular mi pedido", "anula mi pedido", "anulame la orden", "quiero cancelar mi pedido", "cancela mi pedido",
    "cancelame la orden", "cancelen mi compra", "quiero cancelar mi compra y que me devuelvan", "me arrepenti, quiero devolver", "como hago para devolver el perfume",
    "se puede devolver", "aceptan devoluciones", "hacen devoluciones", "politica de devolucion", "quiero cambiar mi perfume por otro", "quiero un cambio",
    "se puede cambiar el perfume", "puedo cambiar el perfume por otro", "devolucion de la separacion", "quiero que me devuelvan la separacion", "devuelvanme la separacion",
    "me devuelves mi separacion", "ya no voy a comprar, devuelvanme lo que pague", "quiero retirar mi pedido y mi plata", "no quiero el perfume, quiero devolucion",
    "devolucion porfa", "necesito devolver el perfume",
]

S["fuera_alcance"] = [
    "vendes celulares", "tienes iphone", "venden laptops", "tienen zapatillas", "venden ropa", "vendes polos", "tienen relojes", "venden maquillaje", "tienes labiales",
    "venden cremas", "tienes shampoo", "venden comida", "tienen audifonos", "tienes tablets", "tienen consolas", "venden bolsos", "tienes carteras", "venden lentes",
    "venden joyas", "tienes collares", "tienes perfumes de disenador", "tienes one million", "tienes sauvage de dior", "tienes aventus de creed", "tienes invictus",
    "tienes good girl", "tienes bleu de chanel", "tienes el 212", "tienes acqua di gio", "tienes versace eros", "venden perfumes originales de marca",
    "tienes perfumes de carolina herrera", "tienes valentino uomo", "tienes polo ralph lauren", "tienes perfumes de paco rabanne", "tienes yves saint laurent",
    "perfumes de marca europea", "tienes tom ford", "quiero un celular", "busco una laptop", "vendes licor", "venden medicinas", "tienen cigarros",
    "quiero comprar zapatillas", "venden autos", "vendes motos",
]

S["asesor"] = [
    "quiero hablar con un asesor", "quiero hablar con una persona", "pasame con un asesor", "comunicame con un asesor", "necesito un asesor", "necesito hablar con alguien",
    "hablar con el dueno", "quiero hablar con el encargado", "pasame con el encargado", "con el vendedor porfa", "quiero hablar con un humano", "una persona real porfa",
    "no quiero hablar con el bot", "no quiero bot, quiero persona", "eres un robot", "pasame con alguien de verdad", "atencion humana", "agente humano",
    "quiero que me atienda una persona", "que me llame un asesor", "que me atienda el asesor", "asesor", "asesor porfa", "operador", "hablar con operador",
    "quiero poner una queja", "tengo una queja", "libro de reclamaciones", "quiero hablar con el supervisor", "comunicame con el dueno del negocio", "pasame con el jefe",
    "necesito hablar con una persona que me explique mejor", "mejor hablo con una persona", "prefiero hablar con una persona", "puedo hablar con alguien por llamada",
    "quiero que me llamen", "llamame por favor", "me pueden llamar", "quiero hablar con un vendedor", "con quien puedo hablar de mi caso", "quiero que me ayude una persona",
]

S["voucher"] = [
    "ya pague, te mando el voucher", "te mando el voucher", "aqui esta el voucher", "quiero enviar mi voucher", "ya pague quiero enviar mi voucher", "te envio el comprobante",
    "aqui mi comprobante de pago", "voy a mandar la captura del pago", "te mando la captura", "ahi va la captura de mi yape", "te paso la captura del pago", "la captura de mi deposito",
    "mando mi constancia de pago", "aqui esta la constancia", "foto del voucher", "te adjunto el voucher", "adjunto mi pago", "ya pague, aqui esta la captura",
    "ahorita te mando el voucher", "donde te mando el voucher", "a donde mando mi comprobante", "donde envio la captura del pago", "como te mando el voucher",
    "te envio la cap del yape", "te mande la cap", "mande la captura", "ya envie el voucher", "ya te mande mi comprobante", "este es mi voucher", "mi voucher",
    "ya hice el yape, te paso la cap", "ya pague y aqui esta mi constancia", "ya plinee, la captura", "deposite, aqui esta el voucher", "hice el deposito, mando voucher",
    "voucher del pago", "te mando 3 capturas de mis yapes", "te mando las capturas de los yapes", "pague en varios yapes, mando las capturas", "cap del pago",
    "ya pague: enviar voucher", "ya pague, mi voucher esta aqui",
]

S["cantidad"] = [
    "{N}", "{N} nomas", "{N} unidades", "quiero {N}", "dame {N}", "llevo {N}", "ponme {N}", "me llevo {N}", "necesito {N}", "{N} porfa", "{N} xfa", "{N} pe",
    "{N} no mas", "{N} unid", "{N} und", "{N} perfumes", "{N} frascos", "{N} piezas", "{N} de cada uno", "{N} de esos", "mejor {N}", "{N} nomas pe",
    "una", "uno", "dos", "tres", "cuatro", "cinco", "seis", "ocho", "diez", "doce", "una docena", "media docena", "dos docenas", "un par", "un par nomas",
    "una unidad", "dos unidades", "tres unidades", "solo uno", "solo {N}", "solo {N} xfa", "son {N}", "serian {N}", "seria {N}", "unos {N}", "como {N}",
    "{N} para empezar", "{N} de prueba", "me das {N}", "{N} mi king", "{N} bro", "{N} mano", "con {N} esta bien", "{N} y listo",
]

S["charla"] = [
    "jaja", "jajaja", "jajajaja", "jeje", "jejeje", "xd", "xdd", "jsjs", "jaja ya", "jaja ok", "jajaja bueno", "jaja que bueno", "jaja claro", "ok", "oka", "okey", "ya", "ya pues",
    "dale", "listo", "bueno", "vale", "entiendo", "ya entiendo", "claro", "aja", "ah ya", "ahh ok", "mmm", "mmm ya", "si pues", "ya veo", "tranqui", "tranquilo",
    "que tal", "como estas", "como estas?", "que tal todo", "como te va", "como andas", "todo bien?", "como amaneciste", "que tal tu dia", "como te fue hoy",
    "espero que estes bien", "que tengas buen dia", "feliz dia", "feliz tarde", "buen fin de semana", "feliz fin de semana", "que descanses", "buenas noches, que descanses",
    "que bueno", "que bien", "genial", "excelente", "chevere", "que chévere", "bacan", "que bacan", "buenisimo", "estupendo", "jaja eres un crack", "jaja que gracioso",
    "jaja buena", "buena esa", "eres un capo", "ya ves pues", "asi es la vida", "asi nomas es", "uf", "uff que calor", "que cansancio", "ya estoy en la chamba",
    "aqui andamos", "aqui nomas", "aqui trabajando", "aqui chambeando", "todo tranquilo por aqui", "ya salgo del trabajo", "voy a almorzar", "ya voy a comer",
    "me voy a dormir ya", "ya me voy a dormir", "ando de viaje", "estoy en el bus", "estoy manejando", "ahorita estoy ocupado", "luego te escribo", "despues hablamos",
    "mas tarde te escribo", "ahorita no puedo, luego te aviso", "un momento", "espera un toque", "un toque", "dame un toque", "ya vuelvo", "aver", "voy", "ya voy",
    "jaja bro", "jaja mano", "jaja mi king", "jaja ya pues rey", "jaja tienes razon", "tienes razon", "es verdad", "tal cual", "asi es", "exacto", "cierto",
    "que lindo dia", "que frio hace", "hoy hace calor", "ayer cumpli {N} anos jaja", "jaja ya son las {N} y sigo en la chamba", "jaja tengo {N} dias sin dormir bien",
    "jaja ya van {N} dias asi", "que tal tu fin de semana", "descansa", "que te vaya bien", "igualmente", "igual para ti", "para ti tambien", "bendiciones", "dios te bendiga",
    "amen", "saludos a tu familia", "saludos para todos", "un abrazo", "un abrazo grande", "cuidate", "cuidate mucho", "nos vemos", "hasta luego", "chau", "chao", "adios",
    "hasta pronto", "hasta manana", "nos hablamos", "me despido", "eres bien amable", "eres muy buena onda", "que buena onda", "buena onda", "que atento", "muy amable",
]

S["fuera_tema"] = [
    "quien va a ganar las elecciones", "que opinas del presidente", "que opinas de la politica", "todos los politicos son iguales", "el presidente es un ladron",
    "que paso con el congreso", "vas a votar por alguien", "viste las noticias de hoy", "viste lo que paso en lima ayer", "que clima hace en tu ciudad", "va a llover manana",
    "hace mucho calor hoy", "hoy hay tremendo tráfico", "alianza o universitario", "quien gano el partido", "viste el partido de anoche", "peru va a clasificar al mundial",
    "que equipo de futbol eres", "de que equipo eres", "crees que gane la seleccion", "cual es la capital de francia", "cuanto es 15 por 12", "ayudame con mi tarea de matematicas",
    "hazme mi tarea", "escribeme un poema", "cuentame un chiste", "dime un chiste", "cuentame una historia", "dime algo gracioso", "que dia es hoy", "que hora es en japon",
    "como esta el dolar hoy", "cuanto esta el bitcoin", "me recomiendas una pelicula", "que serie me recomiendas", "que musica escuchas", "cual es tu cancion favorita",
    "eres hombre o mujer", "cuantos anos tienes", "donde vives", "tienes novia", "eres soltero", "estas casado", "que haces los fines de semana", "me prestas plata",
    "me prestas dinero", "me das trabajo", "necesito trabajo, tienen vacantes", "buscan personal", "hay vacantes", "me consigues un taxi", "pideme una pizza",
    "me recomiendas un restaurante", "donde puedo comer rico en lima", "necesito un medico", "me duele la cabeza", "tengo gripe, que tomo", "como hago para bajar de peso",
    "como cocino arroz con pollo", "receta de lomo saltado", "reparas computadoras", "me instalas el windows", "hazme una pagina web", "me ayudas a programar",
    "traduceme esto al ingles", "que significa esta palabra", "eres una inteligencia artificial", "que modelo de ia eres", "cuentame de ti", "como te llamas",
    "ctm", "concha tu madre", "eres un estupido", "eres una porqueria", "que asco de servicio", "son unos ladrones", "puta madre", "imbecil", "maldito bot", "callate",
    "vete a la mierda", "no sirves para nada", "eres tonto", "estupido bot", "basura de tienda", "idiota", "mierda de atencion", "que servicio tan malo", "jaja eres un inutil",
    "quiero comprar un terreno", "vendo mi casa, te interesa", "te ofrezco un negocio", "invierte en criptomonedas conmigo", "gana dinero rapido desde casa",
    "tienes cuenta de instagram para seguirte", "sigueme en tiktok", "vota por mi video", "ayudame a cobrar una deuda", "necesito un abogado", "me casaste con tu hermana",
    "mi suegra es insoportable", "mi perro se escapo", "se me malogro el carro", "mi hijo no quiere comer", "viste la novela de anoche", "que opinas del aborto",
    "crees en dios", "que religion eres", "que piensas del gobierno", "el sueldo minimo es una burla", "la policia no sirve", "hay una marcha en el centro hoy",
    "temblo hoy", "temblor en lima", "mañana hay paro de transportistas", "el precio del pollo esta por las nubes", "la gasolina subio otra vez", "el sol esta fuerte hoy",
]

S["desconocido"] = [
    "asdf", "asdfgh", "qwerty", "kjhkjh", "ñlkj", "xxxxx", "zzzz", "hjkl", "aaaa", "oooo", "...", "..", "?", "??", "???", "!!!", "-", "--", "k", "q", "m", "x", "h", "eee",
    "ehh", "emm", "este", "eso", "eso nomas", "lo otro", "lo de antes", "lo que te dije", "lo que te dije ayer", "el otro", "ese", "esa", "aquel", "lo mismo", "lo mismo de siempre",
    "como te dije", "ya sabes", "ya sabes cual", "el de ayer", "el que te dije", "lo que hablamos", "lo que me dijiste", "y entonces", "y luego", "y que", "y eso", "pero",
    "pero que", "o sea", "es que", "sera", "no se", "nose", "ni idea", "no entiendo", "que", "q?", "como", "cual", "quien", "porque", "por que", "cuando", "donde",
    "bgvf", "tfrdxs", "mnbv", "poiuy", "lkjhg", "dfghj", "rtyui", "zxcvb", "pqpq", "ababab", "jhgf", "ghjk", "uuuu", "yyyy", "wwww", "vbnm", "sdfsdf", "dsadsa",
    "123abc", "a1b2c3", "abcd", "12345", "0000", "xyz", "ñññ", "...?", "???!!", "~~~", "^^", "+", "*", "#", "@", "/", "&&", "=.=", "o.o", "._.",
    "ayer lo vi pero no era", "eso que me dijiste del otro", "el mismo de la vez pasada con eso", "la cosa esa", "la cosa", "eso que sale ahi", "ya sabes lo que quiero",
    "mmm nose como decirlo", "no se como explicarlo", "es dificil de explicar", "bueno eso", "lo de siempre pues",
]

# ── Ampliación 19-10 (tras medir la validación cruzada): las intenciones «abiertas» (fuera_tema, fuera_alcance, charla)
# no se aprenden con pocos ejemplos, porque cada tema nuevo es otro mundo. Más temas, más formas, y negativos difíciles
# (frases que NOMBRAN un perfume pero hablan de otra cosa, o charla con un número).
DISENADORES = ["one million", "invictus", "sauvage", "aventus", "bleu de chanel", "good girl", "212 vip", "acqua di gio", "eros de versace", "light blue",
               "la vie est belle", "black opium", "libre de ysl", "y de ysl", "phantom de paco rabanne", "le male", "ultra male", "club de nuit de armani",
               "terre d'hermes", "boss bottled", "polo blue", "cool water", "ck one", "flowerbomb", "coco mademoiselle", "chance de chanel", "miss dior",
               "jadore", "hugo boss", "stronger with you", "code de armani", "toy boy", "mon guerlain", "olympea", "scandal de gaultier", "tom ford oud wood"]
NO_PERFUME = ["celulares", "iphones", "laptops", "zapatillas", "ropa", "polos", "camisas", "pantalones", "relojes", "maquillaje", "labiales", "cremas", "shampoo",
              "jabon", "comida", "audifonos", "tablets", "consolas", "bolsos", "carteras", "lentes", "joyas", "collares", "anillos", "licor", "medicinas",
              "cigarros", "televisores", "motos", "bicicletas", "utiles escolares", "juguetes", "zapatos", "perfumes para el carro"]
S["fuera_alcance"] += [
    "tienes {D}", "venden {D}", "hay {D}", "tienen {D} original", "quiero {D}", "busco {D}", "a cuanto el {D}", "me consigues {D}", "tienes {D} o similar",
    "vendes perfumes como {D}", "perfumes tipo {D}", "{D} tienes", "manejan {D}", "tienen {D} sellado", "tienes {D} de 100ml",
    "tienes {X}", "venden {X}", "vendes {X}", "hay {X}", "busco {X}", "quiero comprar {X}", "a cuanto los {X}", "manejan {X}", "tienen {X} baratos",
    "necesito {X}", "me vendes {X}", "oye tienes {X}", "tienen {X} nuevos", "mandame fotos de {X}", "lista de {X}",
]
S["stock_consulta"] += ["tienes {P}? el arabe", "oe tienes el {P} de lattafa", "hay {P} de armaf", "tienes algo parecido al {P}", "tienes otro como el {P}"]
S["fuera_tema"] += [
    "que opinas del gobierno", "quien gano las elecciones", "estas a favor del presidente", "el congreso es una vergüenza", "toda la politica esta podrida",
    "viste el debate de anoche", "por quien vas a votar", "que partido es el mejor", "ayer jugo la seleccion", "quien gano la liga", "alianza lima va a ser campeon",
    "crees que messi es mejor que cristiano", "mañana juega peru", "que resultado salio ayer", "va a hacer frio esta semana", "como esta el clima por alla",
    "hoy esta nublado", "llovio fuerte en mi ciudad", "que calor hace hoy", "esta lloviendo harto", "cuentame un chisme", "tienes whatsapp personal",
    "cual es tu nombre completo", "donde trabajas", "eres de lima", "tienes hijos", "te gusta el futbol", "que comiste hoy", "que hiciste el fin de semana",
    "me ayudas a hacer un trabajo", "ayudame con un ensayo", "resuelve esta ecuacion", "cuanto es la raiz de 144", "quien invento el telefono",
    "en que año llego colon a america", "cual es el rio mas largo", "que es la inflacion", "dime el pronostico de la semana", "como se hace un pastel",
    "como curar la tos", "que remedio tomo para la fiebre", "recomiendame un doctor", "necesito un psicologo", "donde puedo estudiar ingenieria",
    "busco un departamento en alquiler", "vendo mi carro, te interesa", "compro oro", "prestamos rapidos sin aval", "te ofrezco una inversion segura",
    "quieres ganar dinero con bitcoin", "unete a mi negocio de multinivel", "te invito a mi iglesia", "vota por mi sobrino en el concurso", "dame tu numero personal",
    "mandame fotos tuyas", "tienes pareja", "quieres salir conmigo", "te amo", "eres guapo", "eres muy lindo", "estoy aburrido, conversemos", "juguemos algo",
    "adivina en que pienso", "cuentame un secreto", "me siento triste hoy", "tuve un mal dia en el trabajo", "mi jefe me grito", "me peleé con mi novia",
    "perdi mi celular", "me robaron en la calle", "choque mi carro", "mi mama esta enferma", "se murio mi perro", "ayer fue mi graduacion",
    "mierda", "carajo", "puta", "pendejo", "huevon", "serrano de mierda", "ladrones", "malditos", "que se mueran", "los odio", "no sirven", "son una basura",
    "estafadores", "lacras", "mal nacidos", "que asco todo", "no me escribas mas", "dejame en paz", "bloqueado", "spam", "publicidad no deseada",
    "jaja el {P} huele rico pero quien gano el partido", "no quiero {P}, mejor cuentame un chiste", "mi suegra usa {P} y vota por el otro candidato",
    "el {P} no me importa, que opinas del gobierno", "mi primo dice que el {P} es para viejos, y tu de que equipo eres", "olvidate del {P}, necesito ayuda con mi tarea",
    "uso {P} pero lo que quiero es que me ayudes a conseguir trabajo", "el {P} me recuerda a mi ex, que mal me fue en el amor", "ya no hablemos de {P}, que clima hace",
    "compre {P} en otra tienda y me fue horrible, bueno cambiando de tema como esta el dolar", "el {P} es lo de menos, cual es la capital de peru",
    "mi novia dice que {P} apesta, que opinas de la politica", "ese {P} sale en la novela de anoche, la viste", "olvida el {P}, dime un chiste",
    "hola, no vengo por perfumes, sabes de plomeria", "no es por los perfumes, buscas empleados", "no quiero comprar nada, solo queria conversar",
]
S["charla"] += [
    "jaja ya son las {N} y sigo en la chamba", "tengo {N} hermanos jaja", "jaja ayer cumpli {N} años", "{N} horas de trafico, asi es lima jaja",
    "jaja ya van {N} dias de calor", "jajaja {N} de la mañana y despierto", "jaja somos {N} en la casa", "que tal, tengo {N} dias sin salir jaja",
    "ya casi son las {N}, que rapido pasa el dia", "jaja mi hijo tiene {N} años y ya me gana en todo", "jajaja {N} veces me lo dijo mi mama",
    "aqui {N} grados y sudando jaja", "jeje ya voy a la {N} semana de gym", "dentro de {N} dias me voy de viaje jaja", "jaja ya vamos por la {N} chela",
    "todo bien por aqui, y tu?", "aqui chambeando, y tu como vas?", "que tal el finde?", "como va tu semana", "que tal el trabajo hoy", "como va todo por alla",
    "buen provecho", "que rico dia", "al fin viernes", "ya es viernes jaja", "lunes otra vez, que flojera", "ya casi es fin de mes", "que lindo domingo",
    "feliz año", "feliz navidad", "feliz cumpleaños", "feliz dia de la madre", "felicidades", "que dios te bendiga siempre", "gracias a dios todo bien",
    "ahi vamos", "ahi nomas", "como siempre", "de nuevo por aqui", "ya llegue", "ya regrese", "ya estoy aqui", "perdon por la demora", "disculpa la demora",
    "disculpa que te escriba tarde", "perdon que te moleste a esta hora", "no hay problema", "no te preocupes", "tranquilo no pasa nada", "sin apuro",
    "con calma pe", "tomate tu tiempo", "cuando puedas nomas", "ahi me avisas", "avisame nomas", "ya me avisas pues", "ok quedamos asi", "quedamos asi entonces",
    "ya pues, a la orden", "a la orden", "para servirte", "con gusto", "de nada", "un placer", "igual mi king", "ya pe mi king", "ok mi king", "dale mi king",
]


# ───────────────────────────── generación ─────────────────────────────
NUM_PAL = ["un", "una", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "diez", "doce"]


def quitar_tildes(t: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", t) if unicodedata.category(c) != "Mn")


def ruido(t: str, rng: random.Random, intencion: str) -> str:
    """Ruido de dedo: lo que de verdad pasa en un chat de celular."""
    if rng.random() < 0.55:
        t = quitar_tildes(t)
    if rng.random() < 0.6:
        t = t.replace("¿", "").replace("¡", "")
    if rng.random() < 0.35:
        t = t.replace("?", "")
    if intencion in ("desconocido", "cantidad"):
        return t
    if rng.random() < 0.18:
        t = re.sub(r"\bque\b", "q", t, count=1)
    if rng.random() < 0.10:
        t = re.sub(r"\bpor favor\b", "xfa", t, count=1)
    if rng.random() < 0.10:
        t = re.sub(r"\bpara\b", "pa", t, count=1)
    if rng.random() < 0.15:
        # letra repetida («holaaa», «gracias» -> «graciass»)
        pos = [m.end() - 1 for m in re.finditer(r"[aeiou]\b|s\b", t)]
        if pos:
            i = rng.choice(pos)
            t = t[:i] + t[i] * rng.choice([2, 3]) + t[i + 1:]
    if rng.random() < 0.15:
        # letra comida en una palabra larga
        ws = [m for m in re.finditer(r"\b[a-z]{6,}\b", t)]
        if ws:
            m = rng.choice(ws)
            i = rng.randrange(m.start() + 1, m.end() - 1)
            t = t[:i] + t[i + 1:]
    if rng.random() < 0.06:
        t = t.upper()
    return t


def llenar(plantilla: str, rng: random.Random, intencion: str) -> str:
    def p(_): return rng.choice(PERFUMES)
    t = re.sub(r"\{P\}", p, plantilla)

    def n(_):
        if intencion == "cantidad" or rng.random() < 0.3:
            return rng.choice([str(rng.randint(1, 30)), rng.choice(NUM_PAL)])
        return str(rng.randint(2, 24))
    t = re.sub(r"\{N\}", n, t)
    t = t.replace("{ORD}", f"{rng.randint(1, 99):02d}") if "{ORD}" in t and False else t
    t = re.sub(r"\{ORD\}", lambda _: str(rng.randint(1, 600)), t)
    t = re.sub(r"\{NOM\}", lambda _: rng.choice(NOMBRES), t)
    t = re.sub(r"\{DNI\}", lambda _: "1234" + "".join(rng.choice("0123456789") for _ in range(4)), t)
    t = re.sub(r"\{CEL\}", lambda _: "9000" + "".join(rng.choice("0123456789") for _ in range(5)), t)
    t = re.sub(r"\{AG\}", lambda _: rng.choice(CIUDADES), t)
    t = re.sub(r"\{D\}", lambda _: rng.choice(DISENADORES), t)
    t = re.sub(r"\{X\}", lambda _: rng.choice(NO_PERFUME), t)
    return t


def norm(t: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9ñ ]", " ", quitar_tildes(t.lower()))).strip()



# ─────────────────────────── 20-10: AMPLIACIÓN (catálogo real de Armaf y hallazgos de la simulación) ───────────────────────────
# Se genera APARTE y se añade al final: la base de 2.630 frases del 19-10 queda idéntica (misma semilla, mismas listas), así la
# prueba retenida mide solo lo que aporta la ampliación. S2 = semillas nuevas por intención; PERFUMES_ARMAF = nombres reales.
S2: dict[str, list[str]] = {}
# El modelo se entrenó con Hawas/Lattafa y los nombres Armaf le eran ajenos («tienes spectra?» → charla 0,86; hallazgo 9).
# Van los nombres tal como los escribe la gente en la simulación (bot_king_conversaciones.php, ALIAS), con sus faltas.
PERFUMES_ARMAF = [
    "yum yum", "yumyum", "el yum", "toffee coffee", "tofe cofe", "toffe cofee", "toffee", "club de nuit intense", "cdn intense", "club nuit intense",
    "club de nuit intense man", "club de nuit overdose", "overdose", "cdn overdose", "club de nuit woman", "club de nuit de mujer", "club de nuit iconic",
    "iconic", "cdn iconic", "club de nuit sillage", "sillage", "silage", "club de nuit untold", "untold", "club de nuit maleka", "maleka", "malkea",
    "odyssey mandarin sky", "odissey mandarin", "mandarin sky", "mandarin sky elixir", "mandarin vintage", "odyssey candy", "odisey candy", "candy",
    "odyssey french kiss", "french kiss", "odyssey homme black", "odyssey black", "odysey blck", "homme black", "odyssey limoni", "limoni fresh",
    "odyssey limon", "odyssey marshmallow", "marshmallow", "marshmelo", "odyssey mega", "odisey mega", "odyssey spectra", "spectra", "odyssey artisto",
    "artisto", "odyssey bahamas", "bahamas", "go mango", "gomango", "tag her", "tagher", "beach party", "bich party", "beach parti",
]
# Hallazgo 1: cantidades con jerga, faltas, saludo delante y palabras.
S2["cantidad"] = [
    "pnme {N}", "hola me llevo {N}", "hola! me llevo {N}", "{N} unidades mi king", "llevo {N} porfa amigo", "llevo {N} poraf pe", "me lelvo {N}",
    "dame {N} xfa", "ponme {N} bro", "quiero {N} pe", "quiero {N} bro", "dame {N} pe", "holaa quiero seis", "la docena", "media docena nomas",
    "todas las que tengas", "todo lo que tengas", "todas las q tengas", "unas {N} o {N}", "{N} o {N}", "{N} noms", "{N} nomas pe bro", "un par nomas pe",
    "quiero cien", "quiero {N} pero si hay", "{N} si te quedan", "me quedo con {N}", "{N} entonces", "ya pues {N}", "pon {N}",
]
# Hallazgo 3: «ya pasaron dos semanas y nada», «nadie me responde» son incidencias, no saludos.
S2["incidencia_envio"] = [
    "ya pasaron 2 semanas y nada", "ya pasaron dos semanas y nada", "ya paso una semana y nada", "hace una semana y nada", "sigo esperando mi pedido",
    "sigo esperando y nada", "nadie me responde", "nadie me responde pe", "no me responden", "nunca llego", "y nada", "hace 10 dias que espero",
    "ya van {N} dias y no llega", "paso una semana y mi paquete no aparece", "me dijeron 3 dias y ya van {N}",
]
# Hallazgos 3 y 15: enfado y «no quiero bot» → asesor.
S2["asesor"] = [
    "hay alguien ahi? no quiero bot", "hay alguien ahi", "alguien real porfa", "esto es una estafa o que", "voy a denunciar", "los voy a denunciar en indecopi",
    "me estafaron", "son unos estafadores", "quiero hablar con alguien de verdad, no con una maquina", "responde una persona porfa", "no quiero hablar con un robot",
    "esto es un robo", "me robaron mi plata", "voy a poner mi queja en indecopi",
]
# Hallazgo 8: «me confirmas» tras pagar es la orden, no confianza.
S2["orden_estado"] = [
    "me confirmas", "confirmame", "me confirmas porfa", "ya lo cargaste?", "ya lo viste?", "listo?", "ya esta?", "ya confirmaste", "me confirma el pago xfa",
    "dime que ya esta confirmado nomas", "ya validaron mi yape", "confirmame el pago porfa", "ya esta confirmdo mi pag?",
]
# Hallazgo 10: medios de pago concretos.
S2["pago_datos"] = ["tienes plin?", "tienes plin", "yape o plin?", "tienes cuenta bcp?", "aceptas plin", "solo yape o tambien plin", "a nombre de quien deposito"]
# Hallazgo 16: el catálogo con faltas; «qué tienes de armaf».
S2["stock_lista"] = ["mandame tu cataloog", "mandame tu catalgo", "que tienes de armaf", "ya, entonces que tienes ahorita", "que tienes ahorita", "que hay ahorita"]
# Hallazgo 4: preventa cerrada.
S2["preventa_info"] = ["avisame cuando haya", "y cuando abren?", "cuando abre la preventa", "aun puedo separar?", "sigue abierta la preventa"]
S2["consolidado_info"] = ["cuando abre el consolidado", "trabajas con zimax?", "hay consolidado abierto", "tienes consolidado?"]
# Hallazgo 5: «haya»/«allá» no son el perfume Haya; «de dónde eres», «cuántos años tienes» son fuera de tema.
S2["fuera_tema"] = ["que tal el clima por alla", "de donde eres", "cuantos años tienes", "oe viste el partido?", "tienes instagram?", "me recomiendas un restaurante"]
S2["charla"] = ["ya pues pe", "jaja ok", "bueno", "ya ya", "aja", "mmm bro", "oka", "jeje ya"]

OBJETIVO = {k: 70 for k in S}
for k in ("stock_consulta", "precio_consulta"):
    OBJETIVO[k] = 120
OBJETIVO["desconocido"] = 70
OBJETIVO["fuera_tema"] = 260
OBJETIVO["charla"] = 200
OBJETIVO["fuera_alcance"] = 110
OBJETIVO["cantidad"] = 80
OBJETIVO["envio_datos"] = 60


def generar() -> list[dict]:
    rng = random.Random(SEMILLA)
    filas: list[dict] = []
    for intencion, semillas in S.items():
        vistos: set[str] = set()
        salida: list[tuple[str, int]] = []
        meta = OBJETIVO[intencion]
        # 1) toda semilla aparece al menos una vez, tal cual (con huecos llenos), y luego variantes hasta el objetivo.
        intentos = 0
        orden = list(range(len(semillas)))
        while len(salida) < meta and intentos < meta * 60:
            intentos += 1
            i = orden[intentos - 1] if intentos <= len(orden) else rng.randrange(len(semillas))
            t = llenar(semillas[i], rng, intencion)
            if intentos > len(orden):
                if intencion not in SIN_PRE and rng.random() < 0.45:
                    pre = rng.choice(PRE)
                    t = f"{pre} {t}".strip()
                if intencion not in SIN_POST and rng.random() < 0.40:
                    t = f"{t} {rng.choice(POST)}".strip()
                t = ruido(t, rng, intencion)
            else:
                if rng.random() < 0.5:
                    t = ruido(t, rng, intencion)
            t = t.strip()
            k = norm(t)
            if not k and intencion != "desconocido":
                continue
            kk = k or t
            if kk in vistos or len(t) > 300:
                continue
            vistos.add(kk)
            salida.append((t, i))
        for t, i in salida:
            filas.append({"texto": t, "intencion": intencion, "grupo": f"{intencion}:{i}"})
    rng.shuffle(filas)
    # La ampliación del 20-10 solo con `--ampliar`: en la prueba retenida (que no tiene nombres Armaf) bajó el macro-F1 de
    # 0,935 a 0,918–0,930 en las tres variantes probadas (bot-embed/INFORME.md §8), así que el modelo que se hornea sigue
    # siendo el de la base hasta que la prueba también mida los nombres reales.
    if "--ampliar" in sys.argv:
        filas = filas + ampliacion(len(filas))
    return filas


# Cuántas frases añade la ampliación por intención (las semillas nuevas salen todas al menos una vez; stock/precio también se
# expanden con los nombres reales de Armaf usando las semillas de siempre).
OBJETIVO2 = {"stock_consulta": 60, "precio_consulta": 60, "cantidad": 40, "incidencia_envio": 20, "asesor": 18, "orden_estado": 16,
             "pago_datos": 8, "stock_lista": 8, "preventa_info": 6, "consolidado_info": 5, "fuera_tema": 8, "charla": 8}


def ampliacion(n_base: int) -> list[dict]:
    """Frases nuevas (20-10) con otra semilla: no mueven la base."""
    global PERFUMES
    rng = random.Random(SEMILLA + 20261020)
    base_perfumes = PERFUMES
    PERFUMES = PERFUMES_ARMAF            # llenar() toma {P} de aquí mientras dura la ampliación
    filas: list[dict] = []
    try:
        for intencion, meta in OBJETIVO2.items():
            semillas = list(S2.get(intencion, []))
            if intencion in ("stock_consulta", "precio_consulta"):
                semillas += [x for x in S[intencion] if "{P}" in x][:40]
            vistos: set[str] = set()
            salida: list[tuple[str, int]] = []
            intentos = 0
            while len(salida) < meta and intentos < meta * 60:
                intentos += 1
                i = intentos - 1 if intentos <= len(semillas) else rng.randrange(len(semillas))
                t = llenar(semillas[i], rng, intencion)
                if intentos > len(semillas):
                    if intencion not in SIN_PRE and rng.random() < 0.45:
                        t = f"{rng.choice(PRE)} {t}".strip()
                    if intencion not in SIN_POST and rng.random() < 0.40:
                        t = f"{t} {rng.choice(POST)}".strip()
                    t = ruido(t, rng, intencion)
                elif rng.random() < 0.5:
                    t = ruido(t, rng, intencion)
                t = t.strip()
                k = norm(t) or t
                if k in vistos or len(t) > 300:
                    continue
                vistos.add(k)
                salida.append((t, i))
            for t, i in salida:
                filas.append({"texto": t, "intencion": intencion, "grupo": f"{intencion}:a{i}"})
    finally:
        PERFUMES = base_perfumes
    rng.shuffle(filas)
    return filas


if __name__ == "__main__":
    filas = generar()
    ruta = os.path.join(AQUI, "entrenamiento.jsonl")
    with open(ruta, "w", encoding="utf-8") as f:
        for r in filas:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    por: dict[str, int] = {}
    for r in filas:
        por[r["intencion"]] = por.get(r["intencion"], 0) + 1
    print(f"{len(filas)} frases en {ruta}")
    for k, v in sorted(por.items()):
        print(f"  {k:20} {v}")
