package magpie

import (
	"errors"
	"net"
	"net/url"
	"time"
)

// GatewayProbeTimeout bounds one gateway reachability probe. Magpie's gateway
// listens on loopback, where a running gateway answers in well under a
// millisecond and a stopped one refuses at once; the timeout only matters for
// an address that silently drops packets.
const GatewayProbeTimeout = 300 * time.Millisecond

// ErrGatewayUnreachable reports that nothing accepts connections at the
// gateway address. Account Manager never starts the gateway itself.
var ErrGatewayUnreachable = errors.New("magpie gateway unreachable")

// ProbeGateway checks that the gateway at baseURL accepts a TCP connection
// within timeout. It sends nothing (no token, no request) and closes the
// connection at once.
func ProbeGateway(baseURL string, timeout time.Duration) error {
	u, err := url.Parse(baseURL)
	if err != nil || u.Hostname() == "" {
		return ErrGatewayUnreachable
	}
	port := u.Port()
	if port == "" {
		port = "80"
		if u.Scheme == "https" {
			port = "443"
		}
	}
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(u.Hostname(), port), timeout)
	if err != nil {
		return ErrGatewayUnreachable
	}
	_ = conn.Close()
	return nil
}
