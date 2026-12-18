// Command herdr-accounts manages isolated coding-agent Accounts, safe Tiered
// Sharing sync, Active Pointers, Live Session attribution, and deterministic
// launches on macOS and Linux Machines.
package main

import (
	"context"
	"os"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/cli"
)

// version is set at release time with -ldflags "-X main.version=<version>".
var version = "dev"

func main() {
	cli.Version = version
	os.Exit(cli.Main(context.Background(), os.Args[1:], os.Stdout, os.Stderr))
}
