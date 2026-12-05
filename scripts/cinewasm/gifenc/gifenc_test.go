package gifenc

import (
	"bytes"
	"image/gif"
	"testing"
)

func frame(w, h int, r, g, b byte) []byte {
	p := make([]byte, w*h*4)
	for i := 0; i < len(p); i += 4 {
		p[i], p[i+1], p[i+2], p[i+3] = r, g, b, 255
	}
	return p
}

func TestEncodeRoundTrip(t *testing.T) {
	for _, dither := range []bool{false, true} {
		e, err := New(16, 8, dither)
		if err != nil {
			t.Fatal(err)
		}
		if err := e.AddFrame(frame(16, 8, 255, 0, 0), 10); err != nil {
			t.Fatal(err)
		}
		if err := e.AddFrame(frame(16, 8, 0, 0, 255), 1); err != nil {
			t.Fatal(err)
		}
		data, err := e.Finish()
		if err != nil {
			t.Fatal(err)
		}
		g, err := gif.DecodeAll(bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		if len(g.Image) != 2 || g.Delay[1] != 2 {
			t.Fatalf("frames %d delay %v", len(g.Image), g.Delay)
		}
		r, _, b, _ := g.Image[1].At(3, 3).RGBA()
		if r>>8 > 10 || b>>8 < 240 {
			t.Errorf("dither=%v: second frame colour r=%d b=%d", dither, r>>8, b>>8)
		}
	}
}

func TestErrors(t *testing.T) {
	if _, err := New(0, 5, false); err == nil {
		t.Error("zero width accepted")
	}
	e, _ := New(4, 4, false)
	if err := e.AddFrame(make([]byte, 3), 5); err == nil {
		t.Error("short frame accepted")
	}
	if _, err := e.Finish(); err == nil {
		t.Error("empty animation accepted")
	}
}

func TestPaletteSize(t *testing.T) {
	// A gradient has many colours; the palette must be capped
	w, h := 64, 64
	p := make([]byte, w*h*4)
	for i := 0; i < w*h; i++ {
		p[i*4] = byte(i % 256)
		p[i*4+1] = byte(i / 16)
		p[i*4+2] = byte(255 - i%256)
		p[i*4+3] = 255
	}
	pal := Palette(p, 32)
	if len(pal) == 0 || len(pal) > 32 {
		t.Errorf("palette has %d colours", len(pal))
	}
	if got := Palette(nil, 8); len(got) != 1 {
		t.Errorf("empty input palette = %d colours", len(got))
	}
}
