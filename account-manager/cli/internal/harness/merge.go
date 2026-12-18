package harness

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
)

// MaxConcurrentWriteRetries is the number of retries after an initial attempt
// when the target file changes before rename (ADR 0002).
const MaxConcurrentWriteRetries = 3

// CanonicalDigest returns a deterministic SHA-256 hex digest of any JSON-serializable value.
// Go's encoding/json sorts map keys lexicographically.
func CanonicalDigest(v any) (string, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return fsutil.SHA256Hex(b), nil
}

// WriteWithDigestRecheck reads targetPath, runs mergeFn to compute new bytes,
// writes to a sibling temp file, re-checks targetPath's digest immediately before
// rename, and retries up to MaxConcurrentWriteRetries times on concurrent change.
// If retries are exhausted, returns ExitError/"concurrent_write" without touching targetPath.
func WriteWithDigestRecheck(
	targetPath string,
	perm os.FileMode,
	mergeFn func(orig []byte) (next []byte, write bool, err error),
	beforeRecheck func(),
) error {
	for attempt := 0; attempt <= MaxConcurrentWriteRetries; attempt++ {
		origBytes, origDigest, exists, err := fsutil.FileDigest(targetPath)
		if err != nil {
			return apperr.Wrap(apperr.ExitError, "io_error", fmt.Sprintf("cannot read %s", targetPath), err)
		}
		nextBytes, shouldWrite, err := mergeFn(origBytes)
		if err != nil {
			return err
		}
		if !shouldWrite {
			return nil
		}
		if exists && bytes.Equal(origBytes, nextBytes) {
			return nil
		}
		err = fsutil.WriteFileAtomicChecked(targetPath, nextBytes, perm, origDigest, beforeRecheck)
		if err == nil {
			return nil
		}
		if errors.Is(err, fsutil.ErrConcurrentWrite) {
			continue
		}
		return apperr.Wrap(apperr.ExitError, "io_error", fmt.Sprintf("cannot write %s", targetPath), err)
	}
	return apperr.New(apperr.ExitError, "concurrent_write",
		fmt.Sprintf("concurrent modification detected on %s after %d retries", targetPath, MaxConcurrentWriteRetries))
}

// ThreeWayMergeMap merges defaultMap into profileMap using baseDigests (which records
// the Default Account's per-key digests from the last sync).
// Returns the merged map, updated base digests, and sorted conflicting keys where Default won.
func ThreeWayMergeMap(
	defaultMap map[string]any,
	profileMap map[string]any,
	baseDigests map[string]string,
) (merged map[string]any, newBase map[string]string, overwritten []string, err error) {
	merged = map[string]any{}
	newBase = map[string]string{}
	overwritten = []string{}

	keysSet := map[string]struct{}{}
	for k := range defaultMap {
		keysSet[k] = struct{}{}
	}
	for k := range profileMap {
		keysSet[k] = struct{}{}
	}
	for k := range baseDigests {
		keysSet[k] = struct{}{}
	}
	keys := make([]string, 0, len(keysSet))
	for k := range keysSet {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	for _, k := range keys {
		dVal, inD := defaultMap[k]
		pVal, inP := profileMap[k]
		bHash, inB := baseDigests[k]

		var dHash, pHash string
		if inD {
			dHash, err = CanonicalDigest(dVal)
			if err != nil {
				return nil, nil, nil, err
			}
		}
		if inP {
			pHash, err = CanonicalDigest(pVal)
			if err != nil {
				return nil, nil, nil, err
			}
		}

		defaultChanged := (inD != inB) || (inD && dHash != bHash)
		profileChanged := (inP != inB) || (inP && pHash != bHash)

		switch {
		case !defaultChanged && !profileChanged:
			if inP {
				merged[k] = DeepCopyValue(pVal)
			}
			if inB {
				newBase[k] = bHash
			}
		case !defaultChanged && profileChanged:
			// Default unchanged; preserve Profile override (edit, addition, or deletion).
			if inP {
				merged[k] = DeepCopyValue(pVal)
			}
			if inB {
				newBase[k] = bHash
			}
		case defaultChanged && !profileChanged:
			// Upstream edit, addition, or deletion propagates cleanly.
			if inD {
				merged[k] = DeepCopyValue(dVal)
				newBase[k] = dHash
			}
		default:
			// Both sides changed since last sync.
			if inD == inP && (!inD || dHash == pHash) {
				// Both converged to the exact same state: no conflict.
				if inD {
					merged[k] = DeepCopyValue(dVal)
					newBase[k] = dHash
				}
			} else {
				// Diverged conflict: Default Account wins and key is reported in overwritten.
				if inD {
					merged[k] = DeepCopyValue(dVal)
					newBase[k] = dHash
				}
				overwritten = append(overwritten, k)
			}
		}
	}

	return merged, newBase, overwritten, nil
}

// ParseJSONObject parses raw JSON bytes into a map[string]any, treating empty
// input as an empty object and reporting corrupt_json on invalid JSON.
func ParseJSONObject(raw []byte, label string) (map[string]any, error) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return map[string]any{}, nil
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil, apperr.Wrap(apperr.ExitInvalid, "corrupt_json",
			fmt.Sprintf("invalid JSON object in %s", label), err)
	}
	if obj == nil {
		return map[string]any{}, nil
	}
	return obj, nil
}

// DeepCopyValue recursively clones decoded JSON maps and slices so merged
// values never alias caller-owned collections.
func DeepCopyValue(v any) any {
	switch x := v.(type) {
	case map[string]any:
		cp := make(map[string]any, len(x))
		for k, val := range x {
			cp[k] = DeepCopyValue(val)
		}
		return cp
	case []any:
		cp := make([]any, len(x))
		for i, val := range x {
			cp[i] = DeepCopyValue(val)
		}
		return cp
	default:
		return v
	}
}
