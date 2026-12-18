//go:build windows

package fsutil

import (
	"errors"
	"syscall"
	"unsafe"
)

const (
	processQueryLimitedInformation = 0x1000
	stillActive                    = 259
)

var (
	kernel32DLL            = syscall.NewLazyDLL("kernel32.dll")
	procOpenProcess        = kernel32DLL.NewProc("OpenProcess")
	procGetExitCodeProcess = kernel32DLL.NewProc("GetExitCodeProcess")
	procCloseHandle        = kernel32DLL.NewProc("CloseHandle")
)

// PIDAlive reports whether pid currently corresponds to a live OS process.
func PIDAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	handle, _, err := procOpenProcess.Call(
		uintptr(processQueryLimitedInformation),
		0,
		uintptr(uint32(pid)),
	)
	if handle == 0 {
		return errors.Is(err, syscall.ERROR_ACCESS_DENIED)
	}
	defer func() {
		_, _, _ = procCloseHandle.Call(handle)
	}()

	var exitCode uint32
	r1, _, _ := procGetExitCodeProcess.Call(handle, uintptr(unsafe.Pointer(&exitCode)))
	if r1 == 0 {
		return false
	}
	return exitCode == stillActive
}
