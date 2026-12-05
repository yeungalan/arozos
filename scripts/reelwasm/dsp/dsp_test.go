package dsp

import (
	"math"
	"math/rand"
	"testing"
)

func TestFFTRoundTrip(t *testing.T) {
	re := make([]float64, 64)
	im := make([]float64, 64)
	for i := range re {
		re[i] = math.Sin(float64(i) * 0.3)
	}
	orig := append([]float64(nil), re...)
	fft(re, im, false)
	fft(re, im, true)
	for i := range re {
		if math.Abs(re[i]-orig[i]) > 1e-9 {
			t.Fatalf("sample %d: got %v want %v", i, re[i], orig[i])
		}
	}
}

func TestFFTFindsTone(t *testing.T) {
	n := 256
	re := make([]float64, n)
	im := make([]float64, n)
	for i := range re {
		re[i] = math.Cos(2 * math.Pi * 10 * float64(i) / float64(n))
	}
	fft(re, im, false)
	best, bestMag := 0, 0.0
	for k := 0; k < n/2; k++ {
		if m := math.Hypot(re[k], im[k]); m > bestMag {
			best, bestMag = k, m
		}
	}
	if best != 10 {
		t.Errorf("peak bin = %d, want 10", best)
	}
}

func TestPeaks(t *testing.T) {
	tests := []struct {
		name    string
		in      []float32
		buckets int
		want    []float32
	}{
		{"empty", nil, 2, []float32{0, 0, 0, 0}},
		{"two buckets", []float32{-1, 0.5, 0.2, 0.8}, 2, []float32{-1, 0.5, 0.2, 0.8}},
		{"more buckets than samples", []float32{0.5}, 2, []float32{0.5, 0.5, 0.5, 0.5}},
		{"no buckets", []float32{1}, 0, nil},
	}
	for _, tc := range tests {
		got := Peaks(tc.in, tc.buckets)
		if len(got) != len(tc.want) {
			t.Fatalf("%s: len %d want %d", tc.name, len(got), len(tc.want))
		}
		for i := range got {
			if got[i] != tc.want[i] {
				t.Errorf("%s: [%d]=%v want %v", tc.name, i, got[i], tc.want[i])
			}
		}
	}
}

func TestDetectSilence(t *testing.T) {
	sr := 8000
	s := make([]float32, sr*3)
	// 1 s tone, 1 s silence, 1 s tone
	for i := range s {
		if i < sr || i >= 2*sr {
			s[i] = float32(0.5 * math.Sin(float64(i)*0.2))
		}
	}
	spans := DetectSilence(s, sr, -40, 0.5)
	if len(spans) != 1 {
		t.Fatalf("got %d spans want 1: %v", len(spans), spans)
	}
	if math.Abs(spans[0].Start-1) > 0.05 || math.Abs(spans[0].End-2) > 0.05 {
		t.Errorf("span %v, want about 1..2", spans[0])
	}
	if got := DetectSilence(s, sr, -40, 1.5); len(got) != 0 {
		t.Errorf("min duration not honoured: %v", got)
	}
}

func TestLoudness(t *testing.T) {
	if got := Loudness(nil); got != -120 {
		t.Errorf("empty loudness %v", got)
	}
	s := []float32{1, -1, 1, -1}
	if got := Loudness(s); math.Abs(got) > 1e-9 {
		t.Errorf("full scale loudness %v want 0", got)
	}
}

func TestDenoiseReducesNoise(t *testing.T) {
	sr := 16000
	r := rand.New(rand.NewSource(1))
	n := sr * 2
	clean := make([]float32, n)
	noisy := make([]float32, n)
	for i := 0; i < n; i++ {
		// Tone only in the second half, noise everywhere
		if i > n/2 {
			clean[i] = float32(0.5 * math.Sin(2*math.Pi*440*float64(i)/float64(sr)))
		}
		noisy[i] = clean[i] + float32(0.05*r.NormFloat64())
	}
	out := Denoise(noisy, 0.8)
	if len(out) != n {
		t.Fatalf("length %d want %d", len(out), n)
	}
	before := Loudness(noisy[sr/10 : n/2-sr/10])
	after := Loudness(out[sr/10 : n/2-sr/10])
	if after > before-6 {
		t.Errorf("noise-only part: before %.1f dB after %.1f dB, want 6 dB less", before, after)
	}
	toneBefore := Loudness(noisy[n/2+sr/10 : n-sr/10])
	toneAfter := Loudness(out[n/2+sr/10 : n-sr/10])
	if toneAfter < toneBefore-3 {
		t.Errorf("tone lost too much level: %.1f -> %.1f dB", toneBefore, toneAfter)
	}
}

func TestDenoiseZeroStrengthIsCopy(t *testing.T) {
	in := []float32{0.1, 0.2, 0.3}
	out := Denoise(in, 0)
	for i := range in {
		if out[i] != in[i] {
			t.Fatalf("changed sample %d", i)
		}
	}
}

func TestPercentile(t *testing.T) {
	if got := percentile([]float64{5, 1, 3}, 0.5); got != 3 {
		t.Errorf("median = %v want 3", got)
	}
	if got := percentile(nil, 0.5); got != 0 {
		t.Errorf("empty = %v", got)
	}
}
