/**
 * analysis.js — Game Analysis & Review Controller for analysis.html
 * Supports Stockfish Web Worker (local or CDN), API/heuristic fallback,
 * vertical eval bar, best-move arrow, multi-line engine output, move
 * classification (Brilliant/Best/Good/Inaccuracy/Mistake/Blunder),
 * accuracy calculation, and PGN import/export.
 * Exposes window.AnalysisController.
 */
(function (global) {
  'use strict';

  const PIECE_VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

  const CLASS_META = {
    Brilliant:  { cls: 'brilliant',  badge: '!!', label: 'Brillante',   color: '#1baca6' },
    Best:       { cls: 'best',       badge: '★',  label: 'Mejor',       color: '#81B64C' },
    Good:       { cls: 'good',       badge: '✓',  label: 'Bueno',       color: '#5ea89b' },
    Inaccuracy: { cls: 'inaccuracy', badge: '?!', label: 'Imprecisión', color: '#f7c631' },
    Mistake:    { cls: 'mistake',    badge: '?',  label: 'Error',       color: '#e6912c' },
    Blunder:    { cls: 'blunder',    badge: '??', label: 'Error grave', color: '#d93025' }
  };

  class AnalysisController {
    /**
     * @param {Object} [options]
     * @param {string} [options.boardContainerId]
     * @param {string} [options.apiBase='']
     */
    constructor(options = {}) {
      const Engine = global.ChessEngine;
      const Board = global.BoardUI;
      if (!Engine || !Board) {
        throw new Error('ChessEngine and BoardUI must be loaded before analysis.js');
      }

      this.engine = new Engine();
      this.apiBase = options.apiBase ?? '';
      this.stockfishWorker = null;
      this.workerReady = false;
      this._readyResolvers = [];
      this._pendingAnalysis = null;
      this.analyzedMoves = [];
      this.moveSnapshots = [];
      this._initialFen = this.engine.toFen();
      this.currentMoveIndex = -1;

      const containerId = this._resolveId(options.boardContainerId, [
        'chess-board', 'board-container', 'analysisBoard', 'chessBoard'
      ]);
      this.boardUI = containerId
        ? new Board(containerId, this.engine, {
            orientation: 'w',
            showCoords: true,
            showLegalMoves: true,
            draggable: true,
            onMove: (ff, fr, tf, tr, promo) => this._onBoardMove(ff, fr, tf, tr, promo)
          })
        : null;

      this._bindControls();
      this.initStockfish();
      this._analyzeCurrentBoard();
    }

    // ─── Stockfish Initialization ────────────────────────────────────────────

    /**
     * Initialize Stockfish Web Worker (uci -> uciok -> isready -> readyok).
     * Gracefully falls back if cross-origin/offline worker cannot load.
     */
    initStockfish() {
      const candidates = [
        '/js/stockfish.js',
        'https://cdn.jsdelivr.net/npm/stockfish@16/src/stockfish.js'
      ];

      const tryLoad = (idx) => {
        if (idx >= candidates.length) {
          this.stockfishWorker = null;
          this.workerReady = false;
          return;
        }
        try {
          const worker = new Worker(candidates[idx]);
          let uciAck = false;

          worker.onmessage = e => {
            const line = typeof e.data === 'string' ? e.data : '';
            if (line === 'uciok') {
              uciAck = true;
              worker.postMessage('setoption name MultiPV value 3');
              worker.postMessage('isready');
              return;
            }
            if (line === 'readyok') {
              this.workerReady = true;
              const resolvers = this._readyResolvers.splice(0);
              resolvers.forEach(r => r());
              return;
            }
            this._handleWorkerLine(line);
          };

          worker.onerror = () => {
            worker.terminate();
            if (!uciAck) tryLoad(idx + 1);
            else {
              this.stockfishWorker = null;
              this.workerReady = false;
            }
          };

          this.stockfishWorker = worker;
          worker.postMessage('uci');
        } catch {
          tryLoad(idx + 1);
        }
      };

      tryLoad(0);
    }

    /** @private */
    _handleWorkerLine(line) {
      if (!this._pendingAnalysis || !line) return;

      if (line.startsWith('info') && line.includes('score')) {
        const multipvMatch = line.match(/\bmultipv\s+(\d+)/);
        const pvIdx = multipvMatch ? parseInt(multipvMatch[1], 10) - 1 : 0;
        const cpMatch = line.match(/score cp (-?\d+)/);
        const mateMatch = line.match(/score mate (-?\d+)/);
        const depthMatch = line.match(/\bdepth\s+(\d+)/);
        const pvMovesMatch = line.match(/\bpv\s+(.+)$/);

        let cp = 0;
        let mate = null;
        if (cpMatch) cp = parseInt(cpMatch[1], 10);
        else if (mateMatch) {
          mate = parseInt(mateMatch[1], 10);
          cp = mate > 0 ? 10000 - mate * 10 : -10000 - mate * 10;
        }

        const sign = this._pendingAnalysis.sideToMove === 'b' ? -1 : 1;
        const whiteCp = cp * sign;
        const pvStr = pvMovesMatch ? pvMovesMatch[1].trim() : '';
        const firstMove = pvStr.split(/\s+/)[0] || null;

        this._pendingAnalysis.lines[pvIdx] = {
          multipv: pvIdx + 1,
          centipawns: whiteCp,
          mate: mate !== null ? mate * sign : null,
          pv: pvStr,
          bestMove: firstMove
        };

        if (pvIdx === 0) {
          this._pendingAnalysis.centipawns = whiteCp;
          this._pendingAnalysis.mate = mate !== null ? mate * sign : null;
          if (firstMove) this._pendingAnalysis.bestMove = firstMove;
          if (depthMatch) this._pendingAnalysis.depth = parseInt(depthMatch[1], 10);
        }
      }

      if (line.startsWith('bestmove')) {
        const best = line.split(/\s+/)[1];
        const pending = this._pendingAnalysis;
        this._pendingAnalysis = null;
        clearTimeout(pending.timeoutId);

        if (best && best !== '(none)') pending.bestMove = best;
        pending.resolve({
          eval: pending.centipawns / 100,
          centipawns: pending.centipawns,
          mate: pending.mate,
          bestMove: pending.bestMove,
          depth: pending.depth,
          lines: pending.lines.filter(Boolean)
        });
      }
    }

    // ─── Position Analysis ───────────────────────────────────────────────────

    /**
     * Analyze a FEN position using Stockfish Worker, backend /api/analyze, or heuristic.
     * @param {string} fen
     * @param {number} [depth=18]
     * @returns {Promise<{ eval: number, centipawns: number, mate: number|null, bestMove: string|null, depth: number, lines: Array }>}
     */
    async analyzePosition(fen, depth = 18) {
      const sideToMove = fen.split(' ')[1] === 'b' ? 'b' : 'w';

      if (this.stockfishWorker && this.workerReady) {
        try {
          return await new Promise((resolve, reject) => {
            const timeoutId = setTimeout(() => {
              this._pendingAnalysis = null;
              reject(new Error('Stockfish timeout'));
            }, 9000);

            this._pendingAnalysis = {
              resolve,
              reject,
              timeoutId,
              sideToMove,
              centipawns: 0,
              mate: null,
              bestMove: null,
              depth: 0,
              lines: []
            };

            this.stockfishWorker.postMessage('stop');
            this.stockfishWorker.postMessage(`position fen ${fen}`);
            this.stockfishWorker.postMessage(`go depth ${depth}`);
          });
        } catch {
          // Fall through
        }
      }

      try {
        const res = await fetch(`${this.apiBase}/api/analyze?fen=${encodeURIComponent(fen)}&depth=${Math.min(depth, 15)}`, {
          method: 'POST'
        });
        if (res.ok) {
          const data = await res.json();
          if (data.available) {
            const cp = data.centipawns ?? 0;
            return {
              eval: cp / 100,
              centipawns: cp,
              mate: data.mate ?? null,
              bestMove: data.best_move ?? null,
              depth: data.depth ?? depth,
              lines: [{ multipv: 1, centipawns: cp, pv: data.best_move || '', bestMove: data.best_move }]
            };
          }
        }
      } catch {
        // Backend unavailable
      }

      return this._heuristicEvaluate(fen, depth);
    }

    // ─── Eval Bar & Best Move Arrow ──────────────────────────────────────────

    /**
     * Update vertical evaluation bar (-1000 to +1000 cp mapped to 0-100%).
     * @param {number} cp — Centipawns from White's perspective
     */
    updateEvalBar(cp) {
      try {
        const clamped = Math.max(-1000, Math.min(1000, cp));
        const whitePct = Math.max(4, Math.min(96, 50 + (clamped / 1000) * 50));
        const blackPct = 100 - whitePct;

        const evalWhite = document.getElementById('evalWhite');
        const evalBlack = document.getElementById('evalBlack');
        if (evalWhite && evalBlack) {
          evalWhite.style.flex = String(whitePct.toFixed(1));
          evalBlack.style.flex = String(blackPct.toFixed(1));
        }

        const evalBar = document.getElementById('eval-bar');
        if (evalBar) {
          evalBar.style.background = `linear-gradient(to top, #EBECD0 ${whitePct.toFixed(1)}%, #312E2B ${whitePct.toFixed(1)}%)`;
        }

        const evalScore = document.getElementById('evalScore') || document.getElementById('eval-score');
        if (evalScore) {
          if (Math.abs(cp) >= 9000) {
            const mateMoves = Math.max(1, Math.round((10000 - Math.abs(cp)) / 10));
            evalScore.textContent = (cp > 0 ? '+' : '-') + `M${mateMoves}`;
          } else {
            const pawns = (cp / 100).toFixed(1);
            evalScore.textContent = cp > 0 ? `+${pawns}` : pawns;
          }
          evalScore.style.color = cp >= 0 ? '#81B64C' : '#d93025';
        }
      } catch (err) {
        console.error('updateEvalBar error:', err);
      }
    }

    /**
     * Draw an arrow for the best move on the board.
     * @param {{file: number, rank: number}|string} from
     * @param {{file: number, rank: number}|string} to
     */
    showBestMove(from, to) {
      if (!this.boardUI) return;
      const fSq = typeof from === 'string' ? this._algToSq(from) : from;
      const tSq = typeof to === 'string' ? this._algToSq(to) : to;
      if (fSq && tSq) {
        this.boardUI.drawArrow(fSq, tSq, 'rgba(31, 150, 219, 0.85)');
      }
    }

    // ─── Game Review & Classification ────────────────────────────────────────

    /**
     * Parse PGN, evaluate every position, classify moves, and render report.
     * @param {string} pgn
     * @returns {Promise<{ moves: Array, whiteAccuracy: number, blackAccuracy: number }>}
     */
    async analyzePgn(pgn) {
      try {
        const snapshots = this.importPgn(pgn);
        if (!snapshots.length) {
          return { moves: [], whiteAccuracy: 100, blackAccuracy: 100 };
        }

        let prevEval = await this.analyzePosition(this._initialFen, 14);
        const report = [];

        for (let i = 0; i < snapshots.length; i++) {
          const snap = snapshots[i];
          const currEval = await this.analyzePosition(snap.fen, 14);
          const turn = snap.piece.color;
          const isBest = Boolean(prevEval.bestMove && snap.uci === prevEval.bestMove);
          const isSac = this._isSacrificeMove(snap, prevEval.centipawns, currEval.centipawns);

          const classification = this.classifyMove(
            prevEval.centipawns,
            currEval.centipawns,
            turn,
            { isBestMove: isBest, isSacrifice: isSac }
          );

          report.push({
            moveNumber: Math.floor(i / 2) + 1,
            color: turn,
            san: snap.san,
            uci: snap.uci,
            fen: snap.fen,
            evalBefore: prevEval.centipawns,
            evalAfter: currEval.centipawns,
            bestMove: prevEval.bestMove,
            classification
          });

          prevEval = currEval;
        }

        this.analyzedMoves = report;
        const whiteAccuracy = this.calculateAccuracy(
          report.filter(m => m.color === 'w').map(m => m.classification)
        );
        const blackAccuracy = this.calculateAccuracy(
          report.filter(m => m.color === 'b').map(m => m.classification)
        );

        const data = { moves: report, whiteAccuracy, blackAccuracy };
        this.showAccuracyReport(data);
        return data;
      } catch (err) {
        console.error('analyzePgn error:', err);
        return { moves: [], whiteAccuracy: 0, blackAccuracy: 0 };
      }
    }

    /** Alias for analyzePgn */
    async analyzeGame(pgn) {
      return this.analyzePgn(pgn);
    }

    /**
     * Classify a move from centipawn delta.
     * @param {number} evalBefore — White-perspective cp before move
     * @param {number} evalAfter — White-perspective cp after move
     * @param {boolean|'w'|'b'|'white'|'black'} turn — Side that played the move (or boolean isWhite)
     * @param {Object} [meta]
     * @returns {'Brilliant'|'Best'|'Good'|'Inaccuracy'|'Mistake'|'Blunder'}
     */
    classifyMove(evalBefore, evalAfter, turn, meta = {}) {
      const isWhite = turn === true || turn === 'w' || turn === 'white';
      const loss = Math.max(0, isWhite ? (evalBefore - evalAfter) : (evalAfter - evalBefore));

      if (meta.isSacrifice && loss <= 15) return 'Brilliant';
      if (loss < 10) return (meta.isBestMove || loss <= 2) ? 'Best' : 'Good';
      if (loss <= 30) return 'Inaccuracy';
      if (loss <= 100) return 'Mistake';
      return 'Blunder';
    }

    /**
     * Weighted accuracy percentage (0–100) from classification array.
     * @param {string[]} classifications
     * @returns {number}
     */
    calculateAccuracy(classifications) {
      if (!classifications || classifications.length === 0) return 100;
      const weights = {
        Brilliant: 100,
        Best: 100,
        Good: 90,
        Inaccuracy: 72,
        Mistake: 45,
        Blunder: 10
      };
      const total = classifications.reduce((acc, c) => acc + (weights[c] ?? 80), 0);
      return Math.round((total / classifications.length) * 10) / 10;
    }

    /**
     * Populate #accuracy-panel (or #moveReport) with colored classifications & percentages.
     * @param {{ moves: Array, whiteAccuracy: number, blackAccuracy: number }} data
     */
    showAccuracyReport(data) {
      const panel =
        document.getElementById('accuracy-panel') ||
        document.getElementById('moveReport') ||
        document.getElementById('move-report');

      if (!panel) return;
      const { moves, whiteAccuracy, blackAccuracy } = data;

      panel.innerHTML = `
        <div class="accuracy-summary" style="display:flex;justify-content:space-between;gap:12px;margin-bottom:12px;padding:10px;background:rgba(255,255,255,0.05);border-radius:8px;">
          <div><span style="color:#b9b9b9;">♙ Blancas:</span> <strong style="color:#81B64C;">${whiteAccuracy.toFixed(1)}%</strong></div>
          <div><span style="color:#b9b9b9;">♚ Negras:</span> <strong style="color:#1f96db;">${blackAccuracy.toFixed(1)}%</strong></div>
        </div>
        <div class="accuracy-moves-list" style="max-height:260px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;"></div>
      `;

      const listEl = panel.querySelector('.accuracy-moves-list');
      moves.forEach((m, idx) => {
        const meta = CLASS_META[m.classification] || CLASS_META.Good;
        const row = document.createElement('div');
        row.className = 'analysis-move-row';
        row.style.cssText = `display:flex;justify-content:space-between;align-items:center;padding:5px 8px;border-radius:6px;background:rgba(255,255,255,0.03);border-left:3px solid ${meta.color};cursor:pointer;`;

        const prefix = m.color === 'w' ? `${m.moveNumber}.` : `${m.moveNumber}...`;
        const evalStr = m.evalAfter >= 0 ? `+${(m.evalAfter / 100).toFixed(1)}` : (m.evalAfter / 100).toFixed(1);

        row.innerHTML = `
          <span>
            <span style="color:#b9b9b9;margin-right:6px;">${prefix}</span>
            <strong>${m.san}</strong>
            <span class="${meta.cls}" style="margin-left:8px;font-weight:700;color:${meta.color};">${meta.badge} ${meta.label}</span>
          </span>
          <span style="font-family:monospace;font-size:0.85rem;color:#ccc;">${evalStr}</span>
        `;
        row.onclick = () => this._jumpToSnapshot(idx);
        listEl.appendChild(row);
      });
    }

    /** Alias matching original brief method name */
    showMoveReport(moves) {
      const wAcc = this.calculateAccuracy(moves.filter(m => m.color === 'w').map(m => m.classification));
      const bAcc = this.calculateAccuracy(moves.filter(m => m.color === 'b').map(m => m.classification));
      this.showAccuracyReport({ moves, whiteAccuracy: wAcc, blackAccuracy: bAcc });
    }

    // ─── PGN Import / Export & Navigation ────────────────────────────────────

    /**
     * Parse a PGN string (or read from #pgn-input textarea if omitted) and load it.
     * @param {string|null} [pgnText=null]
     * @returns {Array<Object>}
     */
    importPgn(pgnText = null) {
      try {
        const text = pgnText !== null
          ? pgnText
          : (document.getElementById('pgn-input')?.value || '');

        this.engine.initBoard();
        this._initialFen = this.engine.toFen();
        this.moveSnapshots = [];

        const cleaned = String(text)
          .replace(/\[[^\]]*\]/g, ' ')
          .replace(/\{[^}]*\}/g, ' ')
          .replace(/\([^)]*\)/g, ' ')
          .replace(/\$\d+/g, ' ')
          .replace(/\b(1-0|0-1|1\/2-1\/2|\*)\b/g, ' ');

        const tokens = cleaned
          .split(/\s+/)
          .map(t => t.replace(/^\d+\.+/, '').trim())
          .filter(t => t.length > 0 && !/^\d+$/.test(t));

        for (const san of tokens) {
          const move = this._playSanMove(san);
          if (!move) break;
          this.moveSnapshots.push(move);
        }

        this.currentMoveIndex = this.moveSnapshots.length - 1;
        if (this.boardUI) {
          this.boardUI.renderPieces();
          const last = this.engine.getLastMove();
          if (last) this.boardUI.highlightLastMove(last.from, last.to);
        }
        this._analyzeCurrentBoard();
        return this.moveSnapshots;
      } catch (err) {
        console.error('importPgn error:', err);
        return [];
      }
    }

    /** Download current game as game.pgn */
    exportPgn() {
      try {
        const body = this.moveSnapshots.map((m, i) => (i % 2 === 0 ? `${Math.floor(i / 2) + 1}. ${m.san}` : m.san)).join(' ') || '*';
        const date = new Date().toISOString().slice(0, 10).replace(/-/g, '.');
        const pgn = [
          '[Event "ChessDiamond Analysis"]',
          `[Date "${date}"]`,
          '[White "White"]',
          '[Black "Black"]',
          '[Result "*"]',
          '',
          `${body} *`
        ].join('\n');

        const blob = new Blob([pgn], { type: 'application/x-chess-pgn' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'game.pgn';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        console.error('exportPgn error:', err);
      }
    }

    /**
     * Step through loaded moves ('start' | 'prev' | 'next' | 'end').
     * @param {'start'|'prev'|'next'|'end'} dir
     */
    navigate(dir) {
      const last = this.moveSnapshots.length - 1;
      if (dir === 'start') this.currentMoveIndex = -1;
      else if (dir === 'prev') this.currentMoveIndex = Math.max(-1, this.currentMoveIndex - 1);
      else if (dir === 'next') this.currentMoveIndex = Math.min(last, this.currentMoveIndex + 1);
      else if (dir === 'end') this.currentMoveIndex = last;

      if (this.currentMoveIndex < 0) {
        this.engine.fromFen(this._initialFen);
        if (this.boardUI) {
          this.boardUI.renderPieces();
          this.boardUI.clearHighlights();
        }
        this._analyzeCurrentBoard();
      } else {
        this._jumpToSnapshot(this.currentMoveIndex);
      }
    }

    // ─── Internal Helpers ────────────────────────────────────────────────────

    /** @private */
    async _onBoardMove(ff, fr, tf, tr, promo) {
      const move = this.engine.makeMove(ff, fr, tf, tr, promo);
      if (!move) return;
      this.moveSnapshots = this.moveSnapshots.slice(0, this.currentMoveIndex + 1);
      this.moveSnapshots.push(move);
      this.currentMoveIndex = this.moveSnapshots.length - 1;

      if (this.boardUI) {
        this.boardUI.renderPieces();
        this.boardUI.highlightLastMove(move.from, move.to);
        if (this.engine.isInCheck(this.engine.currentTurn)) this.boardUI.highlightCheck();
      }
      await this._analyzeCurrentBoard();
    }

    /** @private */
    async _analyzeCurrentBoard() {
      const res = await this.analyzePosition(this.engine.toFen(), 16);
      this.updateEvalBar(res.centipawns);
      this._renderEngineLines(res);
      if (res.bestMove && res.bestMove.length >= 4) {
        this.showBestMove(res.bestMove.slice(0, 2), res.bestMove.slice(2, 4));
      }
    }

    /** @private */
    _renderEngineLines(res) {
      const depthEl = document.getElementById('engine-depth');
      if (depthEl) depthEl.textContent = `Profundidad: ${res.depth || 1}`;
      const linesContainer = document.getElementById('engine-lines');
      if (linesContainer && Array.isArray(res.lines)) {
        linesContainer.innerHTML = res.lines.slice(0, 3).map((line, i) => {
          const score = line.centipawns >= 0 ? `+${(line.centipawns / 100).toFixed(2)}` : (line.centipawns / 100).toFixed(2);
          return `<div class="engine-line"><strong>#${i + 1} (${score}):</strong> ${line.pv || line.bestMove || ''}</div>`;
        }).join('');
      }
    }

    /** @private */
    async _jumpToSnapshot(idx) {
      const snap = this.moveSnapshots[idx];
      if (!snap) return;
      this.currentMoveIndex = idx;
      this.engine.fromFen(snap.fen);
      if (this.boardUI) {
        this.boardUI.renderPieces();
        this.boardUI.highlightLastMove(snap.from, snap.to);
        if (this.engine.isInCheck(this.engine.currentTurn)) this.boardUI.highlightCheck();
      }
      const analyzed = this.analyzedMoves[idx];
      if (analyzed) {
        this.updateEvalBar(analyzed.evalAfter);
        if (analyzed.bestMove && analyzed.bestMove.length >= 4) {
          this.showBestMove(analyzed.bestMove.slice(0, 2), analyzed.bestMove.slice(2, 4));
        }
      } else {
        await this._analyzeCurrentBoard();
      }
    }

    /** @private */
    _playSanMove(rawSan) {
      const san = rawSan.replace(/[+#!?]+$/g, '');
      const turn = this.engine.currentTurn;
      const baseRank = turn === 'w' ? 0 : 7;

      if (san === 'O-O' || san === '0-0') return this.engine.makeMove(4, baseRank, 6, baseRank);
      if (san === 'O-O-O' || san === '0-0-0') return this.engine.makeMove(4, baseRank, 2, baseRank);

      let work = san;
      let promotion = null;
      const promoMatch = work.match(/=([QRBN])$/i);
      if (promoMatch) {
        promotion = promoMatch[1].toLowerCase();
        work = work.slice(0, -2);
      }

      const destMatch = work.match(/([a-h][1-8])$/);
      if (!destMatch) return null;
      const dest = this._algToSq(destMatch[1]);
      work = work.slice(0, -2).replace('x', '');

      let pieceType = 'p';
      if (work && /^[KQRBN]/.test(work)) {
        pieceType = work[0].toLowerCase();
        work = work.slice(1);
      }

      let disambigFile = null;
      let disambigRank = null;
      for (const ch of work) {
        if (/[a-h]/.test(ch)) disambigFile = ch.charCodeAt(0) - 97;
        if (/[1-8]/.test(ch)) disambigRank = parseInt(ch, 10) - 1;
      }

      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = this.engine.board[r][f];
          if (!p || p.color !== turn || p.type !== pieceType) continue;
          if (disambigFile !== null && f !== disambigFile) continue;
          if (disambigRank !== null && r !== disambigRank) continue;
          if (this.engine.getLegalMoves(f, r).some(sq => sq.file === dest.file && sq.rank === dest.rank)) {
            return this.engine.makeMove(f, r, dest.file, dest.rank, promotion);
          }
        }
      }
      return null;
    }

    /** @private */
    _isSacrificeMove(move, evalBefore, evalAfter) {
      if (!move.piece || move.piece.type === 'p' || move.piece.type === 'k') return false;
      const movedVal = PIECE_VALUES[move.piece.type] || 0;
      const capVal = move.captured ? (PIECE_VALUES[move.captured.type] || 0) : 0;
      if (movedVal <= capVal) return false;

      const temp = new global.ChessEngine();
      temp.fromFen(move.fen);
      const opp = move.piece.color === 'w' ? 'b' : 'w';
      const attacked = temp._squareAttackedBy(move.to.file, move.to.rank, opp);
      const loss = move.piece.color === 'w' ? (evalBefore - evalAfter) : (evalAfter - evalBefore);
      return attacked && loss <= 15;
    }

    /** @private — heuristic evaluation fallback when Stockfish is unavailable */
    _heuristicEvaluate(fen, depth) {
      const temp = new global.ChessEngine();
      temp.fromFen(fen);

      if (temp.isCheckmate()) {
        const sign = temp.currentTurn === 'w' ? -1 : 1;
        return { eval: sign * 99.9, centipawns: sign * 9990, mate: sign, bestMove: null, depth: 1, lines: [] };
      }
      if (temp.isStalemate() || temp.isDraw()) {
        return { eval: 0, centipawns: 0, mate: null, bestMove: null, depth: 1, lines: [] };
      }

      let score = 0;
      let bestMove = null;
      let bestScore = temp.currentTurn === 'w' ? -Infinity : Infinity;

      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = temp.board[r][f];
          if (!p) continue;
          const val = PIECE_VALUES[p.type] || 0;
          const center = (3.5 - Math.abs(3.5 - f)) * 6 + (3.5 - Math.abs(3.5 - r)) * 6;
          score += (p.color === 'w' ? 1 : -1) * (val + center);
        }
      }

      const lines = [];
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = temp.board[r][f];
          if (!p || p.color !== temp.currentTurn) continue;
          for (const to of temp.getLegalMoves(f, r)) {
            const cap = temp.board[to.rank][to.file];
            const gain = (cap ? (PIECE_VALUES[cap.type] || 0) : 0) +
              ((3.5 - Math.abs(3.5 - to.file)) + (3.5 - Math.abs(3.5 - to.rank))) * 5;
            const candidate = temp.currentTurn === 'w' ? score + gain : score - gain;
            const uci = String.fromCharCode(97 + f) + (r + 1) + String.fromCharCode(97 + to.file) + (to.rank + 1);
            lines.push({ centipawns: Math.round(candidate), bestMove: uci, pv: uci });
            if ((temp.currentTurn === 'w' && candidate > bestScore) ||
                (temp.currentTurn === 'b' && candidate < bestScore)) {
              bestScore = candidate;
              bestMove = uci;
            }
          }
        }
      }

      lines.sort((a, b) => temp.currentTurn === 'w' ? b.centipawns - a.centipawns : a.centipawns - b.centipawns);
      const cp = Math.round(score);
      return {
        eval: cp / 100,
        centipawns: cp,
        mate: null,
        bestMove,
        depth: Math.min(depth, 1),
        lines: lines.slice(0, 3)
      };
    }

    /** @private */
    _algToSq(alg) {
      if (!alg || alg.length < 2) return null;
      return { file: alg.charCodeAt(0) - 97, rank: parseInt(alg[1], 10) - 1 };
    }

    /** @private */
    _resolveId(preferred, candidates) {
      if (preferred && document.getElementById(preferred)) return preferred;
      return candidates.find(id => document.getElementById(id)) || null;
    }

    /** @private */
    _bindControls() {
      const importBtn = document.getElementById('btn-import-pgn') || document.getElementById('import-pgn-btn');
      if (importBtn) {
        importBtn.onclick = () => {
          const text = document.getElementById('pgn-input')?.value || '';
          this.analyzePgn(text);
        };
      }
      const exportBtn = document.getElementById('btn-export-pgn') || document.getElementById('export-pgn-btn');
      if (exportBtn) exportBtn.onclick = () => this.exportPgn();

      const bind = (id, fn) => {
        const el = document.getElementById(id);
        if (el) el.onclick = fn;
      };
      bind('btn-start', () => this.navigate('start'));
      bind('btn-prev', () => this.navigate('prev'));
      bind('btn-next', () => this.navigate('next'));
      bind('btn-end', () => this.navigate('end'));
    }
  }

  global.AnalysisController = AnalysisController;

  document.addEventListener('DOMContentLoaded', () => {
    try {
      const isAnalysisPage = Boolean(
        document.getElementById('pgn-input') ||
        document.getElementById('accuracy-panel') ||
        document.getElementById('analysisBoard')
      );
      if (isAnalysisPage) {
        global.analysisController = new AnalysisController();
      }
    } catch (err) {
      console.error('AnalysisController auto-init error:', err);
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);
