/**
 * game.js — Game Controller for game.html
 * Orchestrates ChessEngine, BoardUI, AI (minimax + alpha-beta), clocks,
 * WebSocket multiplayer, captured pieces, sounds, and history navigation.
 * Exposes window.GameController and window.game.
 */
(function (global) {
  'use strict';

  const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  const PIECE_UNICODE = {
    wp: '♙', wn: '♘', wb: '♗', wr: '♖', wq: '♕', wk: '♔',
    bp: '♟', bn: '♞', bb: '♝', br: '♜', bq: '♛', bk: '♚'
  };

  function normalizeColor(c) {
    if (c === 'white' || c === 'w') return 'w';
    if (c === 'black' || c === 'b') return 'b';
    return 'w';
  }

  /** Web Audio API sound synthesizer */
  class SoundPlayer {
    constructor() {
      this._ctx = null;
    }

    _ensureCtx() {
      if (!this._ctx && (global.AudioContext || global.webkitAudioContext)) {
        const AudioCtx = global.AudioContext || global.webkitAudioContext;
        this._ctx = new AudioCtx();
      }
      return this._ctx;
    }

    play(type) {
      switch (type) {
        case 'move':       this._beep(220, 0.08, 'sine', 0.25); break;
        case 'capture':    this._beep(440, 0.14, 'triangle', 0.28); break;
        case 'check':      this._beep(880, 0.20, 'square', 0.18); break;
        case 'game-start':
          [330, 440, 550].forEach((f, i) => setTimeout(() => this._beep(f, 0.10, 'sine', 0.2), i * 90));
          break;
        case 'game-end':
          [550, 440, 330].forEach((f, i) => setTimeout(() => this._beep(f, 0.14, 'sine', 0.22), i * 110));
          break;
        default: break;
      }
    }

    _beep(freq, duration, type = 'sine', gain = 0.25) {
      try {
        const ctx = this._ensureCtx();
        if (!ctx) return;
        const osc = ctx.createOscillator();
        const vol = ctx.createGain();
        osc.connect(vol);
        vol.connect(ctx.destination);
        osc.type = type;
        osc.frequency.value = freq;
        vol.gain.setValueAtTime(gain, ctx.currentTime);
        vol.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
        osc.start();
        osc.stop(ctx.currentTime + duration);
      } catch {
        // Ignore AudioContext autoplay restrictions
      }
    }
  }

  class GameController {
    /**
     * @param {Object} [options]
     * @param {string} [options.boardContainerId]
     */
    constructor(options = {}) {
      const Engine = global.ChessEngine;
      const Board = global.BoardUI;
      if (!Engine || !Board) {
        throw new Error('ChessEngine and BoardUI must be loaded before game.js');
      }

      this.engine = new Engine();
      this.sound = new SoundPlayer();
      this.ws = null;
      this.gameId = null;
      this.playerColor = 'w';
      this.isVsComputer = false;
      this.computerLevel = 5;
      this.gameOver = false;
      this.historyIndex = -1;
      this._snapshots = []; // [{ fen, from, to, san, captured }]
      this._initialFen = this.engine.toFen();

      this.clocks = { w: 600, b: 600 };
      this._increment = 0;
      this._clockInterval = null;
      this._clockRunning = false;
      this._activeClock = 'w';

      const containerId = this._resolveId(options.boardContainerId, [
        'chess-board', 'board-container', 'chessBoard'
      ]);
      if (!containerId) throw new Error('Board container not found');

      this.boardUI = new Board(containerId, this.engine, {
        orientation: 'w',
        showCoords: true,
        showLegalMoves: true,
        draggable: true,
        onMove: (ff, fr, tf, tr, promo) => this.onMove({ fromFile: ff, fromRank: fr, toFile: tf, toRank: tr, promotion: promo })
      });

      this._moveListEl = this._resolveEl(options.moveListId, ['move-list', 'moveList']);
      this._whiteClockEl = this._resolveEl(options.whiteClockId, ['clock-white', 'white-clock', 'clockWhite']);
      this._blackClockEl = this._resolveEl(options.blackClockId, ['clock-black', 'black-clock', 'clockBlack']);
      this._capturedWhiteEl = this._resolveEl(null, ['captured-white', 'capturedWhite']);
      this._capturedBlackEl = this._resolveEl(null, ['captured-black', 'capturedBlack']);
      this._statusEl = this._resolveEl(options.statusId, ['game-status', 'gameStatus']);

      this._bindControls();
    }

    // ─── Game Setup ──────────────────────────────────────────────────────────

    /**
     * Start a local 2-player game.
     * @param {number|{minutes: number, increment?: number}} [timeControl=600000] — ms or {minutes, increment}
     */
    setupLocalGame(timeControl = 600000) {
      this.isVsComputer = false;
      this.playerColor = 'w';
      this._resetGameState(timeControl);
      this.boardUI.options.orientation = 'w';
      this.boardUI.render();
      this.startClocks();
      this.playSound('game-start');
      this._setStatus('Turno de las blancas');
    }

    /**
     * Start a game against the built-in AI opponent.
     * @param {number} [level=5] — 1-10 (1-3 random, 4-7 minimax d=2, 8-10 alpha-beta d=3)
     * @param {'w'|'b'|'white'|'black'} [playerColor='w']
     * @param {number|{minutes: number, increment?: number}} [timeControl=600000]
     */
    setupVsComputer(level = 5, playerColor = 'w', timeControl = 600000) {
      this.isVsComputer = true;
      this.computerLevel = Math.max(1, Math.min(10, Number(level) || 5));
      this.playerColor = normalizeColor(playerColor);
      this._resetGameState(timeControl);

      this.boardUI.options.orientation = this.playerColor;
      this.boardUI.render();
      this.startClocks();
      this.playSound('game-start');

      if (this.playerColor === 'b') {
        this._setStatus('IA pensando…');
        setTimeout(() => this._makeComputerMove(), 450);
      } else {
        this._setStatus('Tu turno (Blancas)');
      }
    }

    /** @private */
    _resetGameState(timeControl) {
      this.engine.initBoard();
      this._initialFen = this.engine.toFen();
      this._snapshots = [];
      this.historyIndex = -1;
      this.gameOver = false;

      if (typeof timeControl === 'number') {
        const secs = Math.max(60, Math.round(timeControl / 1000));
        this.clocks = { w: secs, b: secs };
        this._increment = 0;
      } else {
        const mins = timeControl?.minutes ?? 10;
        this.clocks = { w: mins * 60, b: mins * 60 };
        this._increment = timeControl?.increment ?? 0;
      }

      if (this._moveListEl) this._moveListEl.innerHTML = '';
      if (this._capturedWhiteEl) this._capturedWhiteEl.textContent = '';
      if (this._capturedBlackEl) this._capturedBlackEl.textContent = '';
      this._updateClockDisplay();
    }

    // ─── WebSocket Multiplayer ───────────────────────────────────────────────

    /**
     * Connect to WebSocket server at ws://localhost:8000/ws/{gameId}/{color}.
     * @param {string} gameId
     * @param {'white'|'black'|'w'|'b'} color
     */
    connectWebSocket(gameId, color) {
      this.gameId = gameId;
      this.playerColor = normalizeColor(color);
      const wsColor = this.playerColor === 'w' ? 'white' : 'black';
      this.boardUI.options.orientation = this.playerColor;
      this.boardUI.render();

      try {
        this.ws = new WebSocket(`ws://localhost:8000/ws/${encodeURIComponent(gameId)}/${wsColor}`);
        this.ws.onopen = () => this._setStatus('Conectado — esperando rival');
        this.ws.onmessage = e => {
          try {
            this._handleWsMessage(JSON.parse(e.data));
          } catch (err) {
            console.error('WS parse error:', err);
          }
        };
        this.ws.onerror = () => this._setStatus('Error de conexión WebSocket');
        this.ws.onclose = () => this._setStatus('Desconectado');
      } catch (err) {
        console.error('connectWebSocket error:', err);
      }
    }

    /** @private */
    _handleWsMessage(data) {
      switch (data.type) {
        case 'connected':
          if (data.state?.fen) {
            this.engine.fromFen(data.state.fen);
            this.boardUI.renderPieces();
          }
          break;
        case 'move':
          // Avoid re-applying our own echoed move if already applied locally
          if (data.uci && this._snapshots.length > 0 &&
              this._snapshots[this._snapshots.length - 1].uci === data.uci &&
              this.engine.toFen() === data.fen) {
            return;
          }
          this.receiveMove(data);
          break;
        case 'draw_offer':
          if (data.from !== (this.playerColor === 'w' ? 'white' : 'black')) {
            if (confirm('Tu oponente ofrece tablas. ¿Aceptar?')) {
              this.ws?.send(JSON.stringify({ type: 'draw_accept' }));
              this.stopClocks();
              this.gameOver = true;
              this.showGameOver('1/2-1/2 (Tablas por acuerdo)');
            }
          }
          break;
        case 'draw':
          this.stopClocks();
          this.gameOver = true;
          this.showGameOver('1/2-1/2 (Tablas)');
          break;
        case 'resigned': {
          this.stopClocks();
          this.gameOver = true;
          const loser = data.player === 'white' ? 'Blancas' : 'Negras';
          this.showGameOver(`Victoria — ${loser} se rindió`);
          break;
        }
        case 'chat':
          this._appendChatMessage(data.from, data.text);
          break;
        default:
          break;
      }
    }

    // ─── Move Execution ──────────────────────────────────────────────────────

    /**
     * Handle a move made on the board UI.
     * @param {Object} moveData
     */
    async onMove(moveData) {
      try {
        if (this.gameOver) return;

        // If browsing history, jump back to live position first
        if (this.historyIndex !== this._snapshots.length - 1) {
          this.navigate('end');
          return;
        }

        const isOnline = Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
        if ((this.isVsComputer || isOnline) && this.engine.currentTurn !== this.playerColor) {
          return;
        }

        const { fromFile, fromRank, toFile, toRank, promotion } = moveData;
        await this.boardUI.animateMove({ file: fromFile, rank: fromRank }, { file: toFile, rank: toRank });

        const move = this.engine.makeMove(fromFile, fromRank, toFile, toRank, promotion);
        if (!move) return;

        this._afterMove(move);

        if (isOnline) {
          this.ws.send(JSON.stringify({ type: 'move', move: move.uci }));
        }

        if (this.isVsComputer && !this.gameOver && this.engine.currentTurn !== this.playerColor) {
          this._setStatus('IA pensando…');
          setTimeout(() => this._makeComputerMove(), 280);
        }
      } catch (err) {
        console.error('GameController.onMove error:', err);
      }
    }

    /**
     * Process an incoming move from WebSocket or AI.
     * Accepts { from, to, promotion } or { uci }.
     * @param {Object} moveData
     */
    receiveMove(moveData) {
      try {
        if (this.gameOver) return;
        let ff, fr, tf, tr, promo;
        if (moveData.uci) {
          const uci = moveData.uci;
          ff = uci.charCodeAt(0) - 97;
          fr = parseInt(uci[1], 10) - 1;
          tf = uci.charCodeAt(2) - 97;
          tr = parseInt(uci[3], 10) - 1;
          promo = uci[4] || null;
        } else if (moveData.from && moveData.to) {
          ff = moveData.from.file;
          fr = moveData.from.rank;
          tf = moveData.to.file;
          tr = moveData.to.rank;
          promo = moveData.promotion || null;
        } else {
          return;
        }
        const move = this.engine.makeMove(ff, fr, tf, tr, promo);
        if (move) this._afterMove(move);
      } catch (err) {
        console.error('receiveMove error:', err);
      }
    }

    /** @private */
    _afterMove(move) {
      this._snapshots.push({
        fen: move.fen,
        from: move.from,
        to: move.to,
        san: move.san,
        uci: move.uci,
        captured: move.captured
      });
      this.historyIndex = this._snapshots.length - 1;

      this.boardUI.clearSelection();
      this.boardUI.renderPieces();
      this.boardUI.highlightLastMove(move.from, move.to);

      if (this.engine.isInCheck(this.engine.currentTurn)) {
        this.boardUI.highlightCheck();
        this.playSound('check');
      } else if (move.captured) {
        this.playSound('capture');
      } else {
        this.playSound('move');
      }

      this.updateMoveList(move);
      this._updateCapturedPieces();
      this.switchClock();

      if (this.engine.isCheckmate()) {
        const winner = this.engine.currentTurn === 'w' ? 'Negras ganan' : 'Blancas ganan';
        const resultStr = `${winner} por jaque mate`;
        this._finishGame(resultStr, this.engine.currentTurn === 'w' ? '0-1' : '1-0');
      } else if (this.engine.isStalemate()) {
        this._finishGame('Tablas por ahogado', '1/2-1/2');
      } else if (this.engine.isDraw()) {
        this._finishGame('Tablas', '1/2-1/2');
      } else {
        const turnName = this.engine.currentTurn === 'w' ? 'Blancas' : 'Negras';
        this._setStatus(`Turno de las ${turnName}`);
      }
    }

    /** @private */
    _finishGame(resultText, pgnResult) {
      this.stopClocks();
      this.gameOver = true;
      this.playSound('game-end');
      this.saveToServer(this.engine.getPgn(), pgnResult);
      this.showGameOver(resultText, 90, 88);
    }

    // ─── AI Opponent (Levels 1–10) ───────────────────────────────────────────

    /** @private */
    _makeComputerMove() {
      if (this.gameOver) return;
      const aiColor = this.engine.currentTurn;
      const legalMoves = this._getAllLegalMoves(this.engine);
      if (legalMoves.length === 0) return;

      let chosen;
      if (this.computerLevel <= 3) {
        chosen = legalMoves[Math.floor(Math.random() * legalMoves.length)];
      } else if (this.computerLevel <= 7) {
        chosen = this._findBestMoveMinimax(2, aiColor, false);
      } else {
        chosen = this._findBestMoveMinimax(3, aiColor, true);
      }

      if (chosen) {
        const move = this.engine.makeMove(chosen.ff, chosen.fr, chosen.tf, chosen.tr, chosen.promo || 'q');
        if (move) this._afterMove(move);
      }
    }

    /** @private */
    _getAllLegalMoves(eng) {
      const moves = [];
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = eng.board[r][f];
          if (p && p.color === eng.currentTurn) {
            for (const to of eng.getLegalMoves(f, r)) {
              const promo = (p.type === 'p' && (to.rank === 7 || to.rank === 0)) ? 'q' : null;
              const cap = eng.board[to.rank][to.file];
              moves.push({ ff: f, fr: r, tf: to.file, tr: to.rank, promo, scoreHint: cap ? PIECE_VALUES[cap.type] : 0 });
            }
          }
        }
      }
      // Order captures first for faster alpha-beta pruning
      moves.sort((a, b) => b.scoreHint - a.scoreHint);
      return moves;
    }

    /** @private */
    _findBestMoveMinimax(depth, aiColor, useAlphaBeta) {
      const moves = this._getAllLegalMoves(this.engine);
      let bestMove = moves[0];
      let bestVal = -Infinity;
      let alpha = -Infinity;
      const beta = Infinity;

      for (const mv of moves) {
        this.engine.makeMove(mv.ff, mv.fr, mv.tf, mv.tr, mv.promo);
        const val = useAlphaBeta
          ? this._alphaBeta(depth - 1, alpha, beta, false, aiColor)
          : this._minimax(depth - 1, false, aiColor);
        this.engine.undoMove();

        if (val > bestVal) {
          bestVal = val;
          bestMove = mv;
        }
        if (useAlphaBeta) alpha = Math.max(alpha, bestVal);
      }
      return bestMove;
    }

    /** @private */
    _minimax(depth, maximizing, aiColor) {
      if (depth === 0 || this.engine.isCheckmate() || this.engine.isStalemate()) {
        return this._evaluateMaterial(aiColor);
      }
      const moves = this._getAllLegalMoves(this.engine);
      if (moves.length === 0) return this._evaluateMaterial(aiColor);

      if (maximizing) {
        let maxEval = -Infinity;
        for (const mv of moves) {
          this.engine.makeMove(mv.ff, mv.fr, mv.tf, mv.tr, mv.promo);
          maxEval = Math.max(maxEval, this._minimax(depth - 1, false, aiColor));
          this.engine.undoMove();
        }
        return maxEval;
      } else {
        let minEval = Infinity;
        for (const mv of moves) {
          this.engine.makeMove(mv.ff, mv.fr, mv.tf, mv.tr, mv.promo);
          minEval = Math.min(minEval, this._minimax(depth - 1, true, aiColor));
          this.engine.undoMove();
        }
        return minEval;
      }
    }

    /** @private */
    _alphaBeta(depth, alpha, beta, maximizing, aiColor) {
      if (depth === 0 || this.engine.isCheckmate() || this.engine.isStalemate()) {
        return this._evaluateMaterial(aiColor);
      }
      const moves = this._getAllLegalMoves(this.engine);
      if (moves.length === 0) return this._evaluateMaterial(aiColor);

      if (maximizing) {
        let val = -Infinity;
        for (const mv of moves) {
          this.engine.makeMove(mv.ff, mv.fr, mv.tf, mv.tr, mv.promo);
          val = Math.max(val, this._alphaBeta(depth - 1, alpha, beta, false, aiColor));
          this.engine.undoMove();
          alpha = Math.max(alpha, val);
          if (alpha >= beta) break;
        }
        return val;
      } else {
        let val = Infinity;
        for (const mv of moves) {
          this.engine.makeMove(mv.ff, mv.fr, mv.tf, mv.tr, mv.promo);
          val = Math.min(val, this._alphaBeta(depth - 1, alpha, beta, true, aiColor));
          this.engine.undoMove();
          beta = Math.min(beta, val);
          if (alpha >= beta) break;
        }
        return val;
      }
    }

    /** @private — material + center control evaluation from aiColor perspective */
    _evaluateMaterial(aiColor) {
      if (this.engine.isCheckmate()) {
        return this.engine.currentTurn === aiColor ? -9999 : 9999;
      }
      if (this.engine.isStalemate()) return 0;

      let score = 0;
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = this.engine.board[r][f];
          if (!p) continue;
          const val = PIECE_VALUES[p.type] || 0;
          const center = (3.5 - Math.abs(3.5 - f)) * 0.05 + (3.5 - Math.abs(3.5 - r)) * 0.05;
          score += p.color === aiColor ? (val + center) : -(val + center);
        }
      }
      return score;
    }

    // ─── Clocks ──────────────────────────────────────────────────────────────

    /** Start countdown clocks */
    startClocks() {
      this.stopClocks();
      this._clockRunning = true;
      this._activeClock = this.engine.currentTurn;
      this._updateClockDisplay();
      this._clockInterval = setInterval(() => {
        if (!this._clockRunning || this.gameOver) return;
        this.clocks[this._activeClock] = Math.max(0, this.clocks[this._activeClock] - 1);
        this._updateClockDisplay();
        if (this.clocks[this._activeClock] <= 0) {
          this.onTimeUp(this._activeClock);
        }
      }, 1000);
    }

    /** Stop countdown clocks */
    stopClocks() {
      this._clockRunning = false;
      if (this._clockInterval) {
        clearInterval(this._clockInterval);
        this._clockInterval = null;
      }
    }

    /** Alternate active clock and apply increment */
    switchClock() {
      if (this._increment) {
        this.clocks[this._activeClock] += this._increment;
      }
      this._activeClock = this.engine.currentTurn;
      this._updateClockDisplay();
    }

    /**
     * Handle clock expiration.
     * @param {'w'|'b'|'white'|'black'} color
     */
    onTimeUp(color) {
      const c = normalizeColor(color);
      const winner = c === 'w' ? 'Negras ganan por tiempo' : 'Blancas ganan por tiempo';
      this._finishGame(winner, c === 'w' ? '0-1' : '1-0');
    }

    /** @private */
    _updateClockDisplay() {
      const fmt = secs => {
        const m = Math.floor(secs / 60).toString().padStart(2, '0');
        const s = (secs % 60).toString().padStart(2, '0');
        return `${m}:${s}`;
      };

      if (this._whiteClockEl) {
        this._whiteClockEl.textContent = fmt(this.clocks.w);
        this._whiteClockEl.classList.toggle('active', this._clockRunning && this._activeClock === 'w');
        this._whiteClockEl.classList.toggle('low-time', this.clocks.w <= 20);
      }
      if (this._blackClockEl) {
        this._blackClockEl.textContent = fmt(this.clocks.b);
        this._blackClockEl.classList.toggle('active', this._clockRunning && this._activeClock === 'b');
        this._blackClockEl.classList.toggle('low-time', this.clocks.b <= 20);
      }
    }

    // ─── Move List & Captured Pieces ─────────────────────────────────────────

    /**
     * Append a move to the PGN move list panel.
     * @param {Object} move
     */
    updateMoveList(move) {
      if (!this._moveListEl) return;
      const idx = this._snapshots.length - 1;
      const moveNum = Math.floor(idx / 2) + 1;
      const isWhite = idx % 2 === 0;

      if (isWhite) {
        const row = document.createElement('div');
        row.className = 'move-list-row';
        row.id = `move-row-${moveNum}`;
        row.style.cssText = 'display:grid;grid-template-columns:32px 1fr 1fr;gap:4px;padding:2px 4px;';

        const numEl = document.createElement('span');
        numEl.className = 'move-num';
        numEl.textContent = `${moveNum}.`;

        const wEl = document.createElement('span');
        wEl.className = 'move-item move-cell';
        wEl.textContent = move.san;
        wEl.dataset.index = String(idx);
        wEl.onclick = () => this._jumpToMove(idx);

        const placeholder = document.createElement('span');
        row.append(numEl, wEl, placeholder);
        this._moveListEl.appendChild(row);
      } else {
        const row = document.getElementById(`move-row-${moveNum}`);
        if (row) {
          const bEl = document.createElement('span');
          bEl.className = 'move-item move-cell';
          bEl.textContent = move.san;
          bEl.dataset.index = String(idx);
          bEl.onclick = () => this._jumpToMove(idx);
          row.children[2].replaceWith(bEl);
        }
      }

      this._moveListEl.scrollTop = this._moveListEl.scrollHeight;
      this._highlightCurrentMove();
    }

    /** @private */
    _highlightCurrentMove() {
      if (!this._moveListEl) return;
      this._moveListEl.querySelectorAll('.move-item').forEach(el => {
        const active = parseInt(el.dataset.index, 10) === this.historyIndex;
        el.classList.toggle('current', active);
        el.classList.toggle('active', active);
      });
    }

    /** @private */
    _updateCapturedPieces() {
      const byWhite = [];
      const byBlack = [];
      for (const snap of this._snapshots) {
        if (!snap.captured) continue;
        const symbol = PIECE_UNICODE[normalizeColor(snap.captured.color) + snap.captured.type] || '';
        if (normalizeColor(snap.captured.color) === 'b') byWhite.push(symbol);
        else byBlack.push(symbol);
      }
      if (this._capturedWhiteEl) this._capturedWhiteEl.textContent = byWhite.join(' ');
      if (this._capturedBlackEl) this._capturedBlackEl.textContent = byBlack.join(' ');
    }

    // ─── History Navigation ──────────────────────────────────────────────────

    /**
     * Step through move history ('start' | 'prev' | 'next' | 'end').
     * @param {'start'|'prev'|'next'|'end'} direction
     */
    navigate(direction) {
      const last = this._snapshots.length - 1;
      if (direction === 'start') this.historyIndex = -1;
      else if (direction === 'prev') this.historyIndex = Math.max(-1, this.historyIndex - 1);
      else if (direction === 'next') this.historyIndex = Math.min(last, this.historyIndex + 1);
      else if (direction === 'end') this.historyIndex = last;
      this._renderHistorySnapshot();
    }

    /** Alias for navigate() */
    navigateHistory(direction) {
      this.navigate(direction);
    }

    /** @private */
    _jumpToMove(idx) {
      this.historyIndex = idx;
      this._renderHistorySnapshot();
    }

    /** @private */
    _renderHistorySnapshot() {
      const savedHistory = [...this.engine.moveHistory];
      if (this.historyIndex < 0) {
        this.engine.fromFen(this._initialFen);
        this.boardUI.renderPieces();
        this.boardUI.clearHighlights();
      } else {
        const snap = this._snapshots[this.historyIndex];
        if (snap) {
          this.engine.fromFen(snap.fen);
          this.boardUI.renderPieces();
          this.boardUI.highlightLastMove(snap.from, snap.to);
          if (this.engine.isInCheck(this.engine.currentTurn)) {
            this.boardUI.highlightCheck();
          }
        }
      }
      this.engine.moveHistory = savedHistory;
      this._highlightCurrentMove();
    }

    // ─── Controls, Sound & Server Save ───────────────────────────────────────

    /** Play sound effect */
    playSound(type) {
      this.sound.play(type);
    }

    /** Resign the current game */
    resignGame() {
      if (this.gameOver) return;
      if (!confirm('¿Seguro que quieres rendirte?')) return;
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'resign' }));
      }
      const loser = this.engine.currentTurn === 'w' ? 'Blancas' : 'Negras';
      this._finishGame(`${loser} se rindió`, this.engine.currentTurn === 'w' ? '0-1' : '1-0');
    }

    /** Offer a draw */
    offerDraw() {
      if (this.gameOver) return;
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'draw_offer' }));
        this._setStatus('Oferta de tablas enviada');
      } else if (confirm('¿Aceptar tablas de mutuo acuerdo?')) {
        this._finishGame('Tablas por acuerdo', '1/2-1/2');
      }
    }

    /** Flip board orientation */
    flipBoard() {
      this.boardUI.flip();
    }

    /**
     * Save finished game to backend REST API (/api/games).
     * @param {string} pgn
     * @param {string} result
     */
    async saveToServer(pgn, result) {
      try {
        const token = global.localStorage?.getItem('chess_token');
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        await fetch('/api/games', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            pgn,
            result,
            time_control: `${Math.round(this.clocks.w / 60)}+${this._increment}`,
            color: this.playerColor === 'w' ? 'white' : 'black'
          })
        });
      } catch {
        // Ignore when offline / static preview
      }
    }

    /**
     * Show game over modal.
     * @param {string} result
     * @param {number|null} [whiteAcc=null]
     * @param {number|null} [blackAcc=null]
     */
    showGameOver(result, whiteAcc = null, blackAcc = null) {
      const existingModal =
        document.getElementById('game-over-modal') ||
        document.getElementById('gameOverModal') ||
        document.querySelector('.game-over-modal');

      if (existingModal) {
        const titleEl = existingModal.querySelector('#modalTitle, h2, .modal-title');
        if (titleEl) titleEl.textContent = result;
        const accW = existingModal.querySelector('#accWhite, .acc-white');
        const accB = existingModal.querySelector('#accBlack, .acc-black');
        if (accW && whiteAcc != null) accW.textContent = `${whiteAcc}%`;
        if (accB && blackAcc != null) accB.textContent = `${blackAcc}%`;
        existingModal.hidden = false;
        existingModal.style.display = 'flex';
        existingModal.classList.add('open');
        return;
      }

      const modal = document.createElement('div');
      modal.className = 'game-over-modal';
      modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);display:flex;align-items:center;justify-content:center;z-index:9999;';
      modal.innerHTML = `
        <div class="modal-card" style="background:#262421;border:1px solid #4B4847;border-radius:12px;padding:36px;max-width:440px;width:90%;text-align:center;color:#fff;">
          <div style="font-size:2.5rem;margin-bottom:10px;">🏆</div>
          <h2 style="margin:0 0 10px;color:#F5C842;">${result}</h2>
          ${whiteAcc != null ? `<p style="color:#b9b9b9;margin-bottom:20px;">Precisión: Blancas ${whiteAcc}% · Negras ${blackAcc ?? whiteAcc}%</p>` : ''}
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            <button type="button" onclick="window.location.href='analysis.html'" style="background:#1f96db;color:#fff;border:none;padding:10px 20px;border-radius:8px;cursor:pointer;font-weight:700;">📊 Analizar</button>
            <button type="button" onclick="window.location.reload()" style="background:#81B64C;color:#fff;border:none;padding:10px 20px;border-radius:8px;cursor:pointer;font-weight:700;">♟ Nueva partida</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
    }

    /** @private */
    _bindControls() {
      global.resignGame = () => this.resignGame();
      global.offerDraw = () => this.offerDraw();
      global.flipBoard = () => this.flipBoard();
      global.navMove = dir => this.navigate(dir);

      const bind = (ids, fn) => {
        for (const id of ids) {
          const el = document.getElementById(id);
          if (el) el.onclick = fn;
        }
      };
      bind(['btn-start'], () => this.navigate('start'));
      bind(['btn-prev'], () => this.navigate('prev'));
      bind(['btn-next'], () => this.navigate('next'));
      bind(['btn-end'], () => this.navigate('end'));
      bind(['btn-flip'], () => this.flipBoard());
      bind(['btn-resign'], () => this.resignGame());
      bind(['btn-draw'], () => this.offerDraw());
    }

    /** @private */
    _appendChatMessage(user, text) {
      const box = document.getElementById('chat-box') || document.getElementById('chatMessages');
      if (!box) return;
      const div = document.createElement('div');
      div.className = 'chat-msg';
      const uSpan = document.createElement('span');
      uSpan.className = 'msg-user';
      uSpan.textContent = `${user}: `;
      const tSpan = document.createElement('span');
      tSpan.className = 'msg-text';
      tSpan.textContent = text;
      div.append(uSpan, tSpan);
      box.appendChild(div);
      box.scrollTop = box.scrollHeight;
    }

    /** @private */
    _resolveId(preferred, candidates) {
      if (preferred && document.getElementById(preferred)) return preferred;
      return candidates.find(id => document.getElementById(id)) || null;
    }

    /** @private */
    _resolveEl(preferred, candidates) {
      const id = this._resolveId(preferred, candidates);
      return id ? document.getElementById(id) : null;
    }

    /** @private */
    _setStatus(msg) {
      if (this._statusEl) this._statusEl.textContent = msg;
    }
  }

  global.GameController = GameController;

  document.addEventListener('DOMContentLoaded', () => {
    try {
      const hasBoard = document.getElementById('chess-board') ||
                       document.getElementById('board-container') ||
                       document.getElementById('chessBoard');
      if (!hasBoard || document.getElementById('pgn-input') || document.getElementById('puzzle-info')) {
        return;
      }

      const params = new URLSearchParams(global.location.search);
      const timeMin = parseFloat(params.get('time')) || 10;
      const vs = params.get('vs') || 'human';
      const level = parseInt(params.get('level') || '5', 10);
      const color = params.get('color') || 'white';
      const gameId = params.get('gameId');

      const controller = new GameController();
      global.game = controller;
      global.gameController = controller;

      if (gameId) {
        controller.connectWebSocket(gameId, color);
        controller.startClocks();
      } else if (vs === 'computer') {
        controller.setupVsComputer(level, color, { minutes: timeMin, increment: 0 });
      } else {
        controller.setupLocalGame({ minutes: timeMin, increment: 0 });
      }
    } catch (err) {
      console.error('GameController auto-init error:', err);
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);
