# ♟️ JorgeAjedrez

> **Juega ajedrez con todas las funciones Diamond — completamente gratis.**

Un clon completo de Chess.com construido con Python + FastAPI + JavaScript puro. Desplegado en Vercel.

## ✨ Funciones (todas gratis, sin cuenta premium)

- 💎 **Análisis ilimitado** con Stockfish 16
- 🧩 **Puzzles ilimitados** con 50+ posiciones reales
- 🤖 **Juega vs IA** con niveles 1-10 (minimax + alpha-beta)
- 🕐 **Modos de tiempo**: Bullet (1'), Blitz (3'), Rápido (10'), Clásico (30')
- 📊 **Revisión de partida**: accuracy %, clasificación de movimientos (Brillante/Bueno/Error/Mate)
- 🏆 **Clasificación ELO** con sistema Glicko-2
- 🔑 **Login con Google** — guarda tu progreso
- 📱 Diseño responsive

## 🚀 Despliegue local

```bash
cd backend
pip install -r requirements.txt
python main.py
```

Abre http://localhost:8000

## 🌐 Despliegue en Vercel

1. Instala Vercel CLI: `npm i -g vercel`
2. `vercel --prod`
3. Añade variable de entorno: `GOOGLE_CLIENT_ID` = tu ID de Google OAuth

## 🔑 Configurar Google OAuth

1. Ve a [Google Cloud Console](https://console.cloud.google.com)
2. Crea un proyecto → APIs & Services → Credentials
3. Crea OAuth 2.0 Client ID (Web application)
4. Authorized origins: `https://jorgeajedrez.vercel.app`, `http://localhost:8000`
5. Copia el Client ID y añádelo a Vercel como variable `GOOGLE_CLIENT_ID`

## 🛠️ Stack

| Capa | Tecnología |
|------|-----------|
| Backend | Python 3.11 + FastAPI |
| Motor ajedrez | python-chess |
| IA | Minimax + Alpha-Beta (JS) + Stockfish 16 WASM |
| BD | SQLite |
| Frontend | HTML5 + CSS3 + Vanilla JS |
| Auth | Google Identity Services |
| Deploy | Vercel |

## 📁 Estructura

```
chess-diamond/
├── backend/          # FastAPI server
├── frontend/         # HTML/CSS/JS
│   ├── css/
│   ├── js/
│   └── *.html
├── vercel.json       # Vercel config
└── README.md
```

---

*Inspirado en Chess.com — analizado con [REA](https://github.com/morluto/rea)*
