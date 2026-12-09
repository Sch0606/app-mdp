"""Sert le site vitrine Clave sur le réseau local.

Usage : python website/serve.py [port]   (port par défaut : 4180)
"""
import functools
import http.server
import socket
import sys
from pathlib import Path

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 4180
ROOT = Path(__file__).resolve().parent


def lan_ip():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
with http.server.ThreadingHTTPServer(("0.0.0.0", PORT), handler) as httpd:
    print(f"Clave — site disponible sur :")
    print(f"  Local  : http://localhost:{PORT}")
    print(f"  Réseau : http://{lan_ip()}:{PORT}")
    httpd.serve_forever()
