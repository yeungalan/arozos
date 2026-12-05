package dsp

import (
	"math"
	"sort"
)

// Peaks reduces samples to buckets (min, max) pairs for drawing a waveform.
// The result has 2*buckets values: out[2*i] is the minimum and out[2*i+1]
// the maximum of bucket i. An empty input gives an all-zero result.
func Peaks(samples []float32, buckets int) []float32 {
	if buckets <= 0 {
		return nil
	}
	out := make([]float32, buckets*2)
	n := len(samples)
	if n == 0 {
		return out
	}
	for b := 0; b < buckets; b++ {
		start := int(int64(b) * int64(n) / int64(buckets))
		end := int(int64(b+1) * int64(n) / int64(buckets))
		if end <= start {
			end = start + 1
		}
		if end > n {
			end = n
		}
		if start >= n {
			start = n - 1
		}
		lo, hi := samples[start], samples[start]
		for _, s := range samples[start:end] {
			if s < lo {
				lo = s
			}
			if s > hi {
				hi = s
			}
		}
		out[2*b] = lo
		out[2*b+1] = hi
	}
	return out
}

// Span is a time range in seconds.
type Span struct {
	Start float64
	End   float64
}

// DetectSilence returns the ranges where the signal stays below thresholdDB
// (dBFS, e.g. -40) for at least minDur seconds. The level is measured as RMS
// over 20 ms windows, so short clicks inside a pause do not split it.
func DetectSilence(samples []float32, sampleRate int, thresholdDB, minDur float64) []Span {
	if sampleRate <= 0 || len(samples) == 0 {
		return nil
	}
	win := sampleRate / 50
	if win < 1 {
		win = 1
	}
	limit := math.Pow(10, thresholdDB/20)
	var spans []Span
	silentFrom := -1
	frames := (len(samples) + win - 1) / win
	flush := func(endFrame int) {
		if silentFrom < 0 {
			return
		}
		s := float64(silentFrom*win) / float64(sampleRate)
		e := float64(endFrame*win) / float64(sampleRate)
		total := float64(len(samples)) / float64(sampleRate)
		if e > total {
			e = total
		}
		if e-s >= minDur {
			spans = append(spans, Span{Start: s, End: e})
		}
		silentFrom = -1
	}
	for f := 0; f < frames; f++ {
		start := f * win
		end := start + win
		if end > len(samples) {
			end = len(samples)
		}
		var sum float64
		for _, v := range samples[start:end] {
			sum += float64(v) * float64(v)
		}
		rms := math.Sqrt(sum / float64(end-start))
		if rms < limit {
			if silentFrom < 0 {
				silentFrom = f
			}
		} else {
			flush(f)
		}
	}
	flush(frames)
	return spans
}

// Loudness returns the RMS level of samples in dBFS (-120 for silence).
func Loudness(samples []float32) float64 {
	if len(samples) == 0 {
		return -120
	}
	var sum float64
	for _, v := range samples {
		sum += float64(v) * float64(v)
	}
	rms := math.Sqrt(sum / float64(len(samples)))
	if rms <= 1e-6 {
		return -120
	}
	return 20 * math.Log10(rms)
}

// percentile returns the p-th percentile (0..1) of v without modifying it.
func percentile(v []float64, p float64) float64 {
	if len(v) == 0 {
		return 0
	}
	c := append([]float64(nil), v...)
	sort.Float64s(c)
	idx := int(p * float64(len(c)-1))
	return c[idx]
}
