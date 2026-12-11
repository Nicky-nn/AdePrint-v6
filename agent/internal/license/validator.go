package license

import (
	"context"
	"crypto/ed25519"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

//go:embed pubkey.b64
var embeddedPubKeyBase64 string

// OverridePubKeyBase64 can be set at build time via -ldflags for custom deployments.
var OverridePubKeyBase64 string

var (
	ErrMissingLicense  = errors.New("no offline license installed")
	ErrInvalidToken    = errors.New("invalid license token format")
	ErrInvalidSig      = errors.New("invalid license ed25519 signature")
	ErrMachineMismatch = errors.New("license machine_id does not match this host")
	ErrLicenseExpired  = errors.New("offline license has expired")
	ErrClockTampered   = errors.New("system clock rollback detected (last_seen > now)")
)

const DefaultClockSkewTolerance = 5 * time.Minute

type Claims struct {
	BranchID   string `json:"branch_id"`
	MachineID  string `json:"machine_id"`
	MaxDevices int    `json:"max_devices"`
	IssuedAt   int64  `json:"issued_at"`
	ValidUntil int64  `json:"valid_until"`
}

type jwtHeader struct {
	Alg string `json:"alg"`
	Typ string `json:"typ"`
}

// ClockStore abstracts reading and updating last_seen in agent.db.
type ClockStore interface {
	GetLastSeen(ctx context.Context) (int64, error)
	UpdateLastSeenMonotonic(ctx context.Context, now int64) error
}

type Validator struct {
	pub       ed25519.PublicKey
	machineID string
	nowFn     func() time.Time
	tolerance time.Duration
}

func NewValidator(machineID string) (*Validator, error) {
	pubB64 := strings.TrimSpace(OverridePubKeyBase64)
	if env := strings.TrimSpace(os.Getenv("ADEPRINT_LICENSE_PUBKEY")); env != "" {
		pubB64 = env
	}
	if pubB64 == "" {
		pubB64 = strings.TrimSpace(embeddedPubKeyBase64)
	}
	return NewValidatorWithPubKey(pubB64, machineID)
}

func NewValidatorWithPubKey(pubB64, machineID string) (*Validator, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(pubB64))
	if err != nil {
		return nil, fmt.Errorf("decode public key: %w", err)
	}
	if len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("invalid ed25519 public key size: %d", len(raw))
	}
	return &Validator{
		pub:       ed25519.PublicKey(raw),
		machineID: machineID,
		nowFn:     time.Now,
		tolerance: DefaultClockSkewTolerance,
	}, nil
}

func (v *Validator) SetNowFunc(fn func() time.Time) {
	if fn != nil {
		v.nowFn = fn
	}
}

func (v *Validator) MachineID() string {
	return v.machineID
}

// VerifyToken validates signature, machine_id, anti-rollback last_seen, and valid_until.
func (v *Validator) VerifyToken(ctx context.Context, token string, clockStore ClockStore) (Claims, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return Claims{}, ErrMissingLicense
	}

	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return Claims{}, ErrInvalidToken
	}

	hdrBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return Claims{}, ErrInvalidToken
	}
	var hdr jwtHeader
	if err := json.Unmarshal(hdrBytes, &hdr); err != nil || hdr.Alg != "EdDSA" {
		return Claims{}, ErrInvalidToken
	}

	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return Claims{}, ErrInvalidToken
	}
	signingInput := parts[0] + "." + parts[1]
	if !ed25519.Verify(v.pub, []byte(signingInput), sig) {
		return Claims{}, ErrInvalidSig
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return Claims{}, ErrInvalidToken
	}
	var claims Claims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return Claims{}, ErrInvalidToken
	}

	if claims.MachineID == "" || claims.MachineID != v.machineID {
		return Claims{}, ErrMachineMismatch
	}

	now := v.nowFn().UTC().Unix()
	if clockStore != nil {
		lastSeen, err := clockStore.GetLastSeen(ctx)
		if err != nil {
			return Claims{}, fmt.Errorf("read last_seen: %w", err)
		}
		if lastSeen > 0 && now < lastSeen-int64(v.tolerance.Seconds()) {
			return Claims{}, ErrClockTampered
		}
		if err := clockStore.UpdateLastSeenMonotonic(ctx, now); err != nil {
			return Claims{}, fmt.Errorf("update last_seen: %w", err)
		}
	}

	if now > claims.ValidUntil {
		return Claims{}, ErrLicenseExpired
	}

	return claims, nil
}
