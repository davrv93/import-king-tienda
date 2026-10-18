package api

import (
	"crypto/hmac"
	"errors"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"importking/backend-go/interno/pdo"
	"importking/backend-go/interno/php"
)

// waPedidos es GET /api/botica/wa-pedidos (WaPedidoController@index): la lista
// de «Órdenes» del sistema, con filtros, búsqueda y paginación.
//
// Una trampa que hace que esta lectura NO sea pura en PHP: la fila se arma con
// PedidoCodigo::de($p), que, si el pedido aún no tiene `codigo`, toma el
// siguiente correlativo de pedido_secuencias y lo GRABA. Go no escribe en una
// lectura: si en la página hay un pedido sin código (y la numeración está
// disponible), contesta 501 y lo hace PHP. A la siguiente, ya numerado, lo
// sirve Go. En los datos actuales no hay ninguno: todo pedido web nace con
// código (TiendaController::pedido lo asigna al crear).
func (a *App) waPedidos(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	tid := empresaDe(r).ID

	where := `company_id = $1`
	args := []any{tid}
	sig := func(v any) string { args = append(args, v); return "$" + strconv.Itoa(len(args)) }

	estado := php.Trim(php.ACadena(parametroO(r, "estado", "")))
	grupos := map[string][]string{
		"g_pagado":    {"pagado", "en_camino", "por_recoger"},
		"g_entregado": {"entregado"},
		"g_pendiente": {"web", "por_validar"},
		"g_rechazado": {"rechazado", "cancelado", "vencido"},
	}
	if g, hay := grupos[estado]; hay {
		where += ` AND estado = ANY(` + sig(g) + `)`
	} else if estado == "g_archivado" {
		// Solo las archivadas (abajo); cualquier estado.
	} else if estado == "en_curso" {
		where += ` AND estado = ANY(` + sig([]string{"web", "armando", "modalidad", "ubicacion", "comprobante", "doc", "pago_opcion", "pago"}) + `)`
	} else if estado != "" {
		where += ` AND estado = ` + sig(estado)
	}

	// Archivadas: fuera de la lista salvo en su filtro; el buscador sin filtro las
	// incluye. Mismo criterio que WaPedidoController@index.
	busca := php.Trim(php.ACadena(parametroO(r, "q", "")))
	conArchivo := a.Esquema.HayColumna("wa_pedidos", "archivado_at")
	if conArchivo {
		if estado == "g_archivado" {
			where += ` AND archivado_at IS NOT NULL`
		} else if !(busca != "" && estado == "") {
			where += ` AND archivado_at IS NULL`
		}
	}

	if busca != "" {
		filtro, err := a.filtroBusqueda(r, tid, busca, sig)
		if err != nil {
			fallaInterna(w, r, err)
			return
		}
		where += filtro
	}

	porPagina := php.AEntero(parametroO(r, "per_page", int64(25)))
	if porPagina < 1 {
		porPagina = 1
	}
	if porPagina > 100 {
		porPagina = 100
	}
	pagina := paginaActual(r)

	var total int64
	if err := a.Pool.QueryRow(ctx, `SELECT count(*) FROM wa_pedidos WHERE `+where, args...).Scan(&total); err != nil {
		fallaInterna(w, r, err)
		return
	}
	var filas []*php.Arreglo
	if total > 0 {
		var err error
		filas, err = pdo.Filas(ctx, a.Pool, `SELECT * FROM wa_pedidos WHERE `+where+
			fmt.Sprintf(` ORDER BY id DESC LIMIT %d OFFSET %d`, porPagina, (pagina-1)*porPagina), args...)
		if err != nil {
			fallaInterna(w, r, err)
			return
		}
	}

	// Números de comprobante de una vez (PHP hace una consulta por fila) y
	// acotados a la empresa: sale_id viene de un pedido ya filtrado, pero la
	// consulta suelta a `sales` por id es justo lo que no se hace.
	numeros := map[int64]string{}
	var ids []int64
	for _, f := range filas {
		if s := f.Valor("sale_id"); php.Verdadero(s) {
			ids = append(ids, php.AEntero(s))
		}
	}
	if len(ids) > 0 {
		vs, err := pdo.Filas(ctx, a.Pool, `SELECT id, number FROM sales WHERE company_id = $1 AND id = ANY($2)`, tid, ids)
		if err != nil {
			fallaInterna(w, r, err)
			return
		}
		for _, v := range vs {
			numeros[php.AEntero(v.Valor("id"))] = php.ACadena(v.Valor("number"))
		}
	}

	items := php.Lista()
	ahora := time.Now()
	for _, f := range filas {
		fila, err := a.filaPedido(f, numeros, ahora)
		if err != nil {
			fallaInterna(w, r, err)
			return
		}
		items.Agregar(fila)
	}

	var porValidar int64
	if err := a.Pool.QueryRow(ctx,
		`SELECT count(*) FROM wa_pedidos WHERE company_id = $1 AND estado = 'por_validar'`, tid).Scan(&porValidar); err != nil {
		fallaInterna(w, r, err)
		return
	}
	// pluck('n', 'estado'): mismo SQL que Laravel para que el orden de las
	// claves salga igual. Sin filas es [] (lista vacía), no {}.
	sqlConteos := `select estado, count(*) as n from wa_pedidos where company_id = $1 group by estado`
	if conArchivo {
		sqlConteos = `select estado, count(*) as n from wa_pedidos where company_id = $1 and archivado_at is null group by estado`
	}
	cs, err := pdo.Filas(ctx, a.Pool, sqlConteos, tid)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	conteos := php.NuevoArreglo()
	for _, c := range cs {
		conteos.Poner(php.ACadena(c.Valor("estado")), c.Valor("n"))
	}
	var archivados int64
	if conArchivo {
		if err := a.Pool.QueryRow(ctx,
			`SELECT count(*) FROM wa_pedidos WHERE company_id = $1 AND archivado_at IS NOT NULL`, tid).Scan(&archivados); err != nil {
			fallaInterna(w, r, err)
			return
		}
	}

	ultima := int64(math.Ceil(float64(total) / float64(porPagina)))
	if ultima < 1 {
		ultima = 1
	}
	escribirJSON(w, r, http.StatusOK, php.Obj(
		"items", items,
		"total", total,
		"page", pagina,
		"last_page", ultima,
		"por_validar", porValidar,
		"conteos", conteos,
		"archivados", archivados,
	))
}

var (
	reCodigoOrden = regexp.MustCompile(`^([A-Za-z]{2}[0-9]{2})-0*([0-9]{1,9})$`)
	reEnteroPHP   = regexp.MustCompile(`^[+-]?(0|[1-9][0-9]*)$`)
)

func esSinFilas(err error) bool { return errors.Is(err, pgx.ErrNoRows) }

// filtroBusqueda es el buscador de la lista: n.º de orden (OV01-38, 38,
// 000038), cliente, teléfono, DNI/RUC o número de comprobante emitido.
func (a *App) filtroBusqueda(r *http.Request, tid int64, busca string, sig func(any) string) (string, error) {
	if !a.Esquema.HayTabla("pedido_secuencias") {
		return "", noPortable("sin_pedido_secuencias") // PHP lanzaría un error de SQL
	}
	dig := php.SoloDigitos(busca)
	var prefijo *string
	err := a.Pool.QueryRow(r.Context(),
		`SELECT prefijo FROM pedido_secuencias WHERE company_id = $1 LIMIT 1`, tid).Scan(&prefijo)
	p := "OV01"
	if err == nil && prefijo != nil && php.Verdadero(*prefijo) {
		p = *prefijo
	} else if err != nil && !esSinFilas(err) {
		return "", err
	}
	p = php.MayusculasASCII(p)

	if m := reCodigoOrden.FindStringSubmatch(busca); m != nil && php.MayusculasASCII(m[1]) == p {
		n, _ := strconv.ParseInt(m[2], 10, 64)
		return ` AND codigo = ` + sig(formatoCodigo(m[1], n)), nil
	}
	if dig != "" && dig == busca && len(dig) <= 6 {
		resto := strings.TrimLeft(dig, "0")
		if resto == "" {
			resto = "0"
		}
		return ` AND codigo LIKE ` + sig("%-"+rellenarIzq(resto, 6)), nil
	}
	like := "%" + strings.ToLower(busca) + "%"
	l := sig(like)
	f := ` AND (LOWER(COALESCE(nombre, '')) LIKE ` + l +
		` OR LOWER(COALESCE(codigo, '')) LIKE ` + l +
		` OR LOWER(COALESCE(nota, '')) LIKE ` + l +
		` OR LOWER(COALESCE(items::text, '')) LIKE ` + l +
		` OR sale_id IN (SELECT id FROM sales WHERE company_id = $1 AND LOWER(number) LIKE ` + l + `)`
	if len(dig) >= 6 {
		d := sig("%" + dig + "%")
		f += ` OR numero LIKE ` + d + ` OR doc_cliente LIKE ` + d
	}
	return f + `)`, nil
}

// formatoCodigo es PedidoCodigo::formato(): «OV01-000036».
func formatoCodigo(prefijo string, n int64) string {
	return php.MayusculasASCII(prefijo) + "-" + rellenarIzq(strconv.FormatInt(n, 10), 6)
}

// rellenarIzq es str_pad($s, $n, '0', STR_PAD_LEFT): nunca recorta.
func rellenarIzq(s string, n int) string {
	if len(s) >= n {
		return s
	}
	return strings.Repeat("0", n-len(s)) + s
}

// paginaActual es Paginator::resolveCurrentPage(): FILTER_VALIDATE_INT ≥ 1, si
// no, 1. FILTER_VALIDATE_INT no admite ceros delante («02») ni decimales.
func paginaActual(r *http.Request) int64 {
	v, hay := parametro(r, "page")
	s, esTexto := v.(string)
	if !hay || !esTexto {
		return 1
	}
	s = strings.Trim(s, " \t\n\r\v")
	if !reEnteroPHP.MatchString(s) {
		return 1
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < 1 {
		return 1
	}
	return n
}

// filaPedido es WaPedidoController::fila().
func (a *App) filaPedido(p *php.Arreglo, numeros map[int64]string, ahora time.Time) (*php.Arreglo, error) {
	codigo := ""
	if c := p.Valor("codigo"); php.Verdadero(c) {
		codigo = php.ACadena(c)
	} else if a.Esquema.HayTabla("pedido_secuencias") && a.Esquema.HayColumna("wa_pedidos", "codigo") &&
		php.Verdadero(p.Valor("company_id")) && php.Verdadero(p.Valor("id")) {
		// PHP lo numeraría (y lo grabaría) aquí mismo.
		return nil, noPortable("pedido_sin_codigo")
	} else {
		codigo = "WA-" + strconv.FormatInt(php.AEntero(p.Valor("id")), 10)
	}

	flot := func(clave string) any {
		v := p.Valor(clave)
		if v == nil {
			return nil
		}
		return php.AFlotante(v)
	}
	decod := func(clave string) any {
		v := php.Decodificar(php.ACadena(p.Valor(clave)))
		if !php.Verdadero(v) {
			return php.Lista()
		}
		return v
	}

	var saleID, compNum any
	if s := p.Valor("sale_id"); php.Verdadero(s) {
		id := php.AEntero(s)
		saleID = id
		compNum = numeros[id] // ausente → "", como `?? ''`
	}

	var haceSeg any
	if d := p.Valor("delivery_actualizado_at"); php.Verdadero(d) {
		t, err := time.ParseInLocation("2006-01-02 15:04:05", php.ACadena(d), a.Cfg.Zona)
		if err != nil {
			return nil, noPortable("fecha_delivery_rara") // strtotime aceptaría más formatos
		}
		s := ahora.Unix() - t.Unix()
		if s < 0 {
			s = 0
		}
		haceSeg = s
	}

	var voucherValido any
	if v := p.Valor("voucher_valido"); v != nil {
		voucherValido = php.Verdadero(v)
	}

	var urlOrden any
	base := strings.TrimRight(a.Cfg.PublicAppURL, "/")
	if c := p.Valor("codigo"); php.Verdadero(c) && base != "" {
		cod := php.ACadena(c)
		urlOrden = base + "/orden/" + cod + "?k=" + a.firmaOrden(php.AEntero(p.Valor("company_id")), cod)
	}

	return php.Obj(
		"origen", p.Valor("origen"),
		"pago_metodo", p.Valor("pago_metodo"),
		"email", p.Valor("email"),
		"id", php.AEntero(p.Valor("id")),
		"codigo", codigo,
		"numero", p.Valor("numero"),
		"nombre", p.Valor("nombre"),
		"estado", p.Valor("estado"),
		"items", decod("items"),
		"no_encontrados", decod("no_encontrados"),
		"total", flot("total"),
		"modalidad", p.Valor("modalidad"),
		"direccion_texto", p.Valor("direccion_texto"),
		"lat", flot("lat"),
		"lng", flot("lng"),
		"comprobante_tipo", p.Valor("comprobante_tipo"),
		"doc_cliente", p.Valor("doc_cliente"),
		"yape_monto", flot("yape_monto"),
		"yape_nombre", p.Valor("yape_nombre"),
		"yape_operacion", p.Valor("yape_operacion"),
		"yape_fecha", p.Valor("yape_fecha"),
		"tiene_captura", php.Verdadero(p.Valor("yape_ruta")),
		"sale_id", saleID,
		"comprobante_numero", compNum,
		"delivery_numero", p.Valor("delivery_numero"),
		"delivery_hace_seg", haceSeg,
		"rechazo_motivo", p.Valor("rechazo_motivo"),
		"nota", p.Valor("nota"),
		"voucher_valido", voucherValido,
		"voucher_nota", p.Valor("voucher_nota"),
		"migrado", strings.Contains(php.ACadena(p.Valor("nota")), "migrado de Tumisoft"),
		"url_orden", urlOrden,
		"creado_at", php.ACadena(p.Valor("created_at")),
		"actualizado_at", php.ACadena(p.Valor("updated_at")),
		"archivado", php.Verdadero(p.Valor("archivado_at")),
	), nil
}

// firmaOrden es TiendaController::firmaOrden(): 24 hex de HMAC-SHA256 con la
// APP_KEY literal sobre "tienda-orden:{tid}:{codigo}".
func (a *App) firmaOrden(tid int64, codigo string) string {
	m := hmac.New(sha256.New, []byte(a.Cfg.AppKey))
	m.Write([]byte(fmt.Sprintf("tienda-orden:%d:%s", tid, codigo)))
	return hex.EncodeToString(m.Sum(nil))[:24]
}
