#!/usr/bin/env python3
"""
AdePrint v6.0 — Cliente de prueba externo (Python estándar, 0 dependencias).
Corre en celular (Termux / Pydroid 3 / a-Shell) o cualquier PC.

Prueba:
  1. Impresión real (prioridad LAN -> fallback Nube 4G, o directo Nube 4G).
  2. Casamiento estricto 1-a-1 por station_id + device_id persistente.
  3. Simulación de un 2do celular para confirmar rechazo (403).
"""

import json
import os
import platform
import sys
import urllib.error
import urllib.request
import uuid

# ================= CONFIGURACIÓN =================
CLOUD_URL = "https://adeprint.lynz.shop"
LAN_URL = ""  # Opcional, ej: "http://192.168.100.163:7777" (dejalo vacío para probar solo 4G)
AGENT_ID = ""  # Copialo del panel (ej: "ag_a1b2c3d4")
STATION_ID = ""  # Copialo del equipo en https://adeprint.localhost/ (ej: "st_...")
# =================================================

DEVICE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".adeprint_device_id")


def get_device_id() -> str:
    if os.path.exists(DEVICE_FILE):
        val = open(DEVICE_FILE, "r", encoding="utf-8").read().strip()
        if val:
            return val
    dev_id = f"py-{uuid.uuid4().hex[:12]}"
    try:
        with open(DEVICE_FILE, "w", encoding="utf-8") as f:
            f.write(dev_id)
    except OSError:
        pass
    return dev_id


def http_post_json(url: str, body: dict, headers: dict, timeout: float = 15.0):
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("User-Agent", f"AdePrint-Python/{platform.system()} ({platform.machine()})")
    for k, v in headers.items():
        if v:
            req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw else {"error": raw}
        except json.JSONDecodeError:
            parsed = {"error": raw or str(e)}
        return e.code, parsed
    except Exception as e:
        return 0, {"error": str(e)}


def verify_binding(cloud_url: str, agent_id: str, station_id: str, device_id: str):
    code, res = http_post_json(
        f"{cloud_url.rstrip('/')}/api/remote/ping",
        {"agent_id": agent_id, "station_id": station_id, "device_id": device_id},
        {"X-Station-ID": station_id, "X-Device-ID": device_id},
        timeout=10.0,
    )
    if code == 200:
        print(f"  [OK 200] Casado correctamente -> equipo: {res.get('station_name') or station_id} | IP: {res.get('client_ip')}")
    elif code == 403:
        print(f"  [BLOQUEADO 403] {res.get('error')}")
    else:
        print(f"  [ERROR {code}] {res.get('error') or res}")


def send_print(lan_url: str, cloud_url: str, agent_id: str, station_id: str, device_id: str, payload: str, force_cloud: bool = False):
    headers = {
        "X-Station-ID": station_id,
        "X-Device-ID": device_id,
    }
    body = {
        "agent_id": agent_id,
        "station_id": station_id,
        "device_id": device_id,
        "payload": payload,
        "cut": True,
        "source": f"Python ({platform.node() or 'movil'})",
    }

    # 1. Prioridad LAN (si está configurada y no se forzó 4G)
    if lan_url and not force_cloud:
        print(f"  -> Intentando LAN ({lan_url}/print)...")
        code, res = http_post_json(f"{lan_url.rstrip('/')}/print", body, headers, timeout=1.5)
        if code == 200:
            print(f"  [OK LAN 200] Impreso por red local: {res}")
            return
        if code == 403:
            print(f"  [BLOQUEADO LAN 403] {res.get('error')}")
            return
        print(f"  -> LAN no disponible ({code or 'timeout'}), pasando a Nube 4G...")

    # 2. Fallback Nube / 4G
    print(f"  -> Enviando a Nube ({cloud_url}/print)...")
    code, res = http_post_json(f"{cloud_url.rstrip('/')}/print", body, headers, timeout=20.0)
    if code == 200:
        print(f"  [OK NUBE 200] Impreso por 4G/Nube: {res}")
    elif code == 403:
        print(f"  [BLOQUEADO NUBE 403] {res.get('error')}")
    else:
        print(f"  [ERROR {code}] {res.get('error') or res}")


def main():
    device_id = get_device_id()
    agent_id = AGENT_ID or input("Agent ID (ej. ag_1234abcd): ").strip()
    station_id = STATION_ID or input("Station ID (ej. st_12345678, Enter para omitir): ").strip()
    lan_url = LAN_URL or input("LAN URL opcional (Enter para probar solo 4G/Nube): ").strip()

    print("\n========================================")
    print("  AdePrint v6.0 — Test Python Externo")
    print("========================================")
    print(f"  Cloud:      {CLOUD_URL}")
    print(f"  LAN:        {lan_url or '(solo 4G/Nube)'}")
    print(f"  Agent ID:   {agent_id}")
    print(f"  Station ID: {station_id or '(sin casamiento)'}")
    print(f"  Device ID:  {device_id}")
    print("========================================\n")

    while True:
        print("1) Verificar si este celular está casado (ping)")
        print("2) Imprimir texto (LAN primero -> 4G)")
        print("3) Imprimir texto (forzar solo 4G/Nube)")
        print("4) Imprimir URL (PDF o Imagen)")
        print("5) Simular OTRO celular con el mismo station_id (debe dar 403)")
        print("0) Salir")
        op = input("\nOpción: ").strip()

        if op == "0":
            break
        elif op == "1":
            if not station_id:
                print("  Necesitás un station_id para verificar casamiento.\n")
                continue
            verify_binding(CLOUD_URL, agent_id, station_id, device_id)
        elif op == "2":
            txt = input("Texto a imprimir (Enter = prueba rápida): ").strip() or "PRUEBA DESDE PYTHON\nAdePrint v6.0 OK"
            send_print(lan_url, CLOUD_URL, agent_id, station_id, device_id, txt, force_cloud=False)
        elif op == "3":
            txt = input("Texto a imprimir por 4G (Enter = prueba 4G): ").strip() or "PRUEBA 4G DESDE PYTHON\nAdePrint v6.0 OK"
            send_print(lan_url, CLOUD_URL, agent_id, station_id, device_id, txt, force_cloud=True)
        elif op == "4":
            url = input("Pegá la URL del PDF o Imagen: ").strip()
            if url:
                send_print(lan_url, CLOUD_URL, agent_id, station_id, device_id, url, force_cloud=False)
        elif op == "5":
            if not station_id:
                print("  Necesitás un station_id para probar el bloqueo.\n")
                continue
            fake_dev = f"intruso-{uuid.uuid4().hex[:8]}"
            print(f"  Probando con otro device_id: {fake_dev}")
            verify_binding(CLOUD_URL, agent_id, station_id, fake_dev)
            send_print("", CLOUD_URL, agent_id, station_id, fake_dev, "INTENTO INTRUSO", force_cloud=True)
        print()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
