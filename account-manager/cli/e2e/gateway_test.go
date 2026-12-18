package e2e

import (
	"net"
	"path/filepath"
)

// StartGateway opens a loopback listener standing in for Magpie's running
// gateway and writes Magpie's Claude launch settings naming its address
// (GatewayURL). The listener accepts and closes connections; it is closed by
// StopGateway or at the end of the test.
func (e *Env) StartGateway() {
	e.t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		e.t.Fatalf("listen: %v", err)
	}
	e.gateway = ln
	e.GatewayURL = "http://" + ln.Addr().String()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	e.t.Cleanup(func() { _ = ln.Close() })
	e.WriteFile(filepath.Join(e.MagpieDir(), "claude-launch", "settings.json"), magpieLaunchSettingsFor(e.GatewayURL))
}

// StopGateway closes the stand-in gateway, so its address refuses
// connections the way a stopped Magpie gateway does. Magpie's launch settings
// keep naming the address.
func (e *Env) StopGateway() {
	e.t.Helper()
	if e.gateway != nil {
		_ = e.gateway.Close()
		e.gateway = nil
	}
}
