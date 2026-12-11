package localtls

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

type CertPaths struct {
	CACert     string
	CAKey      string
	ServerCert string
	ServerKey  string
}

// Paths returns the standard certificate file paths inside certDir.
func Paths(certDir string) CertPaths {
	return CertPaths{
		CACert:     filepath.Join(certDir, "ca.crt"),
		CAKey:      filepath.Join(certDir, "ca.key"),
		ServerCert: filepath.Join(certDir, "server.crt"),
		ServerKey:  filepath.Join(certDir, "server.key"),
	}
}

// EnsureCerts generates a local Root CA and a leaf certificate for domain + localhost + 127.0.0.1
// if they do not already exist. Pure Go stdlib, zero external tools required.
func EnsureCerts(certDir, domain string) (CertPaths, error) {
	if err := os.MkdirAll(certDir, 0o755); err != nil {
		return CertPaths{}, fmt.Errorf("create cert dir: %w", err)
	}
	p := Paths(certDir)

	// Reuse existing valid cert pair if present
	if fileExists(p.CACert) && fileExists(p.ServerCert) && fileExists(p.ServerKey) {
		if _, err := tls.LoadX509KeyPair(p.ServerCert, p.ServerKey); err == nil {
			return p, nil
		}
	}

	caCert, caKey, err := loadOrCreateCA(p.CACert, p.CAKey)
	if err != nil {
		return p, err
	}

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return p, fmt.Errorf("generate leaf key: %w", err)
	}

	serial, _ := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	dnsNames := []string{"localhost"}
	if domain != "" && domain != "localhost" {
		dnsNames = append(dnsNames, domain)
	}

	// macOS/Safari requires leaf certs to be <= 825 days
	leafTmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName:   domain,
			Organization: []string{"AdePrint Local"},
		},
		NotBefore:   time.Now().Add(-1 * time.Hour),
		NotAfter:    time.Now().Add(800 * 24 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:    dnsNames,
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")},
	}

	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, caCert, &leafKey.PublicKey, caKey)
	if err != nil {
		return p, fmt.Errorf("sign leaf cert: %w", err)
	}

	if err := writePEM(p.ServerCert, "CERTIFICATE", leafDER, 0o644); err != nil {
		return p, err
	}
	leafKeyDER, err := x509.MarshalECPrivateKey(leafKey)
	if err != nil {
		return p, err
	}
	if err := writePEM(p.ServerKey, "EC PRIVATE KEY", leafKeyDER, 0o600); err != nil {
		return p, err
	}

	return p, nil
}

// InstallTrust registers the AdePrint Local Root CA in the OS trust store (requires admin/sudo once).
func InstallTrust(caCertPath string) error {
	switch runtime.GOOS {
	case "darwin":
		cmd := exec.Command("security", "add-trusted-cert", "-d", "-r", "trustRoot",
			"-k", "/Library/Keychains/System.keychain", caCertPath)
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("macOS trust CA failed (run with sudo): %v (%s)", err, string(out))
		}
		return nil

	case "windows":
		cmd := exec.Command("certutil", "-addstore", "-f", "Root", caCertPath)
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("windows trust CA failed (run as Administrator): %v (%s)", err, string(out))
		}
		return nil

	case "linux":
		dest := "/usr/local/share/ca-certificates/adeprint-root-ca.crt"
		data, err := os.ReadFile(caCertPath)
		if err != nil {
			return err
		}
		if err := os.WriteFile(dest, data, 0o644); err != nil {
			return fmt.Errorf("write %s (run with sudo): %w", dest, err)
		}
		if out, err := exec.Command("update-ca-certificates").CombinedOutput(); err != nil {
			return fmt.Errorf("update-ca-certificates failed: %v (%s)", err, string(out))
		}
		return nil

	default:
		return fmt.Errorf("OS trust install not supported on %s", runtime.GOOS)
	}
}

func loadOrCreateCA(certPath, keyPath string) (*x509.Certificate, *ecdsa.PrivateKey, error) {
	if fileExists(certPath) && fileExists(keyPath) {
		certPEM, err1 := os.ReadFile(certPath)
		keyPEM, err2 := os.ReadFile(keyPath)
		if err1 == nil && err2 == nil {
			cb, _ := pem.Decode(certPEM)
			kb, _ := pem.Decode(keyPEM)
			if cb != nil && kb != nil {
				c, e1 := x509.ParseCertificate(cb.Bytes)
				k, e2 := x509.ParseECPrivateKey(kb.Bytes)
				if e1 == nil && e2 == nil {
					return c, k, nil
				}
			}
		}
	}

	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, fmt.Errorf("generate ca key: %w", err)
	}
	serial, _ := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	caTmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName:   "AdePrint Local Root CA",
			Organization: []string{"AdePrint"},
		},
		NotBefore:             time.Now().Add(-1 * time.Hour),
		NotAfter:              time.Now().Add(10 * 365 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}

	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		return nil, nil, fmt.Errorf("create ca cert: %w", err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		return nil, nil, err
	}
	if err := writePEM(certPath, "CERTIFICATE", caDER, 0o644); err != nil {
		return nil, nil, err
	}
	caKeyDER, err := x509.MarshalECPrivateKey(caKey)
	if err != nil {
		return nil, nil, err
	}
	if err := writePEM(keyPath, "EC PRIVATE KEY", caKeyDER, 0o600); err != nil {
		return nil, nil, err
	}
	return caCert, caKey, nil
}

func writePEM(path, blockType string, der []byte, perm os.FileMode) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
	if err != nil {
		return err
	}
	defer f.Close()
	return pem.Encode(f, &pem.Block{Type: blockType, Bytes: der})
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}
