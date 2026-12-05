//go:build js && wasm

// Command reelcore is the WebAssembly core of the Reel Studio web app. It is
// loaded by "Reel Studio/wasm/worker.js" inside a Web Worker and registers a
// global ReelCore object whose functions take and return typed arrays.
package main

import (
	"encoding/binary"
	"math"
	"syscall/js"
	"unsafe"

	"imuslab.com/arozos/reelwasm/dsp"
	"imuslab.com/arozos/reelwasm/gifenc"
	"imuslab.com/arozos/reelwasm/mp4"
	"imuslab.com/arozos/reelwasm/tts"
)

const version = "1.0.0"

var gifs = map[int]*gifenc.Encoder{}
var nextGif = 1

func bytesOf(v js.Value) []byte {
	n := v.Get("byteLength").Int()
	b := make([]byte, n)
	if n > 0 {
		js.CopyBytesToGo(b, v)
	}
	return b
}

func floatsOf(v js.Value) []float32 {
	b := bytesOf(v)
	if len(b) < 4 {
		return nil
	}
	return unsafe.Slice((*float32)(unsafe.Pointer(&b[0])), len(b)/4)
}

func toJSBytes(b []byte) js.Value {
	arr := js.Global().Get("Uint8Array").New(len(b))
	if len(b) > 0 {
		js.CopyBytesToJS(arr, b)
	}
	return arr
}

func toJSFloats(f []float32) js.Value {
	if len(f) == 0 {
		return toJSBytes(nil)
	}
	return toJSBytes(unsafe.Slice((*byte)(unsafe.Pointer(&f[0])), len(f)*4))
}

func fail(msg string) js.Value {
	return js.ValueOf(map[string]any{"error": msg})
}

// wrap converts a panic into an error result so one bad call cannot kill the
// worker.
func wrap(fn func(args []js.Value) js.Value) js.Func {
	return js.FuncOf(func(this js.Value, args []js.Value) (res any) {
		defer func() {
			if r := recover(); r != nil {
				res = fail("reelcore: internal error")
			}
		}()
		return fn(args)
	})
}

type trackMeta struct {
	Kind       string
	Codec      string
	Width      int
	Height     int
	SampleRate int
	Channels   int
}

func main() {
	api := map[string]any{
		"version": js.FuncOf(func(js.Value, []js.Value) any { return version }),
		// peaks(samples, buckets) -> min/max pairs
		"peaks": wrap(func(a []js.Value) js.Value {
			return toJSFloats(dsp.Peaks(floatsOf(a[0]), a[1].Int()))
		}),
		// denoise(samples, strength) -> samples
		"denoise": wrap(func(a []js.Value) js.Value {
			return toJSFloats(dsp.Denoise(floatsOf(a[0]), a[1].Float()))
		}),
		// silence(samples, sampleRate, thresholdDB, minDur) -> [start, end, start, end, ...]
		"silence": wrap(func(a []js.Value) js.Value {
			spans := dsp.DetectSilence(floatsOf(a[0]), a[1].Int(), a[2].Float(), a[3].Float())
			out := make([]any, 0, len(spans)*2)
			for _, s := range spans {
				out = append(out, s.Start, s.End)
			}
			return js.ValueOf(out)
		}),
		// loudness(samples) -> dBFS
		"loudness": wrap(func(a []js.Value) js.Value {
			return js.ValueOf(dsp.Loudness(floatsOf(a[0])))
		}),
		// mp4([track...], [table...], [description...]) -> {header, order}
		// A track is {kind, codec, width, height, sampleRate, channels}.
		// Each table holds 24 byte records: size u32, flags u32, pts f64, dur f64.
		"mp4": wrap(func(a []js.Value) js.Value {
			metas := make([]trackMeta, a[0].Length())
			for i := range metas {
				m := a[0].Index(i)
				num := func(k string) int {
					if v := m.Get(k); v.Type() == js.TypeNumber {
						return v.Int()
					}
					return 0
				}
				metas[i] = trackMeta{Kind: m.Get("kind").String(), Codec: m.Get("codec").String(),
					Width: num("width"), Height: num("height"), SampleRate: num("sampleRate"), Channels: num("channels")}
			}
			tracks := make([]mp4.Track, len(metas))
			for i, m := range metas {
				tb := bytesOf(a[1].Index(i))
				samples := make([]mp4.Sample, len(tb)/24)
				for k := range samples {
					r := tb[k*24:]
					samples[k] = mp4.Sample{
						Size: binary.LittleEndian.Uint32(r),
						Key:  binary.LittleEndian.Uint32(r[4:])&1 == 1,
						PTS:  int64(math.Float64frombits(binary.LittleEndian.Uint64(r[8:]))),
						Dur:  int64(math.Float64frombits(binary.LittleEndian.Uint64(r[16:]))),
					}
				}
				var desc []byte
				if d := a[2].Index(i); !d.IsNull() && !d.IsUndefined() {
					desc = bytesOf(d)
				}
				tracks[i] = mp4.Track{Kind: m.Kind, Codec: m.Codec, Width: m.Width, Height: m.Height,
					SampleRate: m.SampleRate, Channels: m.Channels, Description: desc, Samples: samples}
			}
			head, order, err := mp4.Build(tracks)
			if err != nil {
				return fail(err.Error())
			}
			ord := make([]byte, len(order)*8)
			for i, r := range order {
				binary.LittleEndian.PutUint32(ord[i*8:], uint32(r.Track))
				binary.LittleEndian.PutUint32(ord[i*8+4:], uint32(r.Index))
			}
			return js.ValueOf(map[string]any{"header": toJSBytes(head), "order": toJSBytes(ord)})
		}),
		"gifStart": wrap(func(a []js.Value) js.Value {
			e, err := gifenc.New(a[0].Int(), a[1].Int(), a[2].Truthy())
			if err != nil {
				return fail(err.Error())
			}
			id := nextGif
			nextGif++
			gifs[id] = e
			return js.ValueOf(id)
		}),
		"gifFrame": wrap(func(a []js.Value) js.Value {
			e := gifs[a[0].Int()]
			if e == nil {
				return fail("gif: unknown animation")
			}
			if err := e.AddFrame(bytesOf(a[1]), a[2].Int()); err != nil {
				return fail(err.Error())
			}
			return js.ValueOf(e.Frames())
		}),
		"gifFinish": wrap(func(a []js.Value) js.Value {
			id := a[0].Int()
			e := gifs[id]
			delete(gifs, id)
			if e == nil {
				return fail("gif: unknown animation")
			}
			data, err := e.Finish()
			if err != nil {
				return fail(err.Error())
			}
			return toJSBytes(data)
		}),
		// tts(text, voice, rate, pitchSemitones) -> {samples, sampleRate}
		"tts": wrap(func(a []js.Value) js.Value {
			out := tts.Speak(a[0].String(), tts.Options{
				Voice: tts.VoiceByName(a[1].String()),
				Rate:  a[2].Float(),
				Pitch: a[3].Float(),
			})
			return js.ValueOf(map[string]any{"samples": toJSFloats(out), "sampleRate": tts.SampleRate})
		}),
		"voices": wrap(func([]js.Value) js.Value {
			names := make([]any, len(tts.Voices))
			for i, v := range tts.Voices {
				names[i] = v.Name
			}
			return js.ValueOf(names)
		}),
		"phonemes": wrap(func(a []js.Value) js.Value {
			return js.ValueOf(tts.Phonemes(a[0].String()))
		}),
	}
	js.Global().Set("ReelCore", js.ValueOf(api))
	if cb := js.Global().Get("onReelCoreReady"); cb.Type() == js.TypeFunction {
		cb.Invoke()
	}
	select {}
}
