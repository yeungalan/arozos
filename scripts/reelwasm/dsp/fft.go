// Package dsp holds the audio routines Reel Studio runs in WebAssembly:
// waveform peaks for the timeline, spectral noise suppression and silence
// detection. Everything works on mono float32 samples in the range -1..1.
package dsp

import "math"

// fft is an in-place iterative radix-2 complex FFT. len(re) must be a power
// of two and equal to len(im). inverse selects the inverse transform, which
// is scaled by 1/n so that fft(fft(x), inverse) returns x.
func fft(re, im []float64, inverse bool) {
	n := len(re)
	if n < 2 {
		return
	}
	// Bit reversal permutation
	j := 0
	for i := 1; i < n; i++ {
		bit := n >> 1
		for ; j&bit != 0; bit >>= 1 {
			j ^= bit
		}
		j |= bit
		if i < j {
			re[i], re[j] = re[j], re[i]
			im[i], im[j] = im[j], im[i]
		}
	}
	sign := -1.0
	if inverse {
		sign = 1.0
	}
	for size := 2; size <= n; size <<= 1 {
		ang := sign * 2 * math.Pi / float64(size)
		wr, wi := math.Cos(ang), math.Sin(ang)
		half := size >> 1
		for start := 0; start < n; start += size {
			cr, ci := 1.0, 0.0
			for k := 0; k < half; k++ {
				a := start + k
				b := a + half
				tr := re[b]*cr - im[b]*ci
				ti := re[b]*ci + im[b]*cr
				re[b] = re[a] - tr
				im[b] = im[a] - ti
				re[a] += tr
				im[a] += ti
				cr, ci = cr*wr-ci*wi, cr*wi+ci*wr
			}
		}
	}
	if inverse {
		inv := 1 / float64(n)
		for i := range re {
			re[i] *= inv
			im[i] *= inv
		}
	}
}

// hann returns a periodic Hann window of length n.
func hann(n int) []float64 {
	w := make([]float64, n)
	for i := range w {
		w[i] = 0.5 - 0.5*math.Cos(2*math.Pi*float64(i)/float64(n))
	}
	return w
}
