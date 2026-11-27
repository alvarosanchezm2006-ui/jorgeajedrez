/* stockfish.js — Stockfish 16 Web Worker proxy
   This file is served at /js/stockfish.js and loaded as a Web Worker.
   It immediately imports the real Stockfish engine from the CDN.
   Using importScripts() inside a Worker context fetches cross-origin scripts.
*/
try {
  importScripts('https://cdn.jsdelivr.net/npm/stockfish@16/src/stockfish.js');
} catch(e) {
  // Fallback: try alternative CDN
  try {
    importScripts('https://unpkg.com/stockfish@16/src/stockfish.js');
  } catch(e2) {
    // Both failed — the analysis controller falls back to heuristics
    console.error('Stockfish CDN unavailable', e2);
  }
}
