//go:build !js && !wasip1

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

// fakeRepo lays out repo/scripts/cinewasm/go.mod and returns the repo root.
func fakeRepo(t *testing.T) string {
	t.Helper()
	root := filepath.Join(t.TempDir(), "repo with space")
	writeFile(t, filepath.Join(root, "scripts", "cinewasm", "go.mod"), "module "+modulePath+"\n\ngo 1.22\n")
	writeFile(t, filepath.Join(root, "scripts", "cinewasm", "dsp", "x.go"), "package dsp\n")
	writeFile(t, filepath.Join(root, "src", "go.mod"), "module imuslab.com/arozos\n")
	return root
}

func TestFindModuleDir(t *testing.T) {
	root := fakeRepo(t)
	mod := filepath.Join(root, "scripts", "cinewasm")
	cases := []struct {
		name string
		from string
	}{
		{"module folder", mod},
		{"package inside", filepath.Join(mod, "dsp")},
		{"repository root", root},
		{"scripts folder", filepath.Join(root, "scripts")},
	}
	for _, c := range cases {
		got, err := findModuleDir(c.from)
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if got != mod {
			t.Errorf("%s: got %s, want %s", c.name, got, mod)
		}
	}
}

func TestFindModuleDirRejectsOtherModules(t *testing.T) {
	root := fakeRepo(t)
	if got, err := findModuleDir(filepath.Join(root, "src")); err == nil && got != filepath.Join(root, "scripts", "cinewasm") {
		t.Fatalf("src/ resolved to %s", got)
	}
	other := t.TempDir()
	writeFile(t, filepath.Join(other, "go.mod"), "module example.com/other\n")
	if got, err := findModuleDir(other); err == nil {
		t.Fatalf("an unrelated module resolved to %s", got)
	}
}

func TestIsCineModule(t *testing.T) {
	dir := t.TempDir()
	cases := []struct {
		name, content string
		want          bool
	}{
		{"plain", "module " + modulePath + "\n", true},
		{"quoted", "// comment\nmodule \"" + modulePath + "\"\n", true},
		{"other", "module example.com/x\n", false},
		{"prefix only", "module " + modulePath + "/sub\n", false},
	}
	for i, c := range cases {
		p := filepath.Join(dir, c.name, "go.mod")
		writeFile(t, p, c.content)
		if got := isCineModule(p); got != c.want {
			t.Errorf("case %d %s: got %v, want %v", i, c.name, got, c.want)
		}
	}
	if isCineModule(filepath.Join(dir, "missing", "go.mod")) {
		t.Errorf("a missing go.mod matched")
	}
}

func TestDefaultOutDir(t *testing.T) {
	root := fakeRepo(t)
	got := defaultOutDir(filepath.Join(root, "scripts", "cinewasm"))
	want := filepath.Join(root, "src", "web", "Cine Studio", "wasm")
	if got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

func TestHostEnv(t *testing.T) {
	in := []string{"PATH=/bin", "GOOS=js", "goarch=wasm", "GOWASM=satconv", "GOFLAGS=-mod=mod", "HOME=/h", "GOPATH=/g"}
	got := strings.Join(hostEnv(in), " ")
	want := "PATH=/bin GOFLAGS=-mod=mod HOME=/h GOPATH=/g"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestWasmExecPath(t *testing.T) {
	cases := []struct {
		name  string
		files []string
		want  string
	}{
		{"go 1.24 layout", []string{"lib/wasm/wasm_exec.js"}, "lib/wasm/wasm_exec.js"},
		{"older layout", []string{"misc/wasm/wasm_exec.js"}, "misc/wasm/wasm_exec.js"},
		{"both prefer lib", []string{"misc/wasm/wasm_exec.js", "lib/wasm/wasm_exec.js"}, "lib/wasm/wasm_exec.js"},
		{"missing", nil, ""},
	}
	for _, c := range cases {
		goroot := t.TempDir()
		for _, f := range c.files {
			writeFile(t, filepath.Join(goroot, filepath.FromSlash(f)), "//glue")
		}
		got, err := wasmExecPath(goroot)
		if c.want == "" {
			if err == nil {
				t.Errorf("%s: expected an error, got %s", c.name, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if want := filepath.Join(goroot, filepath.FromSlash(c.want)); got != want {
			t.Errorf("%s: got %s, want %s", c.name, got, want)
		}
	}
}

func TestCopyFileReplaces(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src.js")
	dst := filepath.Join(dir, "out", "dst.js")
	writeFile(t, src, "new")
	writeFile(t, dst, "old content that is longer")
	if err := copyFile(src, dst); err != nil {
		t.Fatalf("copy: %v", err)
	}
	b, err := os.ReadFile(dst)
	if err != nil || string(b) != "new" {
		t.Fatalf("dst = %q, %v", b, err)
	}
	if _, err := os.Stat(dst + ".tmp"); !os.IsNotExist(err) {
		t.Fatalf("temporary file left behind")
	}
}

func TestFileDigest(t *testing.T) {
	p := filepath.Join(t.TempDir(), "f")
	writeFile(t, p, "abc")
	n, sum, err := fileDigest(p)
	if err != nil {
		t.Fatalf("digest: %v", err)
	}
	if n != 3 || sum != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" {
		t.Fatalf("got %d %s", n, sum)
	}
}
