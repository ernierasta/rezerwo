package main

// Tło biletu PDF (TicketBg, tickets.go): gradient i obrazek zamieniamy na
// jeden obrazek wielkości biletu, który trafia i do PDF, i do podglądu SVG
// (gopdf nie rysuje gradientów, a tak podgląd jest dokładny). Gotowe
// obrazki trzymamy w małej pamięci podręcznej - podgląd w edytorze prosi
// o nie po każdej zmianie.

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"sync"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	ticketBgPxMM   = 6.0      // rozdzielczość tła (px na mm, ~150 dpi)
	ticketGradPxMM = 3.0      // gradient wystarczy rzadszy
	ticketBgMaxPx  = 50 << 20 // największy obrazek (piksele) do wczytania
	ticketBgCache  = 12
)

var bgCache struct {
	sync.Mutex
	keys []string
	m    map[string]bgCached
}

type bgCached struct {
	b      []byte
	mime   string
	aspect float64
}

func bgCacheGet(key string) (bgCached, bool) {
	bgCache.Lock()
	defer bgCache.Unlock()
	c, ok := bgCache.m[key]
	return c, ok
}

func bgCachePut(key string, c bgCached) {
	bgCache.Lock()
	defer bgCache.Unlock()
	if bgCache.m == nil {
		bgCache.m = map[string]bgCached{}
	}
	if _, ok := bgCache.m[key]; ok {
		return
	}
	bgCache.m[key] = c
	bgCache.keys = append(bgCache.keys, key)
	if len(bgCache.keys) > ticketBgCache {
		delete(bgCache.m, bgCache.keys[0])
		bgCache.keys = bgCache.keys[1:]
	}
}

// ticketBgImage - obrazek tła biletu w*h mm (PNG gradientu albo JPEG
// zdjęcia) i jego typ MIME
func ticketBgImage(bg TicketBg, mediaDir string, w, h float64) ([]byte, string, error) {
	switch bg.Type {
	case "grad":
		key := fmt.Sprintf("grad|%s|%s|%s|%g|%g", bg.C1, bg.C2, bg.Dir, w, h)
		if c, ok := bgCacheGet(key); ok {
			return c.b, c.mime, nil
		}
		b, err := gradientPNG(bg, int(w*ticketGradPxMM), int(h*ticketGradPxMM))
		if err != nil {
			return nil, "", err
		}
		bgCachePut(key, bgCached{b: b, mime: "image/png"})
		return b, "image/png", nil
	case "img":
		if mediaDir == "" {
			return nil, "", nil
		}
		file := filepath.Join(mediaDir, filepath.FromSlash(bg.Img))
		st, err := os.Stat(file)
		if err != nil {
			return nil, "", err
		}
		key := fmt.Sprintf("img|%s|%d|%d|%d|%g|%g", file, st.ModTime().UnixNano(), st.Size(), bg.Fade, w, h)
		if c, ok := bgCacheGet(key); ok {
			return c.b, c.mime, nil
		}
		b, err := coverJPEG(file, bg.Fade, int(w*ticketBgPxMM), int(h*ticketBgPxMM))
		if err != nil {
			return nil, "", fmt.Errorf("%s: %v", bg.Img, err)
		}
		bgCachePut(key, bgCached{b: b, mime: "image/jpeg"})
		return b, "image/jpeg", nil
	}
	return nil, "", nil
}

func gradientPNG(bg TicketBg, w, h int) ([]byte, error) {
	r1, g1, b1 := rgbOf(bg.C1)
	r2, g2, b2 := rgbOf(bg.C2)
	mix := func(a, b uint8, t float64) uint8 { return uint8(float64(a) + (float64(b)-float64(a))*t + 0.5) }
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var t float64
			switch bg.Dir {
			case "v":
				t = float64(y) / float64(max(h-1, 1))
			case "d":
				// po przekątnej: rzut punktu na kierunek (w, h)
				t = (float64(x)*float64(w) + float64(y)*float64(h)) / float64(w*w+h*h)
			default:
				t = float64(x) / float64(max(w-1, 1))
			}
			img.SetRGBA(x, y, color.RGBA{mix(r1, r2, t), mix(g1, g2, t), mix(b1, b2, t), 255})
		}
	}
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// coverJPEG - obrazek z pliku przycięty do proporcji w*h (jak CSS cover,
// od środka), przeskalowany i rozjaśniony o fade %
func coverJPEG(file string, fade, w, h int) ([]byte, error) {
	f, err := os.Open(file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil {
		return nil, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > ticketBgMaxPx {
		return nil, fmt.Errorf("image too large: %dx%d", cfg.Width, cfg.Height)
	}
	if _, err := f.Seek(0, 0); err != nil {
		return nil, err
	}
	src, _, err := image.Decode(f)
	if err != nil {
		return nil, err
	}
	sb := src.Bounds()
	sw, sh := sb.Dx(), sb.Dy()
	crop := sb
	if sw*h > sh*w { // za szeroki: obcinamy boki
		cw := sh * w / h
		crop = image.Rect(sb.Min.X+(sw-cw)/2, sb.Min.Y, sb.Min.X+(sw-cw)/2+cw, sb.Max.Y)
	} else {
		ch := sw * h / w
		crop = image.Rect(sb.Min.X, sb.Min.Y+(sh-ch)/2, sb.Max.X, sb.Min.Y+(sh-ch)/2+ch)
	}
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	// białe pod spodem: przezroczyste PNG jak na papierze
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, crop, draw.Over, nil)
	if fade > 0 {
		a := float64(fade) / 100
		for i := 0; i < len(dst.Pix); i += 4 {
			for k := 0; k < 3; k++ {
				v := float64(dst.Pix[i+k])
				dst.Pix[i+k] = uint8(v + (255-v)*a + 0.5)
			}
		}
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, dst, &jpeg.Options{Quality: 85}); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// ticketPictureMaxPx - dłuższy bok obrazka na bilecie (px; 34 mm wysokości
// i cała szerokość biletu przy ~200 dpi)
const ticketPictureMaxPx = 1500

// ticketPicture - obrazek elementu "img" do PDF i podglądu: PNG (zachowuje
// przezroczystość), zmniejszony do ticketPictureMaxPx; aspect = szer./wys.
func ticketPicture(file string) ([]byte, string, float64, error) {
	st, err := os.Stat(file)
	if err != nil {
		return nil, "", 0, err
	}
	key := fmt.Sprintf("pic|%s|%d|%d", file, st.ModTime().UnixNano(), st.Size())
	if c, ok := bgCacheGet(key); ok {
		return c.b, c.mime, c.aspect, nil
	}
	f, err := os.Open(file)
	if err != nil {
		return nil, "", 0, err
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil {
		return nil, "", 0, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > ticketBgMaxPx {
		return nil, "", 0, fmt.Errorf("image too large: %dx%d", cfg.Width, cfg.Height)
	}
	if _, err := f.Seek(0, 0); err != nil {
		return nil, "", 0, err
	}
	src, _, err := image.Decode(f)
	if err != nil {
		return nil, "", 0, err
	}
	sb := src.Bounds()
	w, h := sb.Dx(), sb.Dy()
	if m := max(w, h); m > ticketPictureMaxPx {
		w, h = max(1, w*ticketPictureMaxPx/m), max(1, h*ticketPictureMaxPx/m)
	}
	dst := image.NewNRGBA(image.Rect(0, 0, w, h))
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, sb, draw.Src, nil)
	var out bytes.Buffer
	if err := png.Encode(&out, dst); err != nil {
		return nil, "", 0, err
	}
	c := bgCached{out.Bytes(), "image/png", float64(sb.Dx()) / float64(sb.Dy())}
	bgCachePut(key, c)
	return c.b, c.mime, c.aspect, nil
}
