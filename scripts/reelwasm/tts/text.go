// Package tts is a small offline English text to speech engine: text
// normalisation, letter to sound rules (after the public domain NRL rule set
// by Elovitz, Johnson, McHugh and Shore, 1976), simple prosody and a Klatt
// style formant synthesiser. It sounds synthetic, but it needs no network,
// no voice data files and its output can be mixed into exported videos.
package tts

import (
	"strconv"
	"strings"
	"unicode"
)

// token is a unit of the normalised text: a word, a pause or a phrase end.
type token struct {
	word  string  // upper case letters and apostrophes; empty for breaks
	pause float64 // seconds of silence after this token
	final byte    // '.', '?' or '!' on the last word of a sentence, ',' on a phrase end
}

var abbreviations = map[string]string{
	"MR": "MISTER", "MRS": "MISSUS", "MS": "MIZ", "DR": "DOCTOR", "ST": "STREET",
	"VS": "VERSUS", "ETC": "ET CETERA", "E.G": "FOR EXAMPLE", "I.E": "THAT IS",
	"OK": "OKAY", "TV": "T V", "AI": "A I", "PC": "P C", "USA": "U S A", "UK": "U K",
	"ID": "I D", "FAQ": "F A Q", "URL": "U R L", "APP": "APP", "MIN": "MINUTES",
	"SEC": "SECONDS", "KM": "KILOMETERS", "KG": "KILOGRAMS", "CM": "CENTIMETERS",
}

var symbols = map[rune]string{
	'&': "AND", '%': "PERCENT", '+': "PLUS", '=': "EQUALS", '@': "AT", '$': "DOLLARS",
	'#': "NUMBER", '*': "STAR", '/': "SLASH", '<': "LESS THAN", '>': "GREATER THAN",
}

// tokenize turns free text into words and breaks. "[pause]" and
// "[pause 1.5s]" insert explicit silences.
func tokenize(text string) []token {
	var out []token
	addBreak := func(p float64, final byte) {
		if len(out) == 0 {
			out = append(out, token{pause: p, final: final})
			return
		}
		last := &out[len(out)-1]
		if p > last.pause {
			last.pause = p
		}
		if final != 0 && (last.final == 0 || last.final == ',') {
			last.final = final
		}
	}
	rs := []rune(text)
	for i := 0; i < len(rs); {
		r := rs[i]
		switch {
		case r == '[':
			end := i + 1
			for end < len(rs) && rs[end] != ']' {
				end++
			}
			tag := strings.ToLower(strings.TrimSpace(string(rs[i+1 : min(end, len(rs))])))
			if strings.HasPrefix(tag, "pause") {
				d := 0.5
				arg := strings.TrimSpace(strings.TrimPrefix(tag, "pause"))
				arg = strings.TrimSuffix(strings.TrimSuffix(arg, "s"), "ec")
				if v, err := strconv.ParseFloat(strings.TrimSpace(arg), 64); err == nil && v >= 0 {
					d = v
				}
				if d > 10 {
					d = 10
				}
				addBreak(d, ',')
			}
			i = end + 1
		case unicode.IsLetter(r) || r == '\'':
			j := i
			for j < len(rs) && (unicode.IsLetter(rs[j]) || rs[j] == '\'' || (rs[j] == '.' && j+1 < len(rs) && unicode.IsLetter(rs[j+1]) && j > i && j-i < 3)) {
				j++
			}
			w := strings.ToUpper(string(rs[i:j]))
			w = strings.Trim(w, "'")
			if exp, ok := abbreviations[w]; ok {
				w = exp
			} else if isAcronym(string(rs[i:j])) {
				w = strings.Join(strings.Split(w, ""), " ")
			}
			for _, part := range strings.Fields(strings.ReplaceAll(w, ".", " ")) {
				if part = keepLetters(part); part != "" {
					out = append(out, token{word: part})
				}
			}
			i = j
		case unicode.IsDigit(r):
			j := i
			for j < len(rs) && (unicode.IsDigit(rs[j]) || ((rs[j] == '.' || rs[j] == ',') && j+1 < len(rs) && unicode.IsDigit(rs[j+1]))) {
				j++
			}
			for _, w := range strings.Fields(numberWords(string(rs[i:j]))) {
				out = append(out, token{word: w})
			}
			i = j
		default:
			switch r {
			case '.', '!', '?', ';', ':':
				fin := byte('.')
				if r == '?' || r == '!' {
					fin = byte(r)
				}
				p := 0.45
				if r == ';' || r == ':' {
					p, fin = 0.3, ','
				}
				addBreak(p, fin)
			case ',', '(', ')', '"', '-':
				addBreak(0.22, ',')
			case '\n':
				addBreak(0.35, '.')
			default:
				if s, ok := symbols[r]; ok {
					for _, w := range strings.Fields(s) {
						out = append(out, token{word: w})
					}
				}
			}
			i++
		}
	}
	return out
}

func keepLetters(s string) string {
	var b strings.Builder
	for _, r := range s {
		if (r >= 'A' && r <= 'Z') || r == '\'' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// isAcronym reports whether a word is written in capitals and has no vowel
// pattern that reads as a word, such as "HTML" or "NASA" (the latter is read
// as a word because it has vowels).
func isAcronym(w string) bool {
	if len([]rune(w)) < 2 || len([]rune(w)) > 5 {
		return false
	}
	vowels := 0
	for _, r := range w {
		if !unicode.IsUpper(r) {
			return false
		}
		if strings.ContainsRune("AEIOUY", r) {
			vowels++
		}
	}
	return vowels == 0
}

var ones = []string{"ZERO", "ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "NINE",
	"TEN", "ELEVEN", "TWELVE", "THIRTEEN", "FOURTEEN", "FIFTEEN", "SIXTEEN", "SEVENTEEN", "EIGHTEEN", "NINETEEN"}
var tens = []string{"", "", "TWENTY", "THIRTY", "FORTY", "FIFTY", "SIXTY", "SEVENTY", "EIGHTY", "NINETY"}

// numberWords spells a number such as "1,250" or "3.14".
func numberWords(s string) string {
	s = strings.ReplaceAll(s, ",", "")
	intPart, frac, hasFrac := strings.Cut(s, ".")
	n, err := strconv.ParseInt(intPart, 10, 64)
	var out string
	if err != nil || len(intPart) > 15 {
		digits := make([]string, 0, len(intPart))
		for _, d := range intPart {
			digits = append(digits, ones[d-'0'])
		}
		out = strings.Join(digits, " ")
	} else {
		out = spellInt(n)
	}
	if hasFrac && frac != "" {
		out += " POINT"
		for _, d := range frac {
			out += " " + ones[d-'0']
		}
	}
	return out
}

func spellInt(n int64) string {
	if n < 20 {
		return ones[n]
	}
	if n < 100 {
		if n%10 == 0 {
			return tens[n/10]
		}
		return tens[n/10] + " " + ones[n%10]
	}
	if n < 1000 {
		s := ones[n/100] + " HUNDRED"
		if n%100 != 0 {
			s += " " + spellInt(n%100)
		}
		return s
	}
	scales := []struct {
		v    int64
		name string
	}{{1e12, "TRILLION"}, {1e9, "BILLION"}, {1e6, "MILLION"}, {1e3, "THOUSAND"}}
	for _, sc := range scales {
		if n >= sc.v {
			s := spellInt(n/sc.v) + " " + sc.name
			if n%sc.v != 0 {
				s += " " + spellInt(n%sc.v)
			}
			return s
		}
	}
	return ""
}
