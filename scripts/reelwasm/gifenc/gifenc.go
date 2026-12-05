// Package gifenc turns RGBA frames into an animated GIF. Each frame gets its
// own 256 colour palette from a median cut over a 15 bit colour histogram,
// and is dithered with Floyd-Steinberg error diffusion.
package gifenc

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/gif"
	"sort"
)

// Encoder collects frames of one animation.
type Encoder struct {
	w, h   int
	dither bool
	anim   gif.GIF
}

// New starts an animation of w x h pixels that loops forever.
func New(w, h int, dither bool) (*Encoder, error) {
	if w <= 0 || h <= 0 || w > 4096 || h > 4096 {
		return nil, errors.New("gifenc: bad size")
	}
	e := &Encoder{w: w, h: h, dither: dither}
	e.anim.Config = image.Config{Width: w, Height: h}
	return e, nil
}

// AddFrame appends one frame. rgba holds w*h*4 bytes; delay is in 1/100 s.
func (e *Encoder) AddFrame(rgba []byte, delay int) error {
	if len(rgba) != e.w*e.h*4 {
		return errors.New("gifenc: frame has the wrong size")
	}
	src := &image.RGBA{Pix: rgba, Stride: e.w * 4, Rect: image.Rect(0, 0, e.w, e.h)}
	pal := Palette(rgba, 256)
	dst := image.NewPaletted(src.Rect, pal)
	if e.dither {
		draw.FloydSteinberg.Draw(dst, dst.Rect, src, image.Point{})
	} else {
		mapper := newMapper(pal)
		for i, p := 0, 0; i < len(rgba); i, p = i+4, p+1 {
			dst.Pix[p] = mapper.index(rgba[i], rgba[i+1], rgba[i+2])
		}
	}
	if delay < 2 {
		delay = 2
	}
	e.anim.Image = append(e.anim.Image, dst)
	e.anim.Delay = append(e.anim.Delay, delay)
	e.anim.Disposal = append(e.anim.Disposal, gif.DisposalNone)
	return nil
}

// Frames returns how many frames were added.
func (e *Encoder) Frames() int { return len(e.anim.Image) }

// Finish encodes the animation.
func (e *Encoder) Finish() ([]byte, error) {
	if len(e.anim.Image) == 0 {
		return nil, errors.New("gifenc: no frames")
	}
	var buf bytes.Buffer
	if err := gif.EncodeAll(&buf, &e.anim); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

type bucket struct {
	colors []uint16 // 15 bit colour keys
	count  int
}

// Palette picks up to n colours for an RGBA buffer with median cut.
func Palette(rgba []byte, n int) color.Palette {
	hist := make(map[uint16]int)
	step := 4
	if len(rgba) > 4*400*400 {
		step = 8 // sample every other pixel on large frames
	}
	for i := 0; i+3 < len(rgba); i += step {
		k := uint16(rgba[i]>>3)<<10 | uint16(rgba[i+1]>>3)<<5 | uint16(rgba[i+2]>>3)
		hist[k]++
	}
	if len(hist) == 0 {
		return color.Palette{color.RGBA{0, 0, 0, 255}}
	}
	all := make([]uint16, 0, len(hist))
	total := 0
	for k, c := range hist {
		all = append(all, k)
		total += c
	}
	sort.Slice(all, func(a, b int) bool { return all[a] < all[b] })
	buckets := []bucket{{colors: all, count: total}}
	for len(buckets) < n {
		// Split the bucket with the most pixels that still has 2+ colours
		bi := -1
		for i, b := range buckets {
			if len(b.colors) > 1 && (bi < 0 || b.count > buckets[bi].count) {
				bi = i
			}
		}
		if bi < 0 {
			break
		}
		b := buckets[bi]
		ch := widestChannel(b.colors)
		sort.Slice(b.colors, func(x, y int) bool { return channel(b.colors[x], ch) < channel(b.colors[y], ch) })
		half, acc, cut := b.count/2, 0, 1
		for i, k := range b.colors {
			acc += hist[k]
			if acc >= half {
				cut = i + 1
				break
			}
		}
		if cut >= len(b.colors) {
			cut = len(b.colors) - 1
		}
		left := bucket{colors: b.colors[:cut]}
		right := bucket{colors: b.colors[cut:]}
		for _, k := range left.colors {
			left.count += hist[k]
		}
		right.count = b.count - left.count
		buckets[bi] = left
		buckets = append(buckets, right)
	}
	pal := make(color.Palette, 0, len(buckets))
	for _, b := range buckets {
		var r, g, bl, w int
		for _, k := range b.colors {
			c := hist[k]
			r += int(channel(k, 0)) * c
			g += int(channel(k, 1)) * c
			bl += int(channel(k, 2)) * c
			w += c
		}
		if w == 0 {
			continue
		}
		pal = append(pal, color.RGBA{uint8(r * 255 / (31 * w)), uint8(g * 255 / (31 * w)), uint8(bl * 255 / (31 * w)), 255})
	}
	return pal
}

func channel(k uint16, ch int) uint8 {
	switch ch {
	case 0:
		return uint8(k >> 10 & 31)
	case 1:
		return uint8(k >> 5 & 31)
	}
	return uint8(k & 31)
}

func widestChannel(colors []uint16) int {
	best, bestRange := 0, -1
	for ch := 0; ch < 3; ch++ {
		lo, hi := uint8(255), uint8(0)
		for _, k := range colors {
			v := channel(k, ch)
			if v < lo {
				lo = v
			}
			if v > hi {
				hi = v
			}
		}
		if int(hi)-int(lo) > bestRange {
			best, bestRange = ch, int(hi)-int(lo)
		}
	}
	return best
}

// mapper caches nearest palette entries per 15 bit colour.
type mapper struct {
	pal   color.Palette
	cache map[uint16]uint8
}

func newMapper(p color.Palette) *mapper { return &mapper{pal: p, cache: make(map[uint16]uint8)} }

func (m *mapper) index(r, g, b uint8) uint8 {
	k := uint16(r>>3)<<10 | uint16(g>>3)<<5 | uint16(b>>3)
	if v, ok := m.cache[k]; ok {
		return v
	}
	v := uint8(m.pal.Index(color.RGBA{r, g, b, 255}))
	m.cache[k] = v
	return v
}
