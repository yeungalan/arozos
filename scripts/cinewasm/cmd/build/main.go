//go:build !js && !wasip1

// Command build compiles the Cine Studio WebAssembly core on any OS that has
// a Go toolchain (Windows, macOS, Linux): it runs the tests, builds
// cmd/cinecore for GOOS=js GOARCH=wasm into "src/web/Cine Studio/wasm" and
// copies the wasm_exec.js of the same toolchain next to it.
//
//	cd scripts/cinewasm
//	go run ./cmd/build
//
// build.sh and build.bat in the module folder do the same from anywhere.
// It needs os/exec to start the go command, hence the build constraint.
package main

import (
	"bufio"
	"crypto/sha256"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const modulePath = "imuslab.com/arozos/cinewasm"

func main() {
	out := flag.String("out", "", "output folder (default: src/web/Cine Studio/wasm of this repository)")
	skipTests := flag.Bool("skip-tests", false, "build without running the tests first")
	flag.Parse()
	if err := run(*out, *skipTests); err != nil {
		fmt.Fprintln(os.Stderr, "build failed:", err)
		os.Exit(1)
	}
}

func run(out string, skipTests bool) error {
	cwd, err := os.Getwd()
	if err != nil {
		return err
	}
	modDir, err := findModuleDir(cwd)
	if err != nil {
		return err
	}
	if out == "" {
		out = defaultOutDir(modDir)
	}
	if err := os.MkdirAll(out, 0o755); err != nil {
		return err
	}
	goCmd, err := exec.LookPath("go")
	if err != nil {
		return errors.New("the go command was not found on PATH")
	}
	host := hostEnv(os.Environ())

	if !skipTests {
		fmt.Println("Running tests")
		if err := runGo(goCmd, modDir, host, "test", "./..."); err != nil {
			return err
		}
	}

	wasmFile := filepath.Join(out, "cinecore.wasm")
	fmt.Println("Building", wasmFile)
	wasmEnv := append(append([]string{}, host...), "GOOS=js", "GOARCH=wasm", "CGO_ENABLED=0")
	if err := runGo(goCmd, modDir, wasmEnv, "build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w", "-o", wasmFile, "./cmd/cinecore"); err != nil {
		return err
	}
	//go build marks its output executable; the web app serves it as a plain file
	if err := os.Chmod(wasmFile, 0o644); err != nil {
		return err
	}

	//The glue file must come from the toolchain that built the binary
	goroot, err := goEnv(goCmd, modDir, wasmEnv, "GOROOT")
	if err != nil {
		return err
	}
	glue, err := wasmExecPath(goroot)
	if err != nil {
		return err
	}
	if err := copyFile(glue, filepath.Join(out, "wasm_exec.js")); err != nil {
		return err
	}

	size, sum, err := fileDigest(wasmFile)
	if err != nil {
		return err
	}
	fmt.Printf("Built %s (%d bytes, sha256 %s)\n", wasmFile, size, sum[:16])
	return nil
}

// findModuleDir walks up from dir to the folder whose go.mod declares this
// module, so the tool works from any folder inside it.
func findModuleDir(dir string) (string, error) {
	dir = filepath.Clean(dir)
	for {
		if isCineModule(filepath.Join(dir, "go.mod")) {
			return dir, nil
		}
		//Also accept the repository root or scripts/ as the working folder
		sub := filepath.Join(dir, "scripts", "cinewasm")
		if isCineModule(filepath.Join(sub, "go.mod")) {
			return sub, nil
		}
		sub = filepath.Join(dir, "cinewasm")
		if isCineModule(filepath.Join(sub, "go.mod")) {
			return sub, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", fmt.Errorf("run this inside scripts/cinewasm: no go.mod for %s found", modulePath)
		}
		dir = parent
	}
}

func isCineModule(goMod string) bool {
	f, err := os.Open(goMod)
	if err != nil {
		return false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) == 2 && fields[0] == "module" {
			return strings.Trim(fields[1], `"`) == modulePath
		}
	}
	return false
}

// defaultOutDir is the web app's wasm folder: scripts/cinewasm/../../src/web/Cine Studio/wasm.
func defaultOutDir(modDir string) string {
	return filepath.Join(modDir, "..", "..", "src", "web", "Cine Studio", "wasm")
}

// hostEnv drops target settings a caller may have exported, so the tests run
// for the host and only the wasm build is cross-compiled.
func hostEnv(env []string) []string {
	out := make([]string, 0, len(env))
	for _, kv := range env {
		name := kv
		if i := strings.IndexByte(kv, '='); i >= 0 {
			name = kv[:i]
		}
		switch strings.ToUpper(name) {
		case "GOOS", "GOARCH", "GOWASM":
			continue
		}
		out = append(out, kv)
	}
	return out
}

// wasmExecPath finds wasm_exec.js in a Go installation: lib/wasm since Go
// 1.24, misc/wasm before.
func wasmExecPath(goroot string) (string, error) {
	for _, p := range []string{
		filepath.Join(goroot, "lib", "wasm", "wasm_exec.js"),
		filepath.Join(goroot, "misc", "wasm", "wasm_exec.js"),
	} {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p, nil
		}
	}
	return "", fmt.Errorf("wasm_exec.js not found in %s", goroot)
}

func runGo(goCmd, dir string, env []string, args ...string) error {
	cmd := exec.Command(goCmd, args...)
	cmd.Dir = dir
	cmd.Env = env
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("go %s: %w", args[0], err)
	}
	return nil
}

func goEnv(goCmd, dir string, env []string, name string) (string, error) {
	cmd := exec.Command(goCmd, "env", name)
	cmd.Dir = dir
	cmd.Env = env
	b, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("go env %s: %w", name, err)
	}
	return strings.TrimSpace(string(b)), nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".tmp"
	out, err := os.Create(tmp)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	//Windows refuses to rename over an existing file
	os.Remove(dst)
	return os.Rename(tmp, dst)
}

func fileDigest(path string) (int64, string, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return 0, "", err
	}
	return n, fmt.Sprintf("%x", h.Sum(nil)), nil
}
