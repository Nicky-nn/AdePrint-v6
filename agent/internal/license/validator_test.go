package license

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"testing"
	"time"
)

type memClockStore struct {
	lastSeen int64
}

func (m *memClockStore) GetLastSeen(_ context.Context) (int64, error) {
	return m.lastSeen, nil
}

func (m *memClockStore) UpdateLastSeenMonotonic(_ context.Context, now int64) error {
	if now > m.lastSeen {
		m.lastSeen = now
	}
	return nil
}

func makeDevSignedToken(t *testing.T, claims Claims) string {
	t.Helper()
	seed := sha256.Sum256([]byte("adeprint-dev-default-keypair-v1"))
	priv := ed25519.NewKeyFromSeed(seed[:])

	hdrBytes, _ := json.Marshal(jwtHeader{Alg: "EdDSA", Typ: "JWT"})
	claimsBytes, _ := json.Marshal(claims)
	input := base64.RawURLEncoding.EncodeToString(hdrBytes) + "." + base64.RawURLEncoding.EncodeToString(claimsBytes)
	sig := ed25519.Sign(priv, []byte(input))
	return input + "." + base64.RawURLEncoding.EncodeToString(sig)
}

func TestOfflineLicenseValidationAndAntiRollback(t *testing.T) {
	const machineID = "test-machine-1234"
	v, err := NewValidator(machineID)
	if err != nil {
		t.Fatalf("NewValidator: %v", err)
	}

	baseNow := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	v.SetNowFunc(func() time.Time { return baseNow })

	token := makeDevSignedToken(t, Claims{
		BranchID:   "sucursal-1",
		MachineID:  machineID,
		MaxDevices: 5,
		IssuedAt:   baseNow.Unix(),
		ValidUntil: baseNow.Add(35 * 24 * time.Hour).Unix(),
	})

	clock := &memClockStore{}
	claims, err := v.VerifyToken(context.Background(), token, clock)
	if err != nil {
		t.Fatalf("expected valid license, got: %v", err)
	}
	if claims.BranchID != "sucursal-1" || claims.MaxDevices != 5 {
		t.Fatalf("unexpected claims: %+v", claims)
	}
	if clock.lastSeen != baseNow.Unix() {
		t.Fatalf("expected lastSeen=%d, got %d", baseNow.Unix(), clock.lastSeen)
	}

	// Simulate user rolling system clock back 2 days.
	v.SetNowFunc(func() time.Time { return baseNow.Add(-48 * time.Hour) })
	_, err = v.VerifyToken(context.Background(), token, clock)
	if !errors.Is(err, ErrClockTampered) {
		t.Fatalf("expected ErrClockTampered, got %v", err)
	}

	// Simulate expiration after 36 days.
	v.SetNowFunc(func() time.Time { return baseNow.Add(36 * 24 * time.Hour) })
	_, err = v.VerifyToken(context.Background(), token, clock)
	if !errors.Is(err, ErrLicenseExpired) {
		t.Fatalf("expected ErrLicenseExpired, got %v", err)
	}

	// Simulate wrong machine ID.
	v.SetNowFunc(func() time.Time { return baseNow })
	wrongMachineToken := makeDevSignedToken(t, Claims{
		BranchID:   "sucursal-1",
		MachineID:  "other-machine",
		MaxDevices: 5,
		IssuedAt:   baseNow.Unix(),
		ValidUntil: baseNow.Add(35 * 24 * time.Hour).Unix(),
	})
	_, err = v.VerifyToken(context.Background(), wrongMachineToken, &memClockStore{})
	if !errors.Is(err, ErrMachineMismatch) {
		t.Fatalf("expected ErrMachineMismatch, got %v", err)
	}
}
