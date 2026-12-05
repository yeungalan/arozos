// Package mp4 writes the index of an MP4 file for samples encoded elsewhere.
//
// Reel Studio encodes video and audio with the browser's WebCodecs API. The
// encoded chunks stay in JavaScript memory; this package only receives their
// sizes and timestamps and returns the bytes that go in front of them (ftyp,
// moov and the mdat header) plus the order in which JavaScript must append
// the chunks. The file is written "fast start" (index first), so it can be
// played while it downloads.
package mp4

import (
	"encoding/binary"
	"errors"
	"sort"
	"strconv"
	"strings"
)

// Sample describes one encoded chunk. Times are in microseconds; samples of a
// track are given in decode order.
type Sample struct {
	Size uint32
	PTS  int64
	Dur  int64
	Key  bool
}

// Track is one stream of the file.
type Track struct {
	Kind        string // "video" or "audio"
	Codec       string // WebCodecs codec string: avc1.*, vp09.*, av01.*, mp4a.40.2, opus
	Width       int
	Height      int
	SampleRate  int
	Channels    int
	Description []byte // avcC, av1C, AudioSpecificConfig or OpusHead
	Samples     []Sample
}

// Ref names one sample of one track, in file order.
type Ref struct {
	Track int
	Index int
}

const movieTimescale = 1000

type trackPlan struct {
	t         *Track
	timescale int64
	dts       []int64 // decode times in track timescale, starting at 0
	ctts      []int64 // composition offsets (nil when not needed)
	durs      []int64
	editShift int64
	duration  int64 // track timescale
	offsets   []uint64
}

// Build returns the file header (ftyp + moov + mdat box header) and the order
// in which the sample payloads must follow it.
func Build(tracks []Track) ([]byte, []Ref, error) {
	if len(tracks) == 0 {
		return nil, nil, errors.New("mp4: no tracks")
	}
	plans := make([]*trackPlan, len(tracks))
	for i := range tracks {
		p, err := plan(&tracks[i])
		if err != nil {
			return nil, nil, err
		}
		plans[i] = p
	}

	order := interleave(plans)
	var payload uint64
	for _, r := range order {
		payload += uint64(tracks[r.Track].Samples[r.Index].Size)
	}
	mdatHeader := 8
	if payload+8 > 0xFFFFFFFF {
		mdatHeader = 16
	}
	ftyp := buildFtyp()
	large := false
	// The moov size does not depend on the offset values, only on whether
	// 64 bit offsets are needed, so build it twice: once to measure.
	for pass := 0; pass < 2; pass++ {
		probe := buildMoov(plans, large)
		base := uint64(len(ftyp)+len(probe)) + uint64(mdatHeader)
		if base+payload > 0xFFFFFFFF && !large {
			large = true
			continue
		}
		assignOffsets(plans, order, base)
		moov := buildMoov(plans, large)
		head := make([]byte, 0, len(ftyp)+len(moov)+mdatHeader)
		head = append(head, ftyp...)
		head = append(head, moov...)
		if mdatHeader == 8 {
			head = binary.BigEndian.AppendUint32(head, uint32(payload+8))
			head = append(head, "mdat"...)
		} else {
			head = binary.BigEndian.AppendUint32(head, 1)
			head = append(head, "mdat"...)
			head = binary.BigEndian.AppendUint64(head, payload+16)
		}
		return head, order, nil
	}
	return nil, nil, errors.New("mp4: could not lay out file")
}

func plan(t *Track) (*trackPlan, error) {
	p := &trackPlan{t: t}
	n := len(t.Samples)
	if n == 0 {
		return nil, errors.New("mp4: track has no samples")
	}
	switch t.Kind {
	case "video":
		p.timescale = 90000
		if t.Width <= 0 || t.Height <= 0 {
			return nil, errors.New("mp4: video track needs a size")
		}
	case "audio":
		p.timescale = int64(t.SampleRate)
		if p.timescale <= 0 {
			return nil, errors.New("mp4: audio track needs a sample rate")
		}
	default:
		return nil, errors.New("mp4: unknown track kind " + t.Kind)
	}
	if sampleEntryName(t.Codec) == "" {
		return nil, errors.New("mp4: unsupported codec " + t.Codec)
	}
	toTicks := func(us int64) int64 {
		return (us*p.timescale + 500000) / 1000000
	}
	minPTS := t.Samples[0].PTS
	for _, s := range t.Samples {
		if s.PTS < minPTS {
			minPTS = s.PTS
		}
	}
	pts := make([]int64, n)
	for i, s := range t.Samples {
		pts[i] = toTicks(s.PTS - minPTS)
	}
	sorted := append([]int64(nil), pts...)
	sort.Slice(sorted, func(a, b int) bool { return sorted[a] < sorted[b] })
	p.dts = sorted
	var shift int64
	for i := range pts {
		if d := p.dts[i] - pts[i]; d > shift {
			shift = d
		}
	}
	reordered := false
	for i := range pts {
		if pts[i] != p.dts[i] {
			reordered = true
			break
		}
	}
	if reordered {
		p.ctts = make([]int64, n)
		for i := range pts {
			p.ctts[i] = pts[i] - p.dts[i] + shift
		}
		p.editShift = shift
	}
	p.durs = make([]int64, n)
	for i := 0; i < n-1; i++ {
		p.durs[i] = p.dts[i+1] - p.dts[i]
	}
	last := toTicks(t.Samples[n-1].Dur)
	if last <= 0 && n > 1 {
		last = p.durs[n-2]
	}
	if last <= 0 {
		last = 1
	}
	p.durs[n-1] = last
	p.duration = p.dts[n-1] + last
	return p, nil
}

// interleave orders samples of all tracks by decode time, so a player
// reading the file front to back finds audio and video side by side.
func interleave(plans []*trackPlan) []Ref {
	total := 0
	for _, p := range plans {
		total += len(p.t.Samples)
	}
	order := make([]Ref, 0, total)
	next := make([]int, len(plans))
	for len(order) < total {
		best := -1
		var bestTime float64
		for ti, p := range plans {
			i := next[ti]
			if i >= len(p.t.Samples) {
				continue
			}
			tm := float64(p.dts[i]) / float64(p.timescale)
			if best < 0 || tm < bestTime {
				best, bestTime = ti, tm
			}
		}
		order = append(order, Ref{Track: best, Index: next[best]})
		next[best]++
	}
	return order
}

func assignOffsets(plans []*trackPlan, order []Ref, base uint64) {
	for _, p := range plans {
		p.offsets = make([]uint64, len(p.t.Samples))
	}
	pos := base
	for _, r := range order {
		p := plans[r.Track]
		p.offsets[r.Index] = pos
		pos += uint64(p.t.Samples[r.Index].Size)
	}
}

// ---- box writing ----

type box struct{ b []byte }

func (x *box) u8(v uint8)    { x.b = append(x.b, v) }
func (x *box) u16(v uint16)  { x.b = binary.BigEndian.AppendUint16(x.b, v) }
func (x *box) u32(v uint32)  { x.b = binary.BigEndian.AppendUint32(x.b, v) }
func (x *box) u64(v uint64)  { x.b = binary.BigEndian.AppendUint64(x.b, v) }
func (x *box) str(s string)  { x.b = append(x.b, s...) }
func (x *box) raw(p []byte)  { x.b = append(x.b, p...) }
func (x *box) zero(n int)    { x.b = append(x.b, make([]byte, n)...) }
func (x *box) full(v, f int) { x.u32(uint32(v)<<24 | uint32(f)&0xFFFFFF) }

func mk(name string, fill func(x *box)) []byte {
	x := &box{b: make([]byte, 8, 64)}
	copy(x.b[4:], name)
	fill(x)
	binary.BigEndian.PutUint32(x.b, uint32(len(x.b)))
	return x.b
}

func buildFtyp() []byte {
	return mk("ftyp", func(x *box) {
		x.str("isom")
		x.u32(512)
		x.str("isomiso2iso6mp41")
	})
}

var unityMatrix = []uint32{0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000}

func buildMoov(plans []*trackPlan, large bool) []byte {
	var movieDur int64
	for _, p := range plans {
		if d := p.duration * movieTimescale / p.timescale; d > movieDur {
			movieDur = d
		}
	}
	return mk("moov", func(x *box) {
		x.raw(mk("mvhd", func(x *box) {
			x.full(0, 0)
			x.u32(0)
			x.u32(0)
			x.u32(movieTimescale)
			x.u32(uint32(movieDur))
			x.u32(0x00010000)
			x.u16(0x0100)
			x.zero(10)
			for _, m := range unityMatrix {
				x.u32(m)
			}
			x.zero(24)
			x.u32(uint32(len(plans) + 1))
		}))
		for i, p := range plans {
			x.raw(buildTrak(p, i+1, large))
		}
	})
}

func buildTrak(p *trackPlan, id int, large bool) []byte {
	t := p.t
	video := t.Kind == "video"
	trackDur := p.duration * movieTimescale / p.timescale
	return mk("trak", func(x *box) {
		x.raw(mk("tkhd", func(x *box) {
			x.full(0, 3)
			x.u32(0)
			x.u32(0)
			x.u32(uint32(id))
			x.u32(0)
			x.u32(uint32(trackDur))
			x.zero(8)
			x.u16(0)
			x.u16(0)
			if video {
				x.u16(0)
			} else {
				x.u16(0x0100)
			}
			x.u16(0)
			for _, m := range unityMatrix {
				x.u32(m)
			}
			if video {
				x.u32(uint32(t.Width) << 16)
				x.u32(uint32(t.Height) << 16)
			} else {
				x.u32(0)
				x.u32(0)
			}
		}))
		if p.editShift > 0 {
			x.raw(mk("edts", func(x *box) {
				x.raw(mk("elst", func(x *box) {
					x.full(0, 0)
					x.u32(1)
					x.u32(uint32(trackDur))
					x.u32(uint32(p.editShift))
					x.u32(0x00010000)
				}))
			}))
		}
		x.raw(mk("mdia", func(x *box) {
			x.raw(mk("mdhd", func(x *box) {
				x.full(0, 0)
				x.u32(0)
				x.u32(0)
				x.u32(uint32(p.timescale))
				x.u32(uint32(p.duration))
				x.u16(0x55C4) // "und"
				x.u16(0)
			}))
			x.raw(mk("hdlr", func(x *box) {
				x.full(0, 0)
				x.u32(0)
				if video {
					x.str("vide")
				} else {
					x.str("soun")
				}
				x.zero(12)
				if video {
					x.str("Reel Studio video\x00")
				} else {
					x.str("Reel Studio audio\x00")
				}
			}))
			x.raw(mk("minf", func(x *box) {
				if video {
					x.raw(mk("vmhd", func(x *box) { x.full(0, 1); x.zero(8) }))
				} else {
					x.raw(mk("smhd", func(x *box) { x.full(0, 0); x.zero(4) }))
				}
				x.raw(mk("dinf", func(x *box) {
					x.raw(mk("dref", func(x *box) {
						x.full(0, 0)
						x.u32(1)
						x.raw(mk("url ", func(x *box) { x.full(0, 1) }))
					}))
				}))
				x.raw(buildStbl(p, large))
			}))
		}))
	})
}

func buildStbl(p *trackPlan, large bool) []byte {
	t := p.t
	n := len(t.Samples)
	return mk("stbl", func(x *box) {
		x.raw(mk("stsd", func(x *box) {
			x.full(0, 0)
			x.u32(1)
			x.raw(sampleEntry(t))
		}))
		x.raw(mk("stts", func(x *box) {
			x.full(0, 0)
			type run struct{ count, delta uint32 }
			var runs []run
			for _, d := range p.durs {
				if len(runs) > 0 && runs[len(runs)-1].delta == uint32(d) {
					runs[len(runs)-1].count++
				} else {
					runs = append(runs, run{1, uint32(d)})
				}
			}
			x.u32(uint32(len(runs)))
			for _, r := range runs {
				x.u32(r.count)
				x.u32(r.delta)
			}
		}))
		if p.ctts != nil {
			x.raw(mk("ctts", func(x *box) {
				x.full(0, 0)
				type run struct{ count, off uint32 }
				var runs []run
				for _, c := range p.ctts {
					if len(runs) > 0 && runs[len(runs)-1].off == uint32(c) {
						runs[len(runs)-1].count++
					} else {
						runs = append(runs, run{1, uint32(c)})
					}
				}
				x.u32(uint32(len(runs)))
				for _, r := range runs {
					x.u32(r.count)
					x.u32(r.off)
				}
			}))
		}
		if t.Kind == "video" {
			allKey := true
			for _, s := range t.Samples {
				if !s.Key {
					allKey = false
					break
				}
			}
			if !allKey {
				x.raw(mk("stss", func(x *box) {
					x.full(0, 0)
					var keys []uint32
					for i, s := range t.Samples {
						if s.Key {
							keys = append(keys, uint32(i+1))
						}
					}
					x.u32(uint32(len(keys)))
					for _, k := range keys {
						x.u32(k)
					}
				}))
			}
		}
		// One sample per chunk keeps the tables simple and lets samples of
		// different tracks interleave freely.
		x.raw(mk("stsc", func(x *box) {
			x.full(0, 0)
			x.u32(1)
			x.u32(1)
			x.u32(1)
			x.u32(1)
		}))
		x.raw(mk("stsz", func(x *box) {
			x.full(0, 0)
			x.u32(0)
			x.u32(uint32(n))
			for _, s := range t.Samples {
				x.u32(s.Size)
			}
		}))
		if large {
			x.raw(mk("co64", func(x *box) {
				x.full(0, 0)
				x.u32(uint32(n))
				for i := 0; i < n; i++ {
					x.u64(offsetOf(p, i))
				}
			}))
		} else {
			x.raw(mk("stco", func(x *box) {
				x.full(0, 0)
				x.u32(uint32(n))
				for i := 0; i < n; i++ {
					x.u32(uint32(offsetOf(p, i)))
				}
			}))
		}
	})
}

func offsetOf(p *trackPlan, i int) uint64 {
	if p.offsets == nil {
		return 0
	}
	return p.offsets[i]
}

func sampleEntryName(codec string) string {
	c := strings.ToLower(codec)
	switch {
	case strings.HasPrefix(c, "avc1"), strings.HasPrefix(c, "avc3"):
		return "avc1"
	case strings.HasPrefix(c, "vp09"), c == "vp9":
		return "vp09"
	case strings.HasPrefix(c, "av01"):
		return "av01"
	case strings.HasPrefix(c, "mp4a"), c == "aac":
		return "mp4a"
	case c == "opus":
		return "Opus"
	}
	return ""
}

func sampleEntry(t *Track) []byte {
	name := sampleEntryName(t.Codec)
	if t.Kind == "video" {
		return mk(name, func(x *box) {
			x.zero(6)
			x.u16(1)
			x.zero(16)
			x.u16(uint16(t.Width))
			x.u16(uint16(t.Height))
			x.u32(0x00480000)
			x.u32(0x00480000)
			x.u32(0)
			x.u16(1)
			x.zero(32)
			x.u16(0x0018)
			x.u16(0xFFFF)
			switch name {
			case "avc1":
				x.raw(mk("avcC", func(x *box) { x.raw(t.Description) }))
			case "vp09":
				x.raw(mk("vpcC", func(x *box) { x.raw(vpcC(t.Codec)) }))
			case "av01":
				x.raw(mk("av1C", func(x *box) { x.raw(av1C(t)) }))
			}
			x.raw(mk("pasp", func(x *box) { x.u32(1); x.u32(1) }))
		})
	}
	return mk(name, func(x *box) {
		x.zero(6)
		x.u16(1)
		x.zero(8)
		ch := t.Channels
		if ch <= 0 {
			ch = 2
		}
		x.u16(uint16(ch))
		x.u16(16)
		x.u16(0)
		x.u16(0)
		rate := t.SampleRate
		if rate > 0xFFFF {
			rate = 0
		}
		x.u32(uint32(rate) << 16)
		if name == "Opus" {
			x.raw(mk("dOps", func(x *box) { x.raw(dOps(t)) }))
		} else {
			x.raw(esds(t))
		}
	})
}

// vpcC builds a VP9 codec configuration from a codec string such as
// "vp09.00.10.08". Missing fields default to 8 bit 4:2:0 BT.709.
func vpcC(codec string) []byte {
	profile, level, depth := 0, 10, 8
	parts := strings.Split(codec, ".")
	get := func(i, def int) int {
		if i < len(parts) {
			if v, err := strconv.Atoi(parts[i]); err == nil {
				return v
			}
		}
		return def
	}
	profile = get(1, profile)
	level = get(2, level)
	depth = get(3, depth)
	x := &box{}
	x.full(1, 0)
	x.u8(uint8(profile))
	x.u8(uint8(level))
	x.u8(uint8(depth<<4 | 1<<1)) // 4:2:0 colocated, limited range
	x.u8(1)
	x.u8(1)
	x.u8(1)
	x.u16(0)
	return x.b
}

func av1C(t *Track) []byte {
	if len(t.Description) > 0 {
		return t.Description
	}
	// Minimal configuration: version 1, main profile, level from the codec
	// string, 8 bit 4:2:0. The sequence header travels in the key frames.
	level := 8
	parts := strings.Split(t.Codec, ".")
	if len(parts) > 2 && len(parts[2]) >= 2 {
		if v, err := strconv.Atoi(parts[2][:2]); err == nil {
			level = v
		}
	}
	return []byte{0x81, byte(level & 0x1F), 0x0C, 0x00}
}

func dOps(t *Track) []byte {
	ch := t.Channels
	if ch <= 0 {
		ch = 2
	}
	preSkip := uint16(312)
	rate := uint32(t.SampleRate)
	// An OpusHead from the encoder carries the real pre-skip
	if d := t.Description; len(d) >= 19 && string(d[:8]) == "OpusHead" {
		preSkip = binary.LittleEndian.Uint16(d[10:12])
		rate = binary.LittleEndian.Uint32(d[12:16])
	}
	x := &box{}
	x.u8(0)
	x.u8(uint8(ch))
	x.u16(preSkip)
	x.u32(rate)
	x.u16(0)
	x.u8(0)
	return x.b
}

func descriptor(tag byte, body []byte) []byte {
	out := []byte{tag}
	n := len(body)
	out = append(out, byte(0x80|(n>>21)&0x7F), byte(0x80|(n>>14)&0x7F), byte(0x80|(n>>7)&0x7F), byte(n&0x7F))
	return append(out, body...)
}

func esds(t *Track) []byte {
	asc := t.Description
	if len(asc) == 0 {
		asc = defaultASC(t.SampleRate, t.Channels)
	}
	dec := &box{}
	dec.u8(0x40) // MPEG-4 audio
	dec.u8(0x15) // audio stream
	dec.u8(0)
	dec.u16(0)
	dec.u32(0)
	dec.u32(0)
	decBody := append(dec.b, descriptor(0x05, asc)...)
	es := &box{}
	es.u16(1)
	es.u8(0)
	esBody := append(es.b, descriptor(0x04, decBody)...)
	esBody = append(esBody, descriptor(0x06, []byte{0x02})...)
	return mk("esds", func(x *box) {
		x.full(0, 0)
		x.raw(descriptor(0x03, esBody))
	})
}

var aacRates = []int{96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350}

// defaultASC builds an AAC-LC AudioSpecificConfig for encoders that do not
// report one.
func defaultASC(rate, ch int) []byte {
	idx := 3
	for i, r := range aacRates {
		if r == rate {
			idx = i
		}
	}
	if ch <= 0 {
		ch = 2
	}
	v := uint16(2)<<11 | uint16(idx)<<7 | uint16(ch)<<3
	return []byte{byte(v >> 8), byte(v)}
}
