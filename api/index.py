"""
api/index.py — Vercel serverless entry point for JorgeAjedrez.
Vercel runs this as a Python serverless function.
"""
import sys
import os

# Add backend directory to path
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'backend'))

from main import app

# Vercel expects the ASGI app to be named 'app'
