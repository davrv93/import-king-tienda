package api

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"testing"
)

// Una PNG grande con transparencia sale como JPEG de ≤ 900 px y con el fondo blanco (no negro).
func TestAJPEGReduceYAplanaTransparencia(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 2000, 1000)) // todo transparente
	src.Set(10, 10, color.NRGBA{R: 200, A: 255})
	var b bytes.Buffer
	if err := png.Encode(&b, src); err != nil {
		t.Fatal(err)
	}
	out, err := aJPEG(b.Bytes(), 900)
	if err != nil {
		t.Fatal(err)
	}
	im, err := jpeg.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("no es un JPEG válido: %v", err)
	}
	if im.Bounds().Dx() != 900 || im.Bounds().Dy() != 450 {
		t.Errorf("tamaño %v, esperado 900x450", im.Bounds())
	}
	r, g, bl, _ := im.At(800, 400).RGBA()
	if r>>8 < 240 || g>>8 < 240 || bl>>8 < 240 {
		t.Errorf("el fondo transparente no quedó blanco: %d %d %d", r>>8, g>>8, bl>>8)
	}
}

func TestAJPEGRechazaBasura(t *testing.T) {
	if _, err := aJPEG([]byte("no soy una imagen"), 900); err == nil {
		t.Error("debía fallar con datos que no son una imagen")
	}
}
