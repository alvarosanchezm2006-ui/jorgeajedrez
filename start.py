#!/usr/bin/env python3
"""
start.py — Script de inicio para desarrollo local.
Lanza el servidor FastAPI en http://localhost:8000
"""
import subprocess
import sys
import os

os.chdir(os.path.join(os.path.dirname(__file__), "backend"))

subprocess.run([
    sys.executable, "-m", "uvicorn",
    "main:app",
    "--reload",
    "--host", "0.0.0.0",
    "--port", "8000"
])
