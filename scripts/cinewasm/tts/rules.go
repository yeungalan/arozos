package tts

import "strings"

// Letter to sound rules. Each rule is "left|match|right|phonemes"; the rules
// of a letter are tried in order and the first whose context matches wins.
// Context symbols:
//
//	' '  a word boundary        '#'  one or more vowels
//	':'  zero or more consonants '^'  one consonant
//	'.'  one voiced consonant    '+'  a front vowel (E I Y)
//	'%'  a suffix (ER E ES ED ING ELY) at the end of the word
//	'&'  a sibilant (S C G Z X J CH SH)
//	'@'  T S R D L Z N J TH CH SH (consonants that change a following U)
var letterRules = map[byte][]string{
	'A': {
		" |A| |AX", "|ARE| |AA R", " |AR|O|AX R", "|AR|#|EH R", " ^|AS|#|EY S", "|A|WA|AX",
		"|AW||AO", " :|ANY||EH N IY", "|A|^+#|EY", "#:|ALLY||AX L IY", " |AL|#|AX L",
		"|AGAIN||AX G EH N", "#:|AG|E|IH JH", "|A|^+:#|AE", " :|A|^+ |EY", "|A|^%|EY",
		" |ARR||AX R", "|ARR||AE R", " :|AR| |AA R", "|AR| |ER", "|AR||AA R", "|AIR||EH R",
		"|AI||EY", "|AY||EY", "|AU||AO", "#:|AL| |AX L", "#:|ALS| |AX L Z", "|ALK||AO K",
		"|AL|^|AO L", " :|ABLE||EY B AX L", "|ABLE||AX B AX L", "|ANG|+|EY N JH", "|A||AE",
	},
	'B': {
		" |BE|^#|B IH", "|BEING||B IY IH NG", " |BOTH| |B OW TH", " |BUS|#|B IH Z",
		"|BUIL||B IH L", "|B||B",
	},
	'C': {
		" |CH|^|K", "^E|CH||K", "|CH||CH", " S|CI|#|S AY", "|CI|A|SH", "|CI|O|SH",
		"|CI|EN|SH", "|C|+|S", "|CK||K", "|COM|%|K AH M", "|C||K",
	},
	'D': {
		"#:|DED| |D IH D", ".E|D| |D", "#:^E|D| |T", " |DE|^#|D IH", " |DO| |D UW",
		" |DOES||D AH Z", " |DOING||D UW IH NG", " |DOW||D AW", "|DU|A|JH UW", "|D||D",
	},
	'E': {
		"#:|E| |", "'^:|E| |", " :|E| |IY", "#|ED| |D", "#:|E|D |", "|EV|ER|EH V",
		"|E|^%|IY", "|ERI|#|IY R IY", "|ERI||EH R IH", "#:|ER|#|ER", "|ER|#|EH R", "|ER||ER",
		" |EVEN||IY V EH N", "#:|E|W|", "@|EW||UW", "|EW||Y UW", "|E|O|IY", "#:&|ES| |IH Z",
		"#:|E|S |", "#:|ELY| |L IY", "#:|EMENT||M EH N T", "|EFUL||F UH L", "|EE||IY",
		"|EARN||ER N", " |EAR|^|ER", "|EAD||EH D", "#:|EA| |IY AX", "|EA|SU|EH", "|EA||IY",
		"|EIGH||EY", "|EI||IY", " |EYE||AY", "|EY||IY", "|EU||Y UW", "|E||EH",
	},
	'F': {"|FUL||F UH L", "|F||F"},
	'G': {
		"|GIV||G IH V", " |G|I^|G", "|GE|T|G EH", "SU|GGES||G JH EH S", "|GG||G",
		" B#|G||G", "|G|+|JH", "|GREAT||G R EY T", "#|GH||", "|G||G",
	},
	'H': {
		" |HAV||HH AE V", " |HERE||HH IY R", " |HOUR||AW ER", "|HOW||HH AW", "|H|#|HH", "|H||",
	},
	'I': {
		" |IN||IH N", " |I| |AY", "|IN|D|AY N", "|IER||IY ER", "#:R|IED| |IY D", "|IED| |AY D",
		"|IEN||IY EH N", "|IE|T|AY EH", " :|I|%|AY", "|I|%|IY", "|IE||IY", "|I|^+:#|IH",
		"|IR|#|AY R", "|IZ|%|AY Z", "|IS|%|AY Z", "|I|D%|AY", "+^|I|^+|IH", "|I|T%|AY",
		"#:^|I|^+|IH", "|I|^+|AY", "|IR||ER", "|IGH||AY", "|ILD||AY L D", "|IGN| |AY N",
		"|IGN|^|AY N", "|IGN|%|AY N", "|IQUE||IY K", "|I||IH",
	},
	'J': {"|J||JH"},
	'K': {" |K|N|", "|K||K"},
	'L': {"|LO|C#|L OW", "L|L||", "#:^|L|%|AX L", "|LEAD||L IY D", "|L||L"},
	'M': {"|MOV||M UW V", "|M||M"},
	'N': {
		"E|NG|+|N JH", "|NG|R|NG G", "|NG|#|NG G", "|NGL|%|NG G AX L", "|NG||NG", "|NK||NG K",
		" |NOW| |N AW", "|N||N",
	},
	'O': {
		"|OF| |AX V", "|OROUGH||ER OW", "#:|OR| |ER", "#:|ORS| |ER Z", "|OR||AO R",
		" |ONE||W AH N", "|OW||OW", " |OVER||OW V ER", "|OV||AH V", "|O|^%|OW", "|O|^EN|OW",
		"|O|^I#|OW", "|OL|D|OW L", "|OUGHT||AO T", "|OUGH||AH F", " |OU||AW", "H|OU|S#|AW",
		"|OUS||AX S", "|OUR||AO R", "|OULD||UH D", "^|OU|^L|AH", "|OUP||UW P", "|OU||AW",
		"|OY||OY", "|OING||OW IH NG", "|OI||OY", "|OOR||AO R", "|OOK||UH K", "|OOD||UH D",
		"|OO||UW", "|O|E|OW", "|O| |OW", "|OA||OW", " |ONLY||OW N L IY", " |ONCE||W AH N S",
		"|ON'T||OW N T", "C|O|N|AA", "|O|NG|AO", " :^|O|N|AH", "I|ON||AX N", "#:|ON| |AX N",
		"#^|ON||AX N", "|O|ST |OW", "|OF|^|AO F", "|OTHER||AH DH ER", "|OSS| |AO S",
		"#:^|OM||AH M", "|O||AA",
	},
	'P': {"|PH||F", "|PEOP||P IY P", "|POW||P AW", "|PUT| |P UH T", "|P||P"},
	'Q': {"|QUAR||K W AO R", "|QU||K W", "|Q||K"},
	'R': {" |RE|^#|R IY", "|R||R"},
	'S': {
		"|SH||SH", "#|SION||ZH AX N", "|SOME||S AH M", "#|SUR|#|ZH ER", "|SUR|#|SH ER",
		"#|SU|#|ZH UW", "#|SSU|#|SH UW", "#|SED| |Z D", "#|S|#|Z", "|SAID||S EH D",
		"^|SION||SH AX N", "|S|S|", ".|S| |Z", "#:.E|S| |Z", "#:^##|S| |Z", "#:^#|S| |S",
		"U|S| |S", " :#|S| |Z", " |SCH||S K", "|S|C+|", "#|SM||Z M", "#|SN|'|Z AX N", "|S||S",
	},
	'T': {
		" |THE| |DH AX", "|TO| |T UW", "|THAT| |DH AE T", " |THIS| |DH IH S", " |THEY||DH EY",
		" |THERE||DH EH R", "|THER||DH ER", "|THEIR||DH EH R", " |THAN| |DH AE N",
		" |THEM| |DH EH M", "|THESE| |DH IY Z", " |THEN||DH EH N", "|THROUGH||TH R UW",
		"|THOSE||DH OW Z", "|THOUGH| |DH OW", " |THUS||DH AH S", "|TH||TH", "#:|TED| |T IH D",
		"S|TI|#N|CH", "|TI|O|SH", "|TI|A|SH", "|TIEN||SH AX N", "|TUR|#|CH ER", "|TU|A|CH UW",
		" |TWO||T UW", "|T||T",
	},
	'U': {
		" |UN|I|Y UW N", " |UN||AH N", " |UPON||AX P AO N", "@|UR|#|UH R", "|UR|#|Y UH R",
		"|UR|^|ER", "|U|^ |AH", "|U|^^|AH", "|UY||AY", " G|U|#|", "G|U|%|", "G|U|#|W",
		"#N|U||Y UW", "@|U||UW", "|U||Y UW",
	},
	'V': {"|VIEW||V Y UW", "|V||V"},
	'W': {
		" |WERE||W ER", "|WA|S|W AA", "|WA|T|W AA", "|WHERE||W EH R", "|WHAT||W AA T",
		"|WHOL||HH OW L", "|WHO||HH UW", "|WH||W", "|WAR||W AO R", "|WOR|^|W ER", "|WR||R",
		"|W||W",
	},
	'X': {"|X||K S"},
	'Y': {
		"|YOUNG||Y AH NG", " |YOU||Y UW", " |YES||Y EH S", " |Y||Y", "#:^|Y| |IY",
		"#:^|Y|I|IY", " :|Y| |AY", " :|Y|#|AY", " :|Y|^+:#|IH", " :|Y|^#|AY", "|Y||IH",
	},
	'Z': {"|Z||Z"},
}

// dictionary holds frequent words the rules get wrong.
var dictionary = map[string]string{
	"A": "AX", "THE": "DH AX", "OF": "AH V", "TO": "T UW", "AND": "AE N D", "IS": "IH Z",
	"ARE": "AA R", "WAS": "W AA Z", "WERE": "W ER", "YOU": "Y UW", "YOUR": "Y AO R",
	"I": "AY", "MY": "M AY", "WE": "W IY", "OUR": "AW ER", "HE": "HH IY", "SHE": "SH IY",
	"IT": "IH T", "BE": "B IY", "HAVE": "HH AE V", "HAS": "HH AE Z", "DO": "D UW",
	"DOES": "D AH Z", "SAID": "S EH D", "SAYS": "S EH Z", "ONE": "W AH N", "TWO": "T UW",
	"FOUR": "F AO R", "EIGHT": "EY T", "TWELVE": "T W EH L V", "WELCOME": "W EH L K AH M",
	"CHANNEL": "CH AE N AX L", "VIDEO": "V IH D IY OW", "VIDEOS": "V IH D IY OW Z",
	"HELLO": "HH EH L OW", "HI": "HH AY", "SUBSCRIBE": "S AX B S K R AY B",
	"LIKE": "L AY K", "PLEASE": "P L IY Z", "THANK": "TH AE NG K", "THANKS": "TH AE NG K S",
	"WATCHING": "W AA CH IH NG", "TODAY": "T AX D EY", "MUSIC": "M Y UW Z IH K",
	"YOUTUBE": "Y UW T UW B", "OKAY": "OW K EY", "WHAT": "W AH T", "WHO": "HH UW",
	"WHERE": "W EH R", "WHY": "W AY", "HOW": "HH AW", "THERE": "DH EH R",
	"THEIR": "DH EH R", "AGAIN": "AX G EH N", "ANY": "EH N IY", "MANY": "M EH N IY",
	"PEOPLE": "P IY P AX L", "COME": "K AH M", "SOME": "S AH M", "DONE": "D AH N",
	"GONE": "G AO N", "LOVE": "L AH V", "MOVE": "M UW V", "GIVE": "G IH V", "LIVE": "L IH V",
	"FROM": "F R AH M", "WANT": "W AA N T", "WATER": "W AO T ER", "EASY": "IY Z IY",
	"WORLD": "W ER L D", "WORK": "W ER K", "WORD": "W ER D", "BEEN": "B IH N",
	"BOTH": "B OW TH", "BUILD": "B IH L D", "BUSY": "B IH Z IY", "WOMAN": "W UH M AX N",
	"WOMEN": "W IH M AX N", "COULD": "K UH D", "SHOULD": "SH UH D", "WOULD": "W UH D",
	"EYE": "AY", "EYES": "AY Z", "ONCE": "W AH N S", "ONLY": "OW N L IY", "OVER": "OW V ER",
	"STUDIO": "S T UW D IY OW", "REEL": "R IY L", "CINE": "S IH N IY", "AROZ": "AA R AA Z", "OS": "OW EH S",
	"EDIT": "EH D IH T", "EDITOR": "EH D IH T ER", "CLIP": "K L IH P", "PHOTO": "F OW T OW",
	"CAMERA": "K AE M ER AX", "SCREEN": "S K R IY N", "NEW": "N UW", "NEWS": "N UW Z",
	"ENGLISH": "IH NG G L IH SH", "COMPUTER": "K AX M P Y UW T ER",
	"TEXT": "T EH K S T", "SPEECH": "S P IY CH", "HAPPY": "HH AE P IY",
	"BIRTHDAY": "B ER TH D EY", "BEAUTIFUL": "B Y UW T IH F AX L", "DAY": "D EY",
	"FRIEND": "F R EH N D", "FRIENDS": "F R EH N D Z", "MINUTE": "M IH N IH T",
	"MINUTES": "M IH N IH T S", "HOUR": "AW ER", "HOURS": "AW ER Z", "LISTEN": "L IH S AX N",
	"OFTEN": "AO F AX N", "SEE": "S IY", "ALSO": "AO L S OW", "ALWAYS": "AO L W EY Z",
}

// functionWords are left unstressed.
var functionWords = map[string]bool{
	"A": true, "AN": true, "THE": true, "OF": true, "TO": true, "AND": true, "OR": true,
	"IN": true, "ON": true, "AT": true, "BY": true, "FOR": true, "WITH": true, "FROM": true,
	"IS": true, "ARE": true, "WAS": true, "WERE": true, "BE": true, "AS": true, "IT": true,
	"HIS": true, "HER": true, "MY": true, "YOUR": true, "OUR": true, "THEIR": true,
	"I": true, "YOU": true, "HE": true, "SHE": true, "WE": true, "THEY": true, "BUT": true,
	"SO": true, "IF": true, "THAN": true, "THAT": true, "CAN": true, "WILL": true,
}

func isVowelLetter(c byte) bool { return strings.IndexByte("AEIOUY", c) >= 0 }
func isLetter(c byte) bool      { return c >= 'A' && c <= 'Z' }
func isConsonant(c byte) bool   { return isLetter(c) && !isVowelLetter(c) }

// wordPhonemes converts one upper case word to phonemes.
func wordPhonemes(w string) []string {
	if p, ok := dictionary[w]; ok {
		return strings.Fields(p)
	}
	// Plural or possessive of a dictionary word
	if strings.HasSuffix(w, "'S") {
		if p, ok := dictionary[strings.TrimSuffix(w, "'S")]; ok {
			return append(strings.Fields(p), "Z")
		}
	}
	text := " " + w + " "
	var out []string
	for pos := 1; pos < len(text)-1; {
		c := text[pos]
		rules, ok := letterRules[c]
		if !ok {
			pos++ // apostrophes and other characters are silent
			continue
		}
		applied := false
		for _, r := range rules {
			parts := strings.SplitN(r, "|", 4)
			left, match, right, ph := parts[0], parts[1], parts[2], parts[3]
			if !strings.HasPrefix(text[pos:], match) {
				continue
			}
			if !matchLeft(left, text, pos-1) || !matchRight(right, text, pos+len(match)) {
				continue
			}
			out = append(out, strings.Fields(ph)...)
			pos += len(match)
			applied = true
			break
		}
		if !applied {
			pos++
		}
	}
	return out
}

func matchLeft(pat, text string, i int) bool {
	for p := len(pat) - 1; p >= 0; p-- {
		switch ch := pat[p]; ch {
		case ' ':
			if i >= 0 && isLetter(text[i]) {
				return false
			}
			i--
		case '#':
			if i < 0 || !isVowelLetter(text[i]) {
				return false
			}
			for i >= 0 && isVowelLetter(text[i]) {
				i--
			}
		case ':':
			for i >= 0 && isConsonant(text[i]) {
				i--
			}
		case '^':
			if i < 0 || !isConsonant(text[i]) {
				return false
			}
			i--
		case '.':
			if i < 0 || strings.IndexByte("BDVGJLMNRWZ", text[i]) < 0 {
				return false
			}
			i--
		case '+':
			if i < 0 || strings.IndexByte("EIY", text[i]) < 0 {
				return false
			}
			i--
		case '&':
			if i >= 1 && (text[i-1:i+1] == "CH" || text[i-1:i+1] == "SH") {
				i -= 2
			} else if i >= 0 && strings.IndexByte("SCGZXJ", text[i]) >= 0 {
				i--
			} else {
				return false
			}
		case '@':
			if i >= 1 && (text[i-1:i+1] == "TH" || text[i-1:i+1] == "CH" || text[i-1:i+1] == "SH") {
				i -= 2
			} else if i >= 0 && strings.IndexByte("TSRDLZNJ", text[i]) >= 0 {
				i--
			} else {
				return false
			}
		default:
			if i < 0 || text[i] != ch {
				return false
			}
			i--
		}
	}
	return true
}

func matchRight(pat, text string, i int) bool {
	for p := 0; p < len(pat); p++ {
		switch ch := pat[p]; ch {
		case ' ':
			if i < len(text) && isLetter(text[i]) {
				return false
			}
			i++
		case '#':
			if i >= len(text) || !isVowelLetter(text[i]) {
				return false
			}
			for i < len(text) && isVowelLetter(text[i]) {
				i++
			}
		case ':':
			for i < len(text) && isConsonant(text[i]) {
				i++
			}
		case '^':
			if i >= len(text) || !isConsonant(text[i]) {
				return false
			}
			i++
		case '.':
			if i >= len(text) || strings.IndexByte("BDVGJLMNRWZ", text[i]) < 0 {
				return false
			}
			i++
		case '+':
			if i >= len(text) || strings.IndexByte("EIY", text[i]) < 0 {
				return false
			}
			i++
		case '%':
			ok := false
			for _, suf := range []string{"ING", "ELY", "ER", "ES", "ED", "E"} {
				if strings.HasPrefix(text[i:], suf) && (i+len(suf) >= len(text) || !isLetter(text[i+len(suf)])) {
					i += len(suf)
					ok = true
					break
				}
			}
			if !ok {
				return false
			}
		default:
			if i >= len(text) || text[i] != ch {
				return false
			}
			i++
		}
	}
	return true
}
