// Package almacen lee objetos del Garage (S3) de la instancia, el mismo bucket
// que usa el disco `s3` de Laravel, con respaldo en el disco local igual que
// ProductController::serveImage (`foreach (['s3', 'local'] as $disk)`).
//
// El cliente S3 es el del pod de pjgfarma (interno/almacen/cliente.go): firma
// SigV4 con la librería estándar, sin SDK, para que el binario dependa sólo
// de pgx. Aquí se queda en LECTURA: Go no sube ni borra nada todavía.
package almacen

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// PrefijoVetado: en el bucket de la instancia viven también los certificados
// de firma SUNAT (sunat-certs/<company_id>/…). Ninguna ruta pública de Go
// sirve nada de ahí, aunque la clave venga de la base: se normaliza antes para
// que no se cuele con «//» ni «..».
const PrefijoVetado = "sunat-certs/"

// ErrNoEsta: el objeto no está en ninguno de los dos discos.
var ErrNoEsta = errors.New("almacen: el objeto no está")

// ErrVetada: la clave cae en el prefijo prohibido.
var ErrVetada = errors.New("almacen: clave vetada")

// Config del almacén. El secreto no se exporta ni se imprime.
type Config struct {
	Endpoint  string // http://ik_garage:3900
	Region    string // us-east-1 (s3_region del garage.toml)
	Bucket    string // ik-tienda
	Acceso    string
	secreto   string
	DiscoRaiz string // storage/app de Laravel, montado sólo lectura (opcional)
}

// NuevaConfig arma la configuración; el secreto queda en un campo privado.
func NuevaConfig(endpoint, region, bucket, acceso, secreto, discoRaiz string) Config {
	if region == "" {
		region = "us-east-1"
	}
	return Config{
		Endpoint: strings.TrimRight(endpoint, "/"), Region: region, Bucket: bucket,
		Acceso: acceso, secreto: secreto, DiscoRaiz: discoRaiz,
	}
}

// ConS3 dice si hay credenciales completas, sin revelarlas.
func (c Config) ConS3() bool {
	return c.Endpoint != "" && c.Bucket != "" && c.Acceso != "" && strings.TrimSpace(c.secreto) != ""
}

// String nunca enseña el secreto, ni con %v.
func (c Config) String() string {
	return fmt.Sprintf("almacen{endpoint:%s bucket:%s acceso:%t secreto:%t disco:%t}",
		c.Endpoint, c.Bucket, c.Acceso != "", strings.TrimSpace(c.secreto) != "", c.DiscoRaiz != "")
}

// Almacen lee objetos.
type Almacen struct {
	cfg  Config
	http *http.Client
}

// Nuevo crea el almacén.
func Nuevo(cfg Config) *Almacen {
	return &Almacen{cfg: cfg, http: &http.Client{Timeout: 20 * time.Second}}
}

// Limpia normaliza la clave y dice si se puede servir.
func Limpia(clave string) (string, bool) {
	l := strings.TrimPrefix(path.Clean("/"+strings.TrimSpace(clave)), "/")
	if l == "" || l == "." || strings.HasPrefix(strings.ToLower(l), PrefijoVetado) {
		return "", false
	}
	return l, true
}

// Leer busca el objeto primero en S3 y luego en el disco local.
func (a *Almacen) Leer(ctx context.Context, clave string) ([]byte, error) {
	l, ok := Limpia(clave)
	if !ok {
		return nil, ErrVetada
	}
	var errS3 error
	if a.cfg.ConS3() {
		b, err := a.bajar(ctx, l)
		if err == nil {
			return b, nil
		}
		errS3 = err
	}
	if a.cfg.DiscoRaiz != "" {
		raiz, err := filepath.Abs(a.cfg.DiscoRaiz)
		if err == nil {
			destino := filepath.Join(raiz, filepath.FromSlash(l))
			if strings.HasPrefix(destino, raiz+string(os.PathSeparator)) {
				if b, err := os.ReadFile(destino); err == nil {
					return b, nil
				}
			}
		}
	}
	if errS3 != nil && !errors.Is(errS3, ErrNoEsta) {
		return nil, errS3
	}
	return nil, ErrNoEsta
}

func (a *Almacen) bajar(ctx context.Context, clave string) ([]byte, error) {
	destino := fmt.Sprintf("%s/%s/%s", a.cfg.Endpoint, a.cfg.Bucket, clave)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, destino, nil)
	if err != nil {
		return nil, err
	}
	a.firmar(req)
	resp, err := a.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("almacen: bajando: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil, ErrNoEsta
	}
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("almacen: HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(resp.Body)
}

func (a *Almacen) firmar(req *http.Request) {
	ahora := time.Now().UTC()
	marca := ahora.Format("20060102T150405Z")
	dia := ahora.Format("20060102")
	vacio := sha256.Sum256(nil)
	hexCuerpo := hex.EncodeToString(vacio[:])

	req.Header.Set("X-Amz-Date", marca)
	req.Header.Set("X-Amz-Content-Sha256", hexCuerpo)
	if req.Host == "" {
		req.Host = req.URL.Host
	}
	firmadas, canonicas := cabecerasCanonicas(req)
	canonica := strings.Join([]string{
		req.Method, rutaCanonica(req.URL), consultaCanonica(req.URL), canonicas, firmadas, hexCuerpo,
	}, "\n")
	h := sha256.Sum256([]byte(canonica))
	ambito := strings.Join([]string{dia, a.cfg.Region, "s3", "aws4_request"}, "/")
	aFirmar := strings.Join([]string{"AWS4-HMAC-SHA256", marca, ambito, hex.EncodeToString(h[:])}, "\n")

	k := hmacSHA256([]byte("AWS4"+a.cfg.secreto), dia)
	k = hmacSHA256(k, a.cfg.Region)
	k = hmacSHA256(k, "s3")
	k = hmacSHA256(k, "aws4_request")
	req.Header.Set("Authorization", fmt.Sprintf(
		"AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		a.cfg.Acceso, ambito, firmadas, hex.EncodeToString(hmacSHA256(k, aFirmar))))
}

func hmacSHA256(clave []byte, dato string) []byte {
	h := hmac.New(sha256.New, clave)
	h.Write([]byte(dato))
	return h.Sum(nil)
}

func cabecerasCanonicas(req *http.Request) (string, string) {
	nombres := []string{"host"}
	valores := map[string]string{"host": req.Host}
	for n, v := range req.Header {
		bajo := strings.ToLower(n)
		if bajo == "authorization" || bajo == "content-length" || bajo == "user-agent" {
			continue
		}
		nombres = append(nombres, bajo)
		valores[bajo] = strings.TrimSpace(strings.Join(v, ","))
	}
	sort.Strings(nombres)
	var sb strings.Builder
	for _, n := range nombres {
		sb.WriteString(n + ":" + valores[n] + "\n")
	}
	return strings.Join(nombres, ";"), sb.String()
}

func rutaCanonica(u *url.URL) string {
	camino := u.EscapedPath()
	if camino == "" {
		return "/"
	}
	seg := strings.Split(camino, "/")
	for i, s := range seg {
		d, err := url.PathUnescape(s)
		if err != nil {
			d = s
		}
		seg[i] = escaparS3(d)
	}
	return strings.Join(seg, "/")
}

func consultaCanonica(u *url.URL) string {
	q := u.Query()
	claves := make([]string, 0, len(q))
	for k := range q {
		claves = append(claves, k)
	}
	sort.Strings(claves)
	var partes []string
	for _, k := range claves {
		vs := q[k]
		sort.Strings(vs)
		for _, v := range vs {
			partes = append(partes, escaparS3(k)+"="+escaparS3(v))
		}
	}
	return strings.Join(partes, "&")
}

func escaparS3(s string) string {
	const libres = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~"
	var sb strings.Builder
	for i := 0; i < len(s); i++ {
		if strings.IndexByte(libres, s[i]) >= 0 {
			sb.WriteByte(s[i])
		} else {
			fmt.Fprintf(&sb, "%%%02X", s[i])
		}
	}
	return sb.String()
}
