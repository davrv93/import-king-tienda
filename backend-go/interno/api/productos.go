package api

import (
	"math"
	"net/http"

	"importking/backend-go/interno/pdo"
	"importking/backend-go/interno/php"
)

// productos es GET /api/products (ProductController@index → buildProductsIndex).
//
// Devuelve la fila ENTERA de `products` (p.*) con los tipos de PDO, más los
// agregados de lotes, porque el frontend la copia tal cual al formulario de
// edición y la reenvía en el PUT (ProductCatalogView.jsx:1623): una columna
// que Go se dejara fuera viajaría de vuelta como «vacía» al guardar por PHP.
//
// Lo que se copia de PHP, en el mismo orden:
//   - stock = round(lots_stock, 3)  (el stock visible sale de los lotes)
//   - price = lot_price si el lote FEFO trae precio > 0 (y entonces es número;
//     si no, sigue siendo la cadena "88.00" de PDO)
//   - expiry = fefo_expiry y lot = fefo_lot cuando existen
//   - image_url firmada con APP_KEY
//   - cost = null si el rol no es gerencial (admin, contador). Lección del pod:
//     su /products en Go NO hacía esto y un cajero veía el costo.
//
// Lo que NO se copia: la caché de 60 s por firma y el ETag «p1-» de
// FirmaCatalogo. Go pone su propio ETag «g-» (ver respuestas.go).
func (a *App) productos(w http.ResponseWriter, r *http.Request) {
	emp := empresaDe(r)
	ses := sesionDe(r)

	filas, err := pdo.Filas(r.Context(), a.Pool, a.sqlProductos(), emp.ID)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	gerencial := ses.Rol == "admin" || ses.Rol == "contador"

	salida := php.Lista()
	for _, f := range filas {
		if v, hay := f.Obtener("lots_stock"); hay {
			f.Poner("stock", redondear(php.AFlotante(v), 3))
		}
		if v, hay := f.Obtener("lot_price"); hay && php.AFlotante(v) > 0 {
			f.Poner("price", php.AFlotante(v))
		}
		if v, hay := f.Obtener("fefo_expiry"); hay && php.Verdadero(v) {
			f.Poner("expiry", v)
		}
		if v, hay := f.Obtener("fefo_lot"); hay && php.Verdadero(v) {
			f.Poner("lot", v)
		}
		f.Poner("image_url", a.urlImagen(f))
		if !gerencial {
			if _, hay := f.Obtener("cost"); hay {
				f.Poner("cost", nil)
			}
		}
		salida.Agregar(f)
	}
	escribirJSON(w, r, http.StatusOK, salida)
}

// redondear es round($x, $n) de PHP: mitades hacia fuera del cero.
func redondear(x float64, n int) float64 {
	p := math.Pow(10, float64(n))
	return math.Round(x*p) / p
}

// sqlProductos arma la consulta igual que buildProductsIndex, preguntando al
// esquema lo mismo que pregunta PHP con Schema::hasColumn. Dos diferencias,
// ninguna cambia el resultado:
//
//   - Las subconsultas de lotes se acotan a los productos de la empresa
//     (`product_id IN (SELECT id FROM products WHERE company_id = $1)`). En
//     PHP agregan la tabla entera y el LEFT JOIN descarta lo ajeno; aquí ni
//     se lee. Mismo resultado, menos trabajo y aislamiento por construcción.
//   - Se arma una vez por petición a partir del esquema leído al arrancar.
func (a *App) sqlProductos() string {
	e := a.Esquema
	sel := `p.*`
	joins := ``
	acotado := `product_id IN (SELECT id FROM products WHERE company_id = $1)`

	if e.HayTabla("product_lots") {
		col := ""
		for _, c := range []string{"qty_available", "stock", "qty"} {
			if e.HayColumna("product_lots", c) {
				col = c
				break
			}
		}
		if col != "" {
			var bloq []string
			if e.HayColumna("product_lots", "status") {
				bloq = append(bloq, `status IN ('digemid','bloqueado','rechazado')`)
			}
			if e.HayColumna("product_lots", "quality_status") {
				bloq = append(bloq, `quality_status = 'observado'`)
			}
			exprBloq := `0`
			if len(bloq) > 0 {
				exprBloq = `COUNT(*) FILTER (WHERE ` + unir(bloq, " OR ") + `)`
			}
			locSel := ``
			if e.HayColumna("product_lots", "location") {
				locSel = `, string_agg(DISTINCT location, '|') FILTER (WHERE ` + col + ` > 0 AND location IS NOT NULL AND location <> '') AS lot_locations`
			}
			joins += ` LEFT JOIN (
				SELECT product_id,
				       COALESCE(SUM(CASE WHEN quality_status IS NULL OR quality_status = 'aprobado'
				                         THEN ` + col + ` ELSE 0 END), 0) AS lots_stock,
				       ` + exprBloq + ` AS blocked_lots,
				       COUNT(*) AS lots_count` + locSel + `
				  FROM product_lots
				 WHERE ` + acotado + `
				 GROUP BY product_id
			) AS agg ON agg.product_id = p.id`
			sel += `, COALESCE(agg.lots_stock, 0) AS lots_stock, COALESCE(agg.blocked_lots, 0) AS blocked_lots, COALESCE(agg.lots_count, 0) AS lots_count`
			if locSel != "" {
				sel += `, agg.lot_locations AS lot_locations`
			}
		}

		if col != "" && e.HayColumna("product_lots", "price") {
			venc := ""
			if e.HayColumna("product_lots", "expiry_date") {
				venc = "expiry_date"
			} else if e.HayColumna("product_lots", "expiry") {
				venc = "expiry"
			}
			orden := `id ASC`
			fefoSel := ``
			if venc != "" {
				orden = venc + ` ASC NULLS LAST`
				fefoSel = `, ` + venc + ` AS fefo_expiry`
			}
			lote := ""
			if e.HayColumna("product_lots", "lot") {
				lote = "lot"
			} else if e.HayColumna("product_lots", "lot_number") {
				lote = "lot_number"
			}
			loteSel := ``
			if lote != "" {
				loteSel = `, ` + lote + ` AS fefo_lot`
			}
			fefoLoc := ``
			if e.HayColumna("product_lots", "location") {
				fefoLoc = `, location AS fefo_location`
			}
			joins += ` LEFT JOIN (
				SELECT DISTINCT ON (product_id) product_id, price AS lot_price` + fefoSel + loteSel + fefoLoc + `
				  FROM product_lots
				 WHERE (quality_status IS NULL OR quality_status = 'aprobado')
				   AND ` + col + ` > 0
				   AND ` + acotado + `
				 ORDER BY product_id, ` + orden + `
			) AS lp ON lp.product_id = p.id`
			sel += `, lp.lot_price AS lot_price`
			if venc != "" {
				sel += `, lp.fefo_expiry AS fefo_expiry`
			}
			if lote != "" {
				sel += `, lp.fefo_lot AS fefo_lot`
			}
			if fefoLoc != "" {
				sel += `, lp.fefo_location AS fefo_location`
			}
		}
	}

	where := `p.company_id = $1`
	if !e.HayColumna("products", "company_id") {
		// applyTenant no filtra si la tabla no tiene company_id (legado).
		// Eso en Go no se sirve: sin columna no hay aislamiento posible.
		where = `false`
	}
	return `SELECT ` + sel + ` FROM products AS p` + joins + ` WHERE ` + where + ` ORDER BY p.name ASC`
}

func unir(partes []string, sep string) string {
	s := ""
	for i, p := range partes {
		if i > 0 {
			s += sep
		}
		s += p
	}
	return s
}
