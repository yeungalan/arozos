package tts

import (
	"math"
	"strings"
	"testing"
)

func TestWordPhonemes(t *testing.T) {
	tests := []struct {
		word string
		want string
	}{
		{"CAT", "K AE T"},
		{"SHIP", "SH IH P"},
		{"MAKE", "M EY K"},
		{"WELCOME", "W EH L K AH M"},
		{"PHONE", "F OW N"},
		{"NIGHT", "N AY T"},
		{"BOOK", "B UH K"},
		{"THE", "DH AX"},
		{"STREET", "S T R IY T"},
		{"CHANNEL", "CH AE N AX L"},
	}
	for _, tc := range tests {
		got := strings.Join(wordPhonemes(tc.word), " ")
		if got != tc.want {
			t.Errorf("%s: got %q want %q", tc.word, got, tc.want)
		}
	}
}

func TestEveryRulePhonemeIsKnown(t *testing.T) {
	for letter, rules := range letterRules {
		for _, r := range rules {
			parts := strings.Split(r, "|")
			if len(parts) != 4 {
				t.Fatalf("rule %q of %c has %d parts", r, letter, len(parts))
			}
			if !strings.HasPrefix(parts[1], string(letter)) {
				t.Errorf("rule %q filed under %c", r, letter)
			}
			for _, p := range strings.Fields(parts[3]) {
				if _, ok := phones[p]; !ok {
					t.Errorf("rule %q uses unknown phoneme %s", r, p)
				}
			}
		}
	}
	for w, p := range dictionary {
		for _, ph := range strings.Fields(p) {
			if _, ok := phones[ph]; !ok {
				t.Errorf("dictionary word %s uses unknown phoneme %s", w, ph)
			}
		}
	}
}

func TestTokenize(t *testing.T) {
	toks := tokenize("Hello, world! It costs $5 [pause 1s] ok?")
	var words []string
	for _, tk := range toks {
		if tk.word != "" {
			words = append(words, tk.word)
		}
	}
	got := strings.Join(words, " ")
	if got != "HELLO WORLD IT COSTS DOLLARS FIVE OKAY" {
		t.Errorf("words = %q", got)
	}
	var pause1 bool
	for _, tk := range toks {
		if tk.word == "FIVE" && tk.pause == 1 {
			pause1 = true
		}
	}
	if !pause1 {
		t.Errorf("explicit pause not attached to the previous word: %+v", toks)
	}
	if toks[len(toks)-1].final != '?' {
		t.Errorf("question not detected")
	}
}

func TestNumberWords(t *testing.T) {
	tests := []struct{ in, want string }{
		{"0", "ZERO"},
		{"15", "FIFTEEN"},
		{"42", "FORTY TWO"},
		{"100", "ONE HUNDRED"},
		{"1,250", "ONE THOUSAND TWO HUNDRED FIFTY"},
		{"3.14", "THREE POINT ONE FOUR"},
		{"2000000", "TWO MILLION"},
	}
	for _, tc := range tests {
		if got := numberWords(tc.in); got != tc.want {
			t.Errorf("%s: got %q want %q", tc.in, got, tc.want)
		}
	}
}

func TestSpeakProducesAudio(t *testing.T) {
	for _, v := range Voices {
		out := Speak("Welcome to my channel.", Options{Voice: v, Rate: 1})
		secs := float64(len(out)) / SampleRate
		if secs < 0.6 || secs > 4 {
			t.Errorf("%s: %.2f s of audio", v.Name, secs)
		}
		var peak float64
		for _, s := range out {
			if math.IsNaN(float64(s)) {
				t.Fatalf("%s: NaN sample", v.Name)
			}
			peak = math.Max(peak, math.Abs(float64(s)))
		}
		if peak < 0.5 || peak > 1 {
			t.Errorf("%s: peak %.2f", v.Name, peak)
		}
	}
}

func TestRateAndPause(t *testing.T) {
	slow := Speak("one two three", Options{Rate: 0.5})
	fast := Speak("one two three", Options{Rate: 2})
	if len(slow) <= len(fast)*3 {
		t.Errorf("rate has no effect: slow %d fast %d", len(slow), len(fast))
	}
	plain := Speak("one two", Options{})
	paused := Speak("one [pause 2s] two", Options{})
	if d := float64(len(paused)-len(plain)) / SampleRate; d < 1.5 {
		t.Errorf("pause added %.2f s, want about 2", d)
	}
}

func TestVoiceByName(t *testing.T) {
	if VoiceByName("robot").Name != "Robot" {
		t.Error("case insensitive lookup failed")
	}
	if VoiceByName("nobody").Name != Voices[0].Name {
		t.Error("unknown voice should fall back to the first")
	}
}
