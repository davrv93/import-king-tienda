// Paquete clasificador es la cabeza de intención del bot de ventas: embedding e5 congelado → regresión logística multinomial
// (estandarización ya plegada en los pesos) → softmax con temperatura → umbral por intención.
//
// Réplica de bot-embed/app/clasificador.py; ante cualquier duda manda el código Python (y las pruebas de paridad de bot-embed/go/paridad).
package clasificador

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// MaxTexto: caracteres que se miran de un mensaje (los demás se ignoran).
const MaxTexto = 500

// NoVenta son las tres intenciones «que no son venta», que juntas se separan bien del resto.
var NoVenta = []string{"charla", "fuera_tema", "desconocido"}

// Incrustador convierte un texto en su embedding e5 (384 dim, norma L2 = 1).
type Incrustador interface {
	Incrustar(texto string) []float32
}

// Contexto del turno anterior de la conversación (lo que manda el cliente PHP).
type Contexto struct {
	UltimaIntencion string
	Espera          string
}

type Par struct {
	Intencion string
	Prob      float64
}

// Resultado es el JSON de POST /clasificar.
type Resultado struct {
	Intencion     string
	Confianza     float64
	Top           []Par
	Activa        bool
	Modelo        string
	Ms            int
	NoVenta       float64
	NoVentaActiva bool
}

type Clasificador struct {
	clases    []string
	indice    map[string]int
	w         [][]float32 // [clases][384]
	b         []float32
	t         float32
	umbral    map[string]float64
	umbralNV  float64
	version   string
	activas   map[string]bool
	incr      Incrustador
	idxCant   int
	idxNoVent []int
}

type docClasificador struct {
	Clases   []string           `json:"clases"`
	W        [][]float32        `json:"W"`
	B        []float32          `json:"b"`
	T        float64            `json:"T"`
	Umbral   map[string]float64 `json:"umbral"`
	UmbralNV float64            `json:"umbral_nv"`
	Version  string             `json:"version"`
	Activas  []string           `json:"activas"`
}

// Cargar lee clasificador.json (escrito por app/exportar_go.py). Si rutaActivas no está vacía, la lista de intenciones activas sale de ese
// data/activas.json (como EMBED_ACTIVAS en el servicio Python) y no de la copia horneada; un fallo al leerla deja la lista vacía (igual que Python).
func Cargar(rutaJSON, rutaActivas string, incr Incrustador) (*Clasificador, error) {
	bs, err := os.ReadFile(rutaJSON)
	if err != nil {
		return nil, err
	}
	var d docClasificador
	if err := json.Unmarshal(bs, &d); err != nil {
		return nil, err
	}
	if len(d.W) != len(d.Clases) || len(d.B) != len(d.Clases) {
		return nil, fmt.Errorf("clasificador.json: dimensiones incoherentes")
	}
	for _, f := range d.W {
		if len(f) != 384 {
			return nil, fmt.Errorf("clasificador.json: fila de W de %d (se esperaban 384)", len(f))
		}
	}
	c := &Clasificador{clases: d.Clases, w: d.W, b: d.B, t: float32(d.T), umbral: d.Umbral, umbralNV: d.UmbralNV,
		version: d.Version, activas: map[string]bool{}, incr: incr, indice: map[string]int{}, idxCant: -1}
	for i, n := range d.Clases {
		c.indice[n] = i
	}
	if i, ok := c.indice["cantidad"]; ok {
		c.idxCant = i
	}
	for _, n := range NoVenta {
		if i, ok := c.indice[n]; ok {
			c.idxNoVent = append(c.idxNoVent, i)
		}
	}
	lista := d.Activas
	if rutaActivas != "" {
		lista = nil
		if bs, err := os.ReadFile(rutaActivas); err == nil {
			var a struct {
				Activas []string `json:"activas"`
			}
			if json.Unmarshal(bs, &a) == nil {
				lista = a.Activas
			}
		}
	}
	for _, n := range lista {
		c.activas[n] = true
	}
	return c, nil
}

func (c *Clasificador) Version() string { return c.version }
func (c *Clasificador) NumClases() int  { return len(c.clases) }
func (c *Clasificador) Activas() []string {
	out := make([]string, 0, len(c.activas))
	for n := range c.activas {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

// Probabilidades: softmax((W·vec + b [+1.5 en «cantidad» si se espera una cantidad]) / T), en float32 como numpy.
func (c *Clasificador) Probabilidades(vec []float32, ctx Contexto) []float32 {
	z := make([]float32, len(c.clases))
	for i, fila := range c.w {
		var s float32
		for d, x := range fila {
			s += x * vec[d]
		}
		z[i] = s + c.b[i]
	}
	if ctx.Espera == "cantidad" && c.idxCant >= 0 {
		z[c.idxCant] += 1.5 // pregunta pendiente «¿cuántas unidades?»
	}
	mx := float32(math.Inf(-1))
	for i := range z {
		z[i] /= c.t
		if z[i] > mx {
			mx = z[i]
		}
	}
	var suma float32
	for i := range z {
		z[i] = float32(math.Exp(float64(z[i] - mx)))
		suma += z[i]
	}
	for i := range z {
		z[i] /= suma
	}
	return z
}

// pyEsEspacio replica str.isspace() de Python (que cuenta también U+001C–U+001F).
func pyEsEspacio(r rune) bool { return unicode.IsSpace(r) || (r >= 0x1c && r <= 0x1f) }

// recorte: (texto or "").strip()[:MAX_TEXTO]  (caracteres, no bytes)
func recorte(s string) string {
	s = strings.TrimFunc(s, pyEsEspacio)
	n := 0
	for i := range s {
		if n == MaxTexto {
			return s[:i]
		}
		n++
	}
	return s
}

// Clasificar devuelve la intención de un mensaje. Nunca falla: ante texto vacío contesta «desconocido».
func (c *Clasificador) Clasificar(texto string, ctx Contexto) Resultado {
	t0 := time.Now()
	texto = recorte(texto)
	if texto == "" {
		return c.salida("desconocido", 1.0, []Par{{"desconocido", 1.0}}, t0, false)
	}
	// Con la pregunta «¿cuántas unidades?» pendiente, un número suelto o «una docena» ES la cantidad: no hace falta modelo.
	if ctx.Espera == "cantidad" && reCantidad.MatchString(normalizar(texto)) {
		return c.salida("cantidad", 0.99, []Par{{"cantidad", 0.99}}, t0, true)
	}
	p := c.Probabilidades(c.incr.Incrustar(texto), ctx)
	orden := make([]int, len(p))
	for i := range orden {
		orden[i] = i
	}
	sort.SliceStable(orden, func(a, b int) bool { return p[orden[a]] > p[orden[b]] })
	top := make([]Par, 0, 3)
	for _, i := range orden[:min(3, len(orden))] {
		top = append(top, Par{c.clases[i], redondear4(float64(p[i]))})
	}
	r := c.salida(top[0].Intencion, top[0].Prob, top, t0, false)
	var nv float32
	for _, i := range c.idxNoVent {
		nv += p[i]
	}
	r.NoVenta = redondear4(float64(nv))
	r.NoVentaActiva = float64(nv) >= c.umbralNV
	return r
}

func (c *Clasificador) salida(intencion string, conf float64, top []Par, t0 time.Time, forzada bool) Resultado {
	u, ok := c.umbral[intencion]
	if !ok {
		u = 0.99
	}
	activa := c.activas[intencion] && conf >= u
	if forzada {
		activa = true
	}
	nv := 0.0
	if intencion == "desconocido" {
		nv = 1.0 // atajos (texto vacío / cantidad forzada); el modelo lo sobrescribe
	}
	return Resultado{Intencion: intencion, Confianza: redondear4(conf), Top: top, Activa: activa, Modelo: c.version,
		Ms: int(math.RoundToEven(float64(time.Since(t0).Microseconds()) / 1000)), NoVenta: nv, NoVentaActiva: nv == 1.0}
}

// redondear4 = round(x, 4) de Python (redondeo correcto del valor binario exacto).
func redondear4(x float64) float64 {
	v, _ := strconv.ParseFloat(strconv.FormatFloat(x, 'f', 4, 64), 64)
	return v
}

// ---------------------------------------------------------------------------------------------------- atajo de cantidad

var numeros = []string{"un", "uno", "una", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "quince",
	"veinte", "docena", "docenas", "media docena", "una docena", "dos docenas", "tres docenas", "un par", "par"}

// Misma expresión que clasificador.py (_RE_CANTIDAD): RE2 reconoce el mismo lenguaje que el backtracking de Python para un match completo.
var reCantidad = func() *regexp.Regexp {
	ord := append([]string(nil), numeros...)
	sort.SliceStable(ord, func(i, j int) bool { return len(ord[i]) > len(ord[j]) })
	return regexp.MustCompile(`^(?:(?:quiero|dame|llevo|ponme|pon|necesito|me llevo|mejor|solo|nomas|como|unos|son|serian|seria|me das|con)\s+)*` +
		`(?:\d{1,4}|` + strings.Join(ord, "|") + `)` +
		`(?:\s+(?:unidades|unidad|unid|und|perfumes|perfume|frascos|piezas|nomas|no mas|porfa|por favor|xfa|pe|ps|mi king|bro|mano|rey|` +
		`de cada uno|docenita|para empezar|de prueba|estaria bien|y listo|esta bien))*$`)
}()

// normalizar = _norm de Python: minúsculas, sin tildes (NFD sin marcas Mn), solo [a-z0-9 ], espacios colapsados.
func normalizar(t string) string {
	d := norm.NFD.String(strings.ToLower(t))
	var sb strings.Builder
	espacio := true // true al inicio: descarta los espacios iniciales (strip)
	for _, r := range d {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			sb.WriteRune(r)
			espacio = false
		} else if !espacio {
			sb.WriteByte(' ')
			espacio = true
		}
	}
	return strings.TrimRight(sb.String(), " ")
}
