// Command herdr-agy-resume runs the Agy Auto Resume Host Daemon, Stop Hook
// receiver, and JSON control CLI.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/cli"
)

// version is set at release time via -ldflags "-X main.version=<version>".
var version = "dev"

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	app := cli.NewApp(version, os.Stdin, os.Stdout, os.Stderr)
	os.Exit(app.Run(ctx, os.Args[1:]))
}
