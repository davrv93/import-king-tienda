package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"importking/backend-go/interno/pdo"
	"importking/backend-go/interno/php"
)

// Port de App\Http\Controllers\Api\TiendaController (lecturas públicas).
//
// La empresa sale de X-Tenant-Slug; no hay sesión. Cada consulta lleva
// `company_id = $1` con el id de esa empresa: el Postgres es compartido por
// diseño (pjgfarma tiene bases con dos empresas), y una consulta sin ese
// filtro no da error, da los perfumes de otro.

const (
	appTienda       = "vitrina-web"
	porPaginaTienda = 24
	ttlHubApp       = 30 * time.Second // Cache::remember(…, 30) de HubApp::activa
)

// noVigentes es ProductoVigente::NO_VIGENTES.
const filtroVigente = `(products.status IS NULL OR lower(products.status) NOT IN ('baja','fusionado','inactivo','inactive','eliminado','deleted'))`

// tiendaAbierta es HubApp::activa($tid, 'vitrina-web'), con la misma caché de
// 30 s. Cerrado en caso de error, como en PHP («fail-closed»).
func (a *App) tiendaAbierta(ctx context.Context, tid int64) (bool, error) {
	a.hubMu.Lock()
	if a.hubCache == nil {
		a.hubCache = map[int64]hubEntrada{}
	}
	if e, hay := a.hubCache[tid]; hay && time.Now().Before(e.expira) {
		a.hubMu.Unlock()
		return e.activa, nil
	}
	a.hubMu.Unlock()
	if !a.Esquema.HayTabla("core_app_installations") {
		return false, nil
	}
	var activa bool
	err := a.Pool.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM core_app_installations
		                WHERE company_id = $1 AND app_slug = $2 AND status = 'active')`,
		tid, appTienda).Scan(&activa)
	if err != nil {
		return false, err
	}
	a.hubMu.Lock()
	a.hubCache[tid] = hubEntrada{activa: activa, expira: time.Now().Add(ttlHubApp)}
	a.hubMu.Unlock()
	return activa, nil
}

// cfgTienda es json_decode(GlobalSetting::get("vitrina.c{$tid}.json"), true),
// o [] si no es un arreglo. `system_settings` no tiene company_id: la empresa
// va en la CLAVE, y la clave se arma con el id ya resuelto.
func (a *App) cfgTienda(ctx context.Context, tid int64) (*php.Arreglo, error) {
	var valor *string
	err := a.Pool.QueryRow(ctx, `SELECT value FROM system_settings WHERE key = $1 LIMIT 1`,
		fmt.Sprintf("vitrina.c%d.json", tid)).Scan(&valor)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && valor == nil) {
		return php.NuevoArreglo(), nil
	}
	if err != nil {
		return nil, err
	}
	if c, ok := php.Decodificar(*valor).(*php.Arreglo); ok {
		return c, nil
	}
	return php.NuevoArreglo(), nil
}

func (a *App) hayAtributos() bool { return a.Esquema.HayColumna("products", "atributos") }

// baseTienda es TiendaController::base(): vigentes, con precio y publicados.
func (a *App) baseTienda() string {
	w := `products.company_id = $1 AND ` + filtroVigente + ` AND products.price > 0`
	if a.hayAtributos() {
		w += ` AND COALESCE((atributos->>'publicado')::boolean, true)`
	}
	return w
}

func (a *App) columnasTienda() string {
	c := `id, name, price, stock, image_path, category_id, manufacturer, concentration`
	if a.hayAtributos() {
		c += `, atributos`
	}
	return c
}

// attrs es TiendaController::attrs(): json_decode si es texto, si no [].
func attrs(crudo any) *php.Arreglo {
	if s, ok := crudo.(string); ok {
		if a, ok := php.Decodificar(s).(*php.Arreglo); ok {
			return a
		}
	}
	return php.NuevoArreglo()
}

// cadenaSegura es (string) $v, salvo que $v sea un arreglo: ahí PHP emite el
// aviso «Array to string conversion», Laravel lo convierte en excepción y el
// endpoint contesta 500. Go no imita un 500: lo deja a PHP con un 501.
func cadenaSegura(v any, donde string) (string, error) {
	if _, es := v.(*php.Arreglo); es {
		return "", noPortable("php_lanzaria_excepcion:" + donde)
	}
	return php.ACadena(v), nil
}

// ofertas es TiendaController::ofertas(): precio de oferta por id dentro de la
// ventana de fechas.
func ofertas(c *php.Arreglo, hoy string) (map[int64]float64, error) {
	o := map[int64]float64{}
	for _, lim := range []struct {
		clave string
		fuera func(cmp int) bool
	}{
		{"ofertas_desde", func(cmp int) bool { return cmp < 0 }}, // $hoy < desde
		{"ofertas_hasta", func(cmp int) bool { return cmp > 0 }}, // $hoy > hasta
	} {
		v, hay := c.Obtener(lim.clave)
		if !hay || v == nil || v == "" {
			continue
		}
		if !php.EsEscalar(v) {
			return nil, noPortable("ofertas_fecha_rara")
		}
		if lim.fuera(php.Comparar(hoy, v)) {
			return o, nil
		}
	}
	dest, hay := c.Obtener("destacados")
	if !hay || dest == nil {
		return o, nil
	}
	lista, ok := dest.(*php.Arreglo)
	if !ok {
		return nil, noPortable("destacados_no_es_arreglo") // foreach sobre escalar: aviso → 500 en PHP
	}
	for _, p := range lista.Pares {
		d, ok := p.Valor.(*php.Arreglo)
		if !ok || d.Valor("oferta") == nil {
			continue
		}
		id, hayID := d.Obtener("id")
		if !hayID {
			return nil, noPortable("destacado_sin_id") // $d['id'] sin ?? → aviso → 500
		}
		o[php.AEntero(id)] = php.AFlotante(d.Valor("oferta"))
	}
	return o, nil
}

// firmaImagen es ProductController::imageSignature(): HMAC-SHA256 con la
// APP_KEY literal (con su «base64:» delante, que es lo que devuelve
// config('app.key')) sobre "id|clave", 40 hex.
func (a *App) firmaImagen(id int64, clave string) string {
	m := hmac.New(sha256.New, []byte(a.Cfg.AppKey))
	m.Write([]byte(strconv.FormatInt(id, 10) + "|" + clave))
	return hex.EncodeToString(m.Sum(nil))[:40]
}

// urlImagen es ProductController::imageUrlFor().
func (a *App) urlImagen(fila *php.Arreglo) any {
	id := fila.Valor("id")
	ruta := fila.Valor("image_path")
	if php.Vacio(id) || php.Vacio(ruta) {
		return nil
	}
	n := php.AEntero(id)
	return "/public/product-image/" + strconv.FormatInt(n, 10) + "/" + a.firmaImagen(n, php.ACadena(ruta))
}

// filaTienda es TiendaController::fila(): nada de costo, proveedor ni lote.
func (a *App) filaTienda(p *php.Arreglo, of map[int64]float64) (*php.Arreglo, error) {
	at := attrs(p.Valor("atributos"))
	genero, err := cadenaSegura(at.Valor("genero"), "genero")
	if err != nil {
		return nil, err
	}
	familia, err := cadenaSegura(at.Valor("familia"), "familia")
	if err != nil {
		return nil, err
	}
	id := php.AEntero(p.Valor("id"))
	var ml any
	if n := php.AEntero(at.Valor("ml")); n != 0 {
		ml = n
	}
	var oferta any
	if v, hay := of[id]; hay {
		oferta = v
	}
	stock := php.AEntero(p.Valor("stock"))
	if stock < 0 {
		stock = 0
	}
	var cat any
	if c := p.Valor("category_id"); php.Verdadero(c) {
		cat = php.AEntero(c)
	}
	return php.Obj(
		"id", id,
		"nombre", php.ACadena(p.Valor("name")),
		"marca", php.ACadena(p.Valor("manufacturer")),
		"conc", php.ACadena(p.Valor("concentration")),
		"ml", ml,
		"genero", genero,
		"familia", familia,
		"precio", php.AFlotante(p.Valor("price")),
		"oferta", oferta,
		"stock", stock,
		"img", a.urlImagen(p),
		"cat", cat,
		"destacado", php.Verdadero(at.Valor("destacado")),
	), nil
}

func (a *App) hoy() string { return time.Now().In(a.Cfg.Zona).Format("2006-01-02") }

// tiendaInicio es GET /public/tienda.
func (a *App) tiendaInicio(w http.ResponseWriter, r *http.Request) {
	cuerpo, estado, err := a.armarInicio(r.Context(), empresaDe(r).ID)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	escribirJSON(w, r, estado, cuerpo)
}

func (a *App) armarInicio(ctx context.Context, tid int64) (any, int, error) {
	abierta, err := a.tiendaAbierta(ctx, tid)
	if err != nil {
		return nil, 0, err
	}
	if !abierta {
		return php.Obj("message", "Tienda no disponible."), http.StatusNotFound, nil
	}
	c, err := a.cfgTienda(ctx, tid)
	if err != nil {
		return nil, 0, err
	}
	co, err := a.empresaPublica(ctx, tid)
	if err != nil {
		return nil, 0, err
	}
	todos, err := pdo.Filas(ctx, a.Pool,
		`SELECT `+a.columnasTienda()+` FROM products WHERE `+a.baseTienda(), tid)
	if err != nil {
		return nil, 0, err
	}

	// marcas: pluck → filter → trim → unique → sort → values.
	var marcas []any
	var familias []any
	var catIDs []int64
	vistos := map[int64]bool{}
	for _, p := range todos {
		if m := p.Valor("manufacturer"); php.Verdadero(m) {
			marcas = append(marcas, php.Trim(php.ACadena(m)))
		}
		f := attrs(p.Valor("atributos")).Valor("familia")
		if php.Verdadero(f) {
			if !php.EsEscalar(f) {
				return nil, 0, noPortable("familia_no_escalar")
			}
			familias = append(familias, f)
		}
		if cid := p.Valor("category_id"); php.Verdadero(cid) {
			n := php.AEntero(cid)
			if !vistos[n] {
				vistos[n] = true
				catIDs = append(catIDs, n)
			}
		}
	}

	cats := php.Lista()
	if len(catIDs) > 0 {
		filas, err := pdo.Filas(ctx, a.Pool,
			`SELECT id, name FROM categories WHERE company_id = $1 AND id = ANY($2) ORDER BY name ASC`,
			tid, catIDs)
		if err != nil {
			return nil, 0, err
		}
		for _, f := range filas {
			cats.Agregar(php.Obj("id", php.AEntero(f.Valor("id")), "nombre", f.Valor("name")))
		}
	}

	// whatsapp: el de la tienda, si no el teléfono de la empresa. `??` sólo
	// salta con null: una clave presente con "" se queda en "".
	var wa any = co.Valor("telefono")
	if v, hay := c.Obtener("whatsapp"); hay && v != nil {
		wa = v
	}
	waTexto, err := cadenaSegura(wa, "whatsapp")
	if err != nil {
		return nil, 0, err
	}
	waTexto = php.SoloDigitos(waTexto)
	if len(waTexto) == 9 {
		waTexto = "51" + waTexto
	}

	textos := map[string]string{}
	for _, k := range []string{"titulo", "bajada", "horario", "delivery_texto"} {
		t, err := cadenaSegura(c.Valor(k), k)
		if err != nil {
			return nil, 0, err
		}
		textos[k] = t
	}

	ruc := ""
	if php.ACadena(co.Valor("sunat_mode")) == "produccion" {
		ruc = php.ACadena(co.Valor("ruc"))
	}
	var logo any
	if php.Verdadero(co.Valor("logo_data")) {
		logo = "/public/company/logo"
	}

	destacados := php.Lista()
	for _, p := range aArreglo(c.Valor("destacados")).Pares {
		var id any
		if d, ok := p.Valor.(*php.Arreglo); ok {
			id = d.Valor("id")
		}
		destacados.Agregar(php.Obj("id", php.AEntero(id)))
	}

	var comprobantes any = php.Lista("nota")
	if v := c.Valor("comprobantes"); v != nil {
		comprobantes = v
	}

	pagos := aArreglo(c.Valor("pagos"))
	var yape, transf any
	if pagos != nil {
		yape = pagos.Valor("yape")
		transf = pagos.Valor("transferencia")
	}

	return php.Obj(
		"nombre", php.ACadena(co.Valor("nombre_comercial")),
		"razon", php.ACadena(co.Valor("razon_social")),
		"ruc", ruc,
		"direccion", php.ACadena(co.Valor("direccion")),
		"distrito", php.ACadena(co.Valor("distrito")),
		"titulo", textos["titulo"],
		"bajada", textos["bajada"],
		"diseno", normalizarDiseno(aArreglo(c.Valor("diseno"))),
		"destacados", destacados,
		"horario", textos["horario"],
		"delivery", textos["delivery_texto"],
		"whatsapp", waTexto,
		"logo", logo,
		"total", int64(len(todos)),
		"marcas", listaOrdenadaUnica(marcas),
		"familias", listaOrdenadaUnica(familias),
		"categorias", cats,
		"pagos", php.Lista("yape", "transferencia"),
		"comprobantes", comprobantes,
		// Envío a provincia por Shalom: `! empty($c['shalom'])` en TiendaController@inicio.
		// La tienda sólo pinta la opción cuando este campo llega en true.
		"shalom", php.Verdadero(c.Valor("shalom")),
		"pago", php.Obj(
			"yape", interseccionClaves(aArreglo(yape), "numero", "titular"),
			"transferencia", interseccionClaves(aArreglo(transf), "banco", "cuenta", "cci", "titular"),
		),
	), http.StatusOK, nil
}

// empresaPublica lee sólo las columnas de `companies` que la tienda publica;
// nunca las claves SOL ni el certificado. `distrito` puede no existir en un
// esquema viejo: `$co->distrito ?? ''`.
func (a *App) empresaPublica(ctx context.Context, tid int64) (*php.Arreglo, error) {
	cols := []string{"nombre_comercial", "razon_social", "sunat_mode", "ruc", "direccion", "telefono", "logo_data"}
	if a.Esquema.HayColumna("companies", "distrito") {
		cols = append(cols, "distrito")
	}
	f, err := pdo.Fila(ctx, a.Pool,
		`SELECT `+strings.Join(cols, ", ")+` FROM companies WHERE id = $1`, tid)
	if err != nil {
		return nil, err
	}
	if f == nil {
		return php.NuevoArreglo(), nil
	}
	return f, nil
}

// aArreglo es el cast (array) de PHP: null → [], escalar → [escalar].
func aArreglo(v any) *php.Arreglo {
	switch x := v.(type) {
	case nil:
		return php.NuevoArreglo()
	case *php.Arreglo:
		return x
	}
	return php.Lista(v)
}

// interseccionClaves es array_intersect_key($a, array_flip($claves)): conserva
// el orden de $a. Vacío → [] (lista), no {}.
func interseccionClaves(a *php.Arreglo, claves ...string) *php.Arreglo {
	quedan := map[string]bool{}
	for _, k := range claves {
		quedan[k] = true
	}
	out := php.NuevoArreglo()
	for _, p := range a.Pares {
		if quedan[p.Clave] {
			out.Poner(p.Clave, p.Valor)
		}
	}
	return out
}

// listaOrdenadaUnica es ->unique()->sort()->values() de una Collection:
// array_unique con SORT_REGULAR (se queda la primera aparición) y asort con
// SORT_REGULAR (estable; numéricas como números, el resto byte a byte).
func listaOrdenadaUnica(vals []any) *php.Arreglo {
	var unicos []any
	for _, v := range vals {
		repetido := false
		for _, u := range unicos {
			if php.Comparar(u, v) == 0 {
				repetido = true
				break
			}
		}
		if !repetido {
			unicos = append(unicos, v)
		}
	}
	sort.SliceStable(unicos, func(i, j int) bool { return php.Comparar(unicos[i], unicos[j]) < 0 })
	return php.Lista(unicos...)
}

// normalizarDiseno es App\Support\TiendaDiseno::normalizar().
func normalizarDiseno(d *php.Arreglo) *php.Arreglo {
	opcion := func(clave string, defecto any, opciones ...any) any {
		v := d.Valor(clave)
		for _, o := range opciones {
			if mismoValorEstricto(v, o) {
				return v
			}
		}
		return defecto
	}
	texto := func(clave, defecto string, max int) string {
		s := defecto
		if v, ok := d.Valor(clave).(string); ok {
			s = v
		}
		return php.MbSubstr(php.Trim(s), max)
	}
	booleano := func(clave string, defecto bool) bool {
		v := d.Valor(clave)
		if v == nil {
			return defecto
		}
		if b, ok := php.FiltrarBooleano(v); ok {
			return b
		}
		return defecto
	}
	return php.Obj(
		"inicio_estilo", opcion("inicio_estilo", "editorial", "editorial", "esencial"),
		"carrusel_limite", opcion("carrusel_limite", int64(6), int64(3), int64(6), int64(9)),
		"ciudad_activa", booleano("ciudad_activa", true),
		"ciudad_animada", booleano("ciudad_animada", true),
		"ciudad_ficha", booleano("ciudad_ficha", true),
		"ciudad_titulo", texto("ciudad_titulo", "Una esencia, otra historia", 100),
		"ciudad_resena", texto("ciudad_resena", "Un recorrido por nuestra colección de perfumería árabe. Encuentra tu próxima fragancia y conoce sus detalles antes de elegir.", 600),
		"catalogo_densidad", opcion("catalogo_densidad", "compacta", "compacta", "amplia"),
		"catalogo_columnas", opcion("catalogo_columnas", int64(4), int64(3), int64(4)),
		"catalogo_por_pagina", opcion("catalogo_por_pagina", int64(12), int64(8), int64(12), int64(24)),
		"catalogo_detalles", booleano("catalogo_detalles", true),
		"animaciones", booleano("animaciones", true),
	)
}

// mismoValorEstricto es `===` entre escalares decodificados de JSON.
func mismoValorEstricto(a, b any) bool {
	switch x := a.(type) {
	case string:
		y, ok := b.(string)
		return ok && x == y
	case int64:
		y, ok := b.(int64)
		return ok && x == y
	case float64:
		y, ok := b.(float64)
		return ok && x == y
	case bool:
		y, ok := b.(bool)
		return ok && x == y
	}
	return false
}

// ── GET /public/tienda/productos ────────────────────────────────────────────

func (a *App) tiendaProductos(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	tid := empresaDe(r).ID
	abierta, err := a.tiendaAbierta(ctx, tid)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	if !abierta {
		mensaje(w, r, http.StatusNotFound, "Tienda no disponible.")
		return
	}

	where := a.baseTienda()
	args := []any{tid}
	sig := func(v any) string { args = append(args, v); return "$" + strconv.Itoa(len(args)) }

	if f := php.MbSubstr(php.Trim(php.ACadena(parametroO(r, "f", ""))), 60); f != "" {
		patron := "%" + f + "%"
		where += ` AND (name ILIKE ` + sig(patron) + ` OR manufacturer ILIKE ` + sig(patron) + `)`
	}
	if m := php.MbSubstr(php.Trim(php.ACadena(parametroO(r, "marca", ""))), 60); m != "" {
		where += ` AND manufacturer ILIKE ` + sig(m)
	}
	if cat := php.AEntero(parametroO(r, "cat", int64(0))); cat > 0 {
		where += ` AND category_id = ` + sig(cat)
	}
	if a.hayAtributos() {
		g := php.MinusculasASCII(php.ACadena(parametroO(r, "genero", "")))
		if g == "unisex" {
			where += ` AND atributos->>'genero' = 'unisex'`
		} else if g == "mujer" || g == "hombre" {
			where += ` AND COALESCE(NULLIF(atributos->>'genero', ''), 'unisex') IN (` + sig(g) + `, 'unisex')`
		}
		if fam := php.MbSubstr(php.Trim(php.ACadena(parametroO(r, "familia", ""))), 60); fam != "" {
			where += ` AND atributos->>'familia' ILIKE ` + sig(fam)
		}
		if b, _ := php.FiltrarBooleano(parametroO(r, "destacados", false)); b {
			where += ` AND COALESCE((atributos->>'destacado')::boolean, false)`
		}
	}

	orden := ` ORDER BY (stock > 0) DESC, `
	switch php.ACadena(parametroO(r, "orden", "")) {
	case "precio_asc":
		orden += `price ASC`
	case "precio_desc":
		orden += `price DESC`
	case "nuevos":
		orden += `id DESC`
	default:
		orden += `name ASC`
	}

	pagina := php.AEntero(parametroO(r, "page", int64(1)))
	if pagina < 1 {
		pagina = 1
	}

	var total int64
	if err := a.Pool.QueryRow(ctx, `SELECT count(*) FROM products WHERE `+where, args...).Scan(&total); err != nil {
		fallaInterna(w, r, err)
		return
	}
	c, err := a.cfgTienda(ctx, tid)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	of, err := ofertas(c, a.hoy())
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	desplaz := (pagina - 1) * porPaginaTienda
	filas, err := pdo.Filas(ctx, a.Pool, `SELECT `+a.columnasTienda()+` FROM products WHERE `+where+orden+
		fmt.Sprintf(` LIMIT %d OFFSET %d`, porPaginaTienda, desplaz), args...)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	items := php.Lista()
	for _, p := range filas {
		f, err := a.filaTienda(p, of)
		if err != nil {
			fallaInterna(w, r, err)
			return
		}
		items.Agregar(f)
	}
	escribirJSON(w, r, http.StatusOK, php.Obj(
		"items", items, "total", total, "page", pagina, "por_pagina", int64(porPaginaTienda),
	))
}

// ── GET /public/tienda/productos/{id} ───────────────────────────────────────

func (a *App) tiendaProducto(w http.ResponseWriter, r *http.Request) {
	id, ok := idDeRuta(r.PathValue("id"))
	if !ok {
		noPortada(w, r, "id_no_numerico")
		return
	}
	ctx := r.Context()
	tid := empresaDe(r).ID
	abierta, err := a.tiendaAbierta(ctx, tid)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	if !abierta {
		mensaje(w, r, http.StatusNotFound, "Tienda no disponible.")
		return
	}
	p, err := pdo.Fila(ctx, a.Pool,
		`SELECT `+a.columnasTienda()+` FROM products WHERE `+a.baseTienda()+` AND id = $2 LIMIT 1`, tid, id)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	if p == nil {
		mensaje(w, r, http.StatusNotFound, "Ese perfume ya no está en la tienda.")
		return
	}
	c, err := a.cfgTienda(ctx, tid)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	of, err := ofertas(c, a.hoy())
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	fila, err := a.filaTienda(p, of)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	at := attrs(p.Valor("atributos"))
	desc, err := cadenaSegura(at.Valor("descripcion"), "descripcion")
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	fila.Poner("descripcion", desc)

	notasCrudas := at.Valor("notas")
	notas := php.NuevoArreglo()
	for _, k := range []string{"salida", "corazon", "fondo"} {
		var v any
		if n, ok := notasCrudas.(*php.Arreglo); ok {
			v = n.Valor(k)
		}
		t, err := cadenaSegura(v, "notas")
		if err != nil {
			fallaInterna(w, r, err)
			return
		}
		notas.Poner(k, t)
	}
	fila.Poner("notas", notas)

	// «También te puede gustar»: cuatro al azar del mismo género (o unisex).
	where := a.baseTienda() + ` AND id <> $2 AND stock > 0`
	args := []any{tid, id}
	genero := php.ACadena(fila.Valor("genero"))
	if a.hayAtributos() && (genero == "mujer" || genero == "hombre") {
		where += ` AND COALESCE(NULLIF(atributos->>'genero', ''), 'unisex') IN ($3, 'unisex')`
		args = append(args, genero)
	}
	rel, err := pdo.Filas(ctx, a.Pool, `SELECT `+a.columnasTienda()+` FROM products WHERE `+where+
		` ORDER BY RANDOM() LIMIT 4`, args...)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	relacionados := php.Lista()
	for _, q := range rel {
		f, err := a.filaTienda(q, nil)
		if err != nil {
			fallaInterna(w, r, err)
			return
		}
		relacionados.Agregar(f)
	}
	fila.Poner("relacionados", relacionados)
	escribirJSON(w, r, http.StatusOK, fila)
}

// idDeRuta valida un parámetro que en Laravel lleva ->where('id', '[0-9]+'):
// sólo dígitos (los ceros delante valen: «007» es el 7). Fuera de eso, la ruta
// ni existe en PHP; Go no lo decide y contesta 501.
func idDeRuta(t string) (int64, bool) {
	if t == "" {
		return 0, false
	}
	for i := 0; i < len(t); i++ {
		if t[i] < '0' || t[i] > '9' {
			return 0, false
		}
	}
	n, err := strconv.ParseInt(t, 10, 64)
	if err != nil {
		return 0, false
	}
	return n, true
}
