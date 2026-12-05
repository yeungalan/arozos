package tts

import (
	"math"
	"math/rand"
	"strings"
)

// SampleRate of the synthesised audio.
const SampleRate = 22050

type class int

const (
	vowel class = iota
	diphthong
	liquid // L R W Y
	nasal
	stop
	fricative
	affricate
	aspirate
)

// phone describes the acoustics of one phoneme (adult male formants, Hz).
type phone struct {
	cls     class
	voiced  bool
	f       [3]float64 // formant targets (start)
	f2      [3]float64 // end targets of diphthongs
	dur     float64    // base duration, ms
	noiseF  float64    // centre of frication / burst noise
	noiseA  float64    // frication amplitude
	reduced bool       // AX, IH-like unstressed vowels
}

var phones = map[string]phone{
	"IY": {cls: vowel, voiced: true, f: [3]float64{280, 2250, 2890}, dur: 130},
	"IH": {cls: vowel, voiced: true, f: [3]float64{400, 1920, 2560}, dur: 85},
	"EH": {cls: vowel, voiced: true, f: [3]float64{550, 1770, 2490}, dur: 100},
	"AE": {cls: vowel, voiced: true, f: [3]float64{690, 1660, 2490}, dur: 140},
	"AA": {cls: vowel, voiced: true, f: [3]float64{710, 1100, 2540}, dur: 140},
	"AO": {cls: vowel, voiced: true, f: [3]float64{590, 880, 2540}, dur: 140},
	"UH": {cls: vowel, voiced: true, f: [3]float64{450, 1030, 2380}, dur: 85},
	"UW": {cls: vowel, voiced: true, f: [3]float64{310, 870, 2250}, dur: 130},
	"ER": {cls: vowel, voiced: true, f: [3]float64{490, 1350, 1690}, dur: 130},
	"AH": {cls: vowel, voiced: true, f: [3]float64{620, 1220, 2550}, dur: 90},
	"AX": {cls: vowel, voiced: true, f: [3]float64{500, 1500, 2500}, dur: 60, reduced: true},
	"EY": {cls: diphthong, voiced: true, f: [3]float64{480, 1980, 2580}, f2: [3]float64{330, 2200, 2800}, dur: 150},
	"OW": {cls: diphthong, voiced: true, f: [3]float64{540, 950, 2400}, f2: [3]float64{360, 820, 2300}, dur: 150},
	"AY": {cls: diphthong, voiced: true, f: [3]float64{700, 1150, 2500}, f2: [3]float64{380, 2000, 2600}, dur: 180},
	"AW": {cls: diphthong, voiced: true, f: [3]float64{700, 1150, 2450}, f2: [3]float64{400, 900, 2300}, dur: 180},
	"OY": {cls: diphthong, voiced: true, f: [3]float64{560, 880, 2450}, f2: [3]float64{380, 1950, 2600}, dur: 190},
	"L":  {cls: liquid, voiced: true, f: [3]float64{330, 1050, 2800}, dur: 65},
	"R":  {cls: liquid, voiced: true, f: [3]float64{330, 1100, 1450}, dur: 65},
	"W":  {cls: liquid, voiced: true, f: [3]float64{290, 650, 2150}, dur: 60},
	"Y":  {cls: liquid, voiced: true, f: [3]float64{270, 2100, 3000}, dur: 60},
	"M":  {cls: nasal, voiced: true, f: [3]float64{260, 1000, 2200}, dur: 70},
	"N":  {cls: nasal, voiced: true, f: [3]float64{260, 1650, 2600}, dur: 65},
	"NG": {cls: nasal, voiced: true, f: [3]float64{260, 2200, 2700}, dur: 75},
	"B":  {cls: stop, voiced: true, f: [3]float64{220, 900, 2100}, dur: 70, noiseF: 900, noiseA: 0.35},
	"D":  {cls: stop, voiced: true, f: [3]float64{220, 1700, 2600}, dur: 65, noiseF: 3500, noiseA: 0.4},
	"G":  {cls: stop, voiced: true, f: [3]float64{220, 1990, 2850}, dur: 75, noiseF: 2000, noiseA: 0.4},
	"P":  {cls: stop, f: [3]float64{220, 900, 2100}, dur: 85, noiseF: 900, noiseA: 0.5},
	"T":  {cls: stop, f: [3]float64{220, 1700, 2600}, dur: 80, noiseF: 4000, noiseA: 0.55},
	"K":  {cls: stop, f: [3]float64{220, 1990, 2850}, dur: 85, noiseF: 2200, noiseA: 0.55},
	"F":  {cls: fricative, f: [3]float64{340, 1100, 2100}, dur: 95, noiseF: 6000, noiseA: 0.18},
	"V":  {cls: fricative, voiced: true, f: [3]float64{340, 1100, 2100}, dur: 65, noiseF: 6000, noiseA: 0.12},
	"TH": {cls: fricative, f: [3]float64{340, 1400, 2200}, dur: 95, noiseF: 5000, noiseA: 0.14},
	"DH": {cls: fricative, voiced: true, f: [3]float64{340, 1400, 2200}, dur: 55, noiseF: 5000, noiseA: 0.1},
	"S":  {cls: fricative, f: [3]float64{340, 1720, 2620}, dur: 105, noiseF: 5500, noiseA: 0.55},
	"Z":  {cls: fricative, voiced: true, f: [3]float64{340, 1720, 2620}, dur: 80, noiseF: 5500, noiseA: 0.35},
	"SH": {cls: fricative, f: [3]float64{340, 1840, 2750}, dur: 110, noiseF: 2900, noiseA: 0.55},
	"ZH": {cls: fricative, voiced: true, f: [3]float64{340, 1840, 2750}, dur: 80, noiseF: 2900, noiseA: 0.35},
	"HH": {cls: aspirate, f: [3]float64{500, 1500, 2500}, dur: 60},
	"CH": {cls: affricate, f: [3]float64{340, 1840, 2750}, dur: 120, noiseF: 2900, noiseA: 0.5},
	"JH": {cls: affricate, voiced: true, f: [3]float64{340, 1840, 2750}, dur: 95, noiseF: 2900, noiseA: 0.35},
}

// Voice shapes the synthesiser: pitch, formant scale and character.
type Voice struct {
	Name     string
	Pitch    float64 // base F0 in Hz
	Formant  float64 // formant scale (1 = adult male)
	Breath   float64 // aspiration mixed into voicing
	Monotone bool
}

// Voices offered by the editor.
var Voices = []Voice{
	{Name: "Nova", Pitch: 205, Formant: 1.17, Breath: 0.08},
	{Name: "Orion", Pitch: 112, Formant: 1.0, Breath: 0.03},
	{Name: "Lyra", Pitch: 235, Formant: 1.2, Breath: 0.12},
	{Name: "Atlas", Pitch: 88, Formant: 0.93, Breath: 0.02},
	{Name: "Pip", Pitch: 290, Formant: 1.32, Breath: 0.05},
	{Name: "Robot", Pitch: 100, Formant: 1.02, Monotone: true},
}

// VoiceByName returns the named voice, or the first one.
func VoiceByName(name string) Voice {
	for _, v := range Voices {
		if strings.EqualFold(v.Name, name) {
			return v
		}
	}
	return Voices[0]
}

type segment struct {
	ph       phone
	name     string
	samples  int
	stressed bool
	f0a, f0b float64
	silence  bool
}

// Options for Speak.
type Options struct {
	Voice Voice
	Rate  float64 // speaking rate, 1 = normal
	Pitch float64 // pitch shift in semitones
}

// Speak synthesises text and returns mono samples at SampleRate.
func Speak(text string, opt Options) []float32 {
	if opt.Rate <= 0 {
		opt.Rate = 1
	}
	if opt.Voice.Pitch == 0 {
		opt.Voice = Voices[0]
	}
	segs := plan(tokenize(text), opt)
	return render(segs, opt)
}

// Phonemes returns the phoneme string for text (for tests and debugging).
func Phonemes(text string) string {
	var parts []string
	for _, t := range tokenize(text) {
		if t.word != "" {
			parts = append(parts, strings.Join(wordPhonemes(t.word), " "))
		}
	}
	return strings.Join(parts, " | ")
}

func plan(tokens []token, opt Options) []segment {
	base := opt.Voice.Pitch * math.Pow(2, opt.Pitch/12)
	var segs []segment
	ms := func(v float64) int { return int(v / opt.Rate * SampleRate / 1000) }
	// Sentences give the pitch its declination
	var sentence []int
	flushSentence := func(final byte) {
		if len(sentence) == 0 {
			return
		}
		n := len(sentence)
		for k, si := range sentence {
			pos := float64(k) / math.Max(1, float64(n-1))
			f := base * (1.12 - 0.22*pos)
			if segs[si].stressed {
				f *= 1.18
			}
			segs[si].f0a, segs[si].f0b = f, f*0.98
		}
		last := sentence[n-1]
		switch final {
		case '?':
			segs[last].f0b = segs[last].f0a * 1.35
		case ',':
			segs[last].f0b = segs[last].f0a * 1.05
		default:
			segs[last].f0b = segs[last].f0a * 0.82
		}
		sentence = sentence[:0]
	}
	for _, t := range tokens {
		if t.word != "" {
			phs := wordPhonemes(t.word)
			stressDone := functionWords[t.word]
			for i, name := range phs {
				p, ok := phones[name]
				if !ok {
					continue
				}
				d := p.dur
				stressed := false
				if (p.cls == vowel || p.cls == diphthong) && !p.reduced && !stressDone {
					stressed, stressDone = true, true
					d *= 1.25
				} else if p.cls == vowel || p.cls == diphthong {
					d *= 0.8
				}
				if i == len(phs)-1 && t.final != 0 {
					d *= 1.35 // phrase final lengthening
				}
				segs = append(segs, segment{ph: p, name: name, samples: ms(d), stressed: stressed})
				if p.cls == vowel || p.cls == diphthong {
					sentence = append(sentence, len(segs)-1)
				}
			}
		}
		if t.final != 0 {
			flushSentence(t.final)
		}
		if t.pause > 0 {
			segs = append(segs, segment{silence: true, samples: int(t.pause / opt.Rate * SampleRate)})
		}
	}
	flushSentence('.')
	// Consonants take the pitch of the nearest vowel
	f0 := base
	for i := range segs {
		if segs[i].f0a > 0 {
			f0 = segs[i].f0b
			continue
		}
		next := f0
		for j := i + 1; j < len(segs); j++ {
			if segs[j].f0a > 0 {
				next = segs[j].f0a
				break
			}
		}
		segs[i].f0a, segs[i].f0b = f0, next
	}
	if opt.Voice.Monotone {
		for i := range segs {
			segs[i].f0a, segs[i].f0b = base, base
		}
	}
	return segs
}

// resonator is a two pole filter (Klatt 1980).
type resonator struct{ a, b, c, y1, y2 float64 }

func (r *resonator) set(f, bw float64) {
	t := 1.0 / SampleRate
	r.c = -math.Exp(-2 * math.Pi * bw * t)
	r.b = 2 * math.Exp(-math.Pi*bw*t) * math.Cos(2*math.Pi*f*t)
	r.a = 1 - r.b - r.c
}

func (r *resonator) step(x float64) float64 {
	y := r.a*x + r.b*r.y1 + r.c*r.y2
	r.y2, r.y1 = r.y1, y
	return y
}

func lerp(a, b, t float64) float64 { return a + (b-a)*t }

func render(segs []segment, opt Options) []float32 {
	total := 0
	for _, s := range segs {
		total += s.samples
	}
	out := make([]float32, total+SampleRate/10)
	rng := rand.New(rand.NewSource(7))
	scale := opt.Voice.Formant
	var f1, f2, f3, f4, f5, nz resonator
	f4.set(3500*scale, 250)
	f5.set(4300*scale, 300)
	var nasalPole resonator
	nasalPole.set(270, 100)

	prevF := [3]float64{500, 1500, 2500}
	phase := 0.0
	glottal := 0.0
	var av, af, ah float64 // smoothed amplitudes
	pos := 0
	for si, s := range segs {
		if s.silence {
			for i := 0; i < s.samples && pos < len(out); i++ {
				av *= 0.995
				af *= 0.99
				ah *= 0.99
				out[pos] = 0
				pos++
			}
			continue
		}
		next := s.ph.f
		if si+1 < len(segs) && !segs[si+1].silence {
			next = segs[si+1].ph.f
		}
		start := prevF
		for i := 0; i < s.samples; i++ {
			t := float64(i) / float64(s.samples)
			// Formant trajectory: move from the previous target, hold, and
			// lean towards the next phoneme at the end
			var cur [3]float64
			for k := 0; k < 3; k++ {
				target := s.ph.f[k]
				if s.ph.cls == diphthong {
					target = lerp(s.ph.f[k], s.ph.f2[k], math.Min(1, math.Max(0, (t-0.2)/0.7)))
				}
				switch {
				case t < 0.3:
					cur[k] = lerp(start[k], target, t/0.3)
				case t > 0.8 && s.ph.cls != stop:
					cur[k] = lerp(target, next[k], (t-0.8)/0.2*0.35)
				default:
					cur[k] = target
				}
			}
			if i%16 == 0 {
				f1.set(cur[0]*scale, 60+cur[0]*0.08)
				f2.set(cur[1]*scale, 80+cur[1]*0.04)
				f3.set(cur[2]*scale, 120)
			}
			// Target amplitudes per class
			tav, taf, tah := 0.0, 0.0, 0.0
			noiseF := s.ph.noiseF
			switch s.ph.cls {
			case vowel, diphthong:
				tav = 1
				if s.ph.reduced {
					tav = 0.75
				}
			case liquid:
				tav = 0.65
			case nasal:
				tav = 0.5
			case fricative:
				taf = s.ph.noiseA
				if s.ph.voiced {
					tav = 0.45
				}
			case aspirate:
				tah = 0.45
				if si+1 < len(segs) {
					for k := 0; k < 3; k++ {
						cur[k] = segs[si+1].ph.f[k]
					}
				}
			case stop, affricate:
				closure := 0.55
				if s.ph.cls == affricate {
					closure = 0.35
				}
				switch {
				case t < closure:
					if s.ph.voiced {
						tav = 0.12 // voice bar
					}
				case t < closure+0.12:
					taf = s.ph.noiseA * 1.6 // burst
					if s.ph.cls == affricate {
						taf = s.ph.noiseA
					}
				default:
					if s.ph.cls == affricate {
						taf = s.ph.noiseA
						if s.ph.voiced {
							tav = 0.35
						}
					} else if s.ph.voiced {
						tav = 0.7
					} else {
						tah = 0.4
					}
				}
			}
			// Smooth amplitude changes (about 3 ms)
			av += (tav - av) * 0.015
			af += (taf - af) * 0.03
			ah += (tah - ah) * 0.03

			f0 := lerp(s.f0a, s.f0b, t)
			f0 *= 1 + 0.004*math.Sin(float64(pos)*0.0021) // slight vibrato
			phase += f0 / SampleRate
			if phase >= 1 {
				phase -= 1
			}
			// Rosenberg glottal pulse; its derivative feeds the tract
			var g float64
			switch {
			case phase < 0.4:
				g = 0.5 * (1 - math.Cos(math.Pi*phase/0.4))
			case phase < 0.56:
				g = math.Cos(math.Pi * (phase - 0.4) / 0.32)
			default:
				g = 0
			}
			src := (g - glottal) * 6
			glottal = g
			noise := rng.Float64()*2 - 1
			excite := src*av + noise*(ah+opt.Voice.Breath*av*0.3)
			if opt.Voice.Monotone {
				excite = (src*0.6 + math.Copysign(0.4, math.Sin(2*math.Pi*phase))) * av
				excite += noise * ah
			}
			v := f1.step(excite)
			v = f2.step(v)
			v = f3.step(v)
			v = f4.step(v)
			v = f5.step(v)
			if s.ph.cls == nasal {
				v = nasalPole.step(v*0.6) + v*0.4
			}
			if af > 0.001 && noiseF > 0 {
				if i%16 == 0 {
					nz.set(noiseF*math.Sqrt(scale), noiseF*0.45)
				}
				v += nz.step(noise) * af * 2.2
			}
			if pos < len(out) {
				out[pos] = float32(v)
			}
			pos++
		}
		prevF = s.ph.f
		if s.ph.cls == diphthong {
			prevF = s.ph.f2
		}
	}
	// Normalise and remove DC
	var peak, dc float64
	for i := range out {
		dc = dc*0.995 + float64(out[i])*0.005
		out[i] -= float32(dc)
		if a := math.Abs(float64(out[i])); a > peak {
			peak = a
		}
	}
	if peak > 0 {
		g := float32(0.85 / peak)
		for i := range out {
			out[i] *= g
		}
	}
	return out
}
