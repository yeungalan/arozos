package dsp

import (
	"math"
	"sort"
)

const (
	frameSize = 1024
	hopSize   = 256
)

// Denoise removes steady background noise (hiss, hum, fans) with spectral
// gating. The noise profile is learnt from the quietest tenth of the signal,
// then every short-time spectrum is attenuated where it does not rise clearly
// above that profile. strength runs from 0 (no change) to 1 (aggressive).
// The output has the same length as the input.
func Denoise(samples []float32, strength float64) []float32 {
	n := len(samples)
	out := make([]float32, n)
	if strength <= 0 || n < frameSize {
		copy(out, samples)
		return out
	}
	if strength > 1 {
		strength = 1
	}
	win := hann(frameSize)
	bins := frameSize/2 + 1
	frames := (n-frameSize)/hopSize + 1
	if (frames-1)*hopSize+frameSize < n {
		frames++
	}

	// Pass 1: energy of every frame, to find the quiet ones
	energy := make([]float64, frames)
	for f := 0; f < frames; f++ {
		start := f * hopSize
		var sum float64
		for i := 0; i < frameSize && start+i < n; i++ {
			v := float64(samples[start+i])
			sum += v * v
		}
		energy[f] = sum
	}
	order := make([]int, frames)
	for i := range order {
		order[i] = i
	}
	sort.Slice(order, func(a, b int) bool { return energy[order[a]] < energy[order[b]] })
	quiet := frames / 10
	if quiet < 1 {
		quiet = 1
	}
	if quiet > 400 {
		quiet = 400
	}

	re := make([]float64, frameSize)
	im := make([]float64, frameSize)
	load := func(f int) {
		start := f * hopSize
		for i := 0; i < frameSize; i++ {
			v := 0.0
			if start+i < n {
				v = float64(samples[start+i])
			}
			re[i] = v * win[i]
			im[i] = 0
		}
		fft(re, im, false)
	}

	noise := make([]float64, bins)
	for _, f := range order[:quiet] {
		load(f)
		for k := 0; k < bins; k++ {
			noise[k] += math.Hypot(re[k], im[k])
		}
	}
	for k := range noise {
		noise[k] /= float64(quiet)
	}

	// Pass 2: gate every frame and overlap-add the result
	over := 1.0 + 3.0*strength
	floor := 1.0 - 0.9*strength
	if floor < 0.06 {
		floor = 0.06
	}
	acc := make([]float64, n+frameSize)
	norm := make([]float64, n+frameSize)
	prevGain := make([]float64, bins)
	for k := range prevGain {
		prevGain[k] = 1
	}
	gain := make([]float64, bins)
	for f := 0; f < frames; f++ {
		load(f)
		for k := 0; k < bins; k++ {
			mag := math.Hypot(re[k], im[k])
			p := mag * mag
			nz := over * noise[k] * noise[k]
			g := floor
			if p > 1e-12 {
				g = (p - nz) / p
			}
			if g < floor {
				g = floor
			}
			// Fast attack, slow release reduces "musical noise"
			if g < prevGain[k] {
				g = 0.5*g + 0.5*prevGain[k]
			}
			gain[k] = g
		}
		// Smooth across neighbouring bins
		for k := 0; k < bins; k++ {
			a, c := k-1, k+1
			if a < 0 {
				a = 0
			}
			if c >= bins {
				c = bins - 1
			}
			prevGain[k] = (gain[a] + 2*gain[k] + gain[c]) / 4
		}
		for k := 0; k < bins; k++ {
			re[k] *= prevGain[k]
			im[k] *= prevGain[k]
			if k > 0 && k < frameSize/2 {
				re[frameSize-k] = re[k]
				im[frameSize-k] = -im[k]
			}
		}
		fft(re, im, true)
		start := f * hopSize
		for i := 0; i < frameSize; i++ {
			acc[start+i] += re[i] * win[i]
			norm[start+i] += win[i] * win[i]
		}
	}
	for i := 0; i < n; i++ {
		if norm[i] > 1e-6 {
			out[i] = float32(acc[i] / norm[i])
		} else {
			out[i] = samples[i]
		}
	}
	return out
}
