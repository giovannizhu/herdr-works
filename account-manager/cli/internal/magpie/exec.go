package magpie

import (
	"bytes"
	"context"
	"io"
	"os/exec"
	"time"
)

// maxCommandOutputBytes bounds what is read from any Magpie command.
const maxCommandOutputBytes = 1 << 20

// commandWaitDelay bounds how long a finished command may keep its output
// pipe open (a child it left behind) before the read gives up.
const commandWaitDelay = 500 * time.Millisecond

// runBounded runs a Magpie read command with a timeout, an output cap, and a
// bounded wait for pipes left open, discarding stderr. timedOut reports that
// the timeout (not the command) ended it. Errors never carry Magpie's output.
func runBounded(ctx context.Context, timeout time.Duration, path string, args ...string) (out []byte, timedOut bool, err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, path, args...)
	stdout := limitedBuffer{max: maxCommandOutputBytes}
	cmd.Stdout = &stdout
	cmd.Stderr = io.Discard
	cmd.WaitDelay = commandWaitDelay
	err = cmd.Run()
	if runCtx.Err() != nil {
		return nil, true, runCtx.Err()
	}
	if err != nil {
		return nil, false, err
	}
	return stdout.buf.Bytes(), false, nil
}

// limitedBuffer keeps the first max bytes written and drops the rest, so a
// runaway command cannot grow memory without bound.
type limitedBuffer struct {
	buf bytes.Buffer
	max int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if room := b.max - b.buf.Len(); room > 0 {
		if len(p) > room {
			b.buf.Write(p[:room])
		} else {
			b.buf.Write(p)
		}
	}
	return len(p), nil
}
