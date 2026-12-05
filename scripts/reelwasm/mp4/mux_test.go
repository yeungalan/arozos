package mp4

import (
	"bytes"
	"encoding/binary"
	"testing"
)

// findBox returns the payload of the first box with the given path below the
// top level of data, e.g. "moov/trak/mdia/minf/stbl/stco".
func findBox(t *testing.T, data []byte, path ...string) []byte {
	t.Helper()
	cur := data
	for _, name := range path {
		found := false
		for off := 0; off+8 <= len(cur); {
			size := int(binary.BigEndian.Uint32(cur[off:]))
			typ := string(cur[off+4 : off+8])
			if size < 8 || off+size > len(cur) {
				t.Fatalf("bad box %q size %d at %d", typ, size, off)
			}
			if typ == name {
				body := cur[off+8 : off+size]
				if name == "stsd" {
					body = body[8:]
				}
				cur = body
				found = true
				break
			}
			off += size
		}
		if !found {
			t.Fatalf("box %s not found", name)
		}
	}
	return cur
}

func videoTrack(n int, reorder bool) Track {
	tr := Track{Kind: "video", Codec: "avc1.42001f", Width: 640, Height: 360, Description: []byte{1, 2, 3}}
	for i := 0; i < n; i++ {
		pts := int64(i) * 33333
		if reorder && i%3 == 1 {
			pts += 33333
		} else if reorder && i%3 == 2 {
			pts -= 33333
		}
		tr.Samples = append(tr.Samples, Sample{Size: uint32(100 + i), PTS: pts, Dur: 33333, Key: i == 0})
	}
	return tr
}

func audioTrack(n int, codec string) Track {
	tr := Track{Kind: "audio", Codec: codec, SampleRate: 48000, Channels: 2}
	for i := 0; i < n; i++ {
		tr.Samples = append(tr.Samples, Sample{Size: 50, PTS: int64(i) * 20000, Dur: 20000, Key: true})
	}
	return tr
}

func TestBuildLayout(t *testing.T) {
	tracks := []Track{videoTrack(30, false), audioTrack(50, "opus")}
	head, order, err := Build(tracks)
	if err != nil {
		t.Fatal(err)
	}
	if len(order) != 80 {
		t.Fatalf("order has %d entries, want 80", len(order))
	}
	if string(head[4:8]) != "ftyp" {
		t.Fatalf("file does not start with ftyp")
	}
	// The mdat header is the last 8 bytes and its size covers the payload
	var payload int
	for _, r := range order {
		payload += int(tracks[r.Track].Samples[r.Index].Size)
	}
	mdat := head[len(head)-8:]
	if string(mdat[4:]) != "mdat" || int(binary.BigEndian.Uint32(mdat)) != payload+8 {
		t.Fatalf("bad mdat header %v", mdat)
	}
	// The first chunk offset of the first track points right after the header
	stco := findBox(t, head, "moov", "trak", "mdia", "minf", "stbl", "stco")
	first := binary.BigEndian.Uint32(stco[8:])
	if int(first) != len(head) {
		t.Errorf("first offset %d, header length %d", first, len(head))
	}
	stsd := findBox(t, head, "moov", "trak", "mdia", "minf", "stbl", "stsd")
	if !bytes.Contains(stsd, []byte("avcC")) {
		t.Errorf("avc1 entry has no avcC")
	}
}

func TestInterleaveIsTimeOrdered(t *testing.T) {
	tracks := []Track{videoTrack(10, false), audioTrack(10, "mp4a.40.2")}
	_, order, err := Build(tracks)
	if err != nil {
		t.Fatal(err)
	}
	last := int64(-1)
	for _, r := range order {
		pts := tracks[r.Track].Samples[r.Index].PTS
		if pts < last-34000 {
			t.Fatalf("sample at %d after %d", pts, last)
		}
		if pts > last {
			last = pts
		}
	}
}

func TestReorderedVideoGetsCtts(t *testing.T) {
	head, _, err := Build([]Track{videoTrack(9, true)})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(head, []byte("ctts")) {
		t.Errorf("missing ctts for B-frames")
	}
	if !bytes.Contains(head, []byte("elst")) {
		t.Errorf("missing edit list for B-frame delay")
	}
	if !bytes.Contains(head, []byte("stss")) {
		t.Errorf("missing sync sample table")
	}
}

func TestErrors(t *testing.T) {
	tests := []struct {
		name   string
		tracks []Track
	}{
		{"no tracks", nil},
		{"empty track", []Track{{Kind: "video", Codec: "avc1", Width: 1, Height: 1}}},
		{"bad codec", []Track{{Kind: "audio", Codec: "flac", SampleRate: 48000, Samples: []Sample{{Size: 1}}}}},
		{"no size", []Track{{Kind: "video", Codec: "vp09.00.10.08", Samples: []Sample{{Size: 1}}}}},
	}
	for _, tc := range tests {
		if _, _, err := Build(tc.tracks); err == nil {
			t.Errorf("%s: expected an error", tc.name)
		}
	}
}

func TestCodecEntries(t *testing.T) {
	tests := []struct {
		codec string
		want  string
	}{
		{"avc1.640028", "avc1"},
		{"vp09.00.10.08", "vp09"},
		{"av01.0.08M.08", "av01"},
		{"mp4a.40.2", "mp4a"},
		{"opus", "Opus"},
		{"flac", ""},
	}
	for _, tc := range tests {
		if got := sampleEntryName(tc.codec); got != tc.want {
			t.Errorf("%s: got %q want %q", tc.codec, got, tc.want)
		}
	}
	if v := vpcC("vp09.02.31.10"); v[4] != 2 || v[5] != 31 || v[6]>>4 != 10 {
		t.Errorf("vpcC fields wrong: %v", v)
	}
	asc := defaultASC(44100, 2)
	if asc[0] != 0x12 || asc[1] != 0x10 {
		t.Errorf("AAC config for 44.1 kHz stereo = %x", asc)
	}
	head := []byte("OpusHead\x01\x02\x38\x01\x80\xbb\x00\x00\x00\x00\x00")
	d := dOps(&Track{Channels: 2, SampleRate: 48000, Description: head})
	if binary.BigEndian.Uint16(d[2:]) != 0x0138 || binary.BigEndian.Uint32(d[4:]) != 48000 {
		t.Errorf("dOps did not use OpusHead: %v", d)
	}
}
