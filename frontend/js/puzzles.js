/**
 * puzzles.js — Puzzle Controller for puzzles.html
 * Handles fetching puzzles from /api/puzzles/random (with local fallback),
 * UCI validation, computer responses, hints, animated solutions, streaks,
 * stats, and timed Puzzle Rush mode.
 * Exposes window.PuzzleController.
 */
(function (global) {
  'use strict';

  const LOCAL_PUZZLES = [
    {
      id: 'local-1',
      fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
      moves: ['h5f7'],
      rating: 800,
      themes: ['Mate en 1', 'Mate del pastor'],
      source: 'ChessDiamond Local'
    },
    {
      id: 'local-2',
      fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1',
      moves: ['e1e8'],
      rating: 750,
      themes: ['Mate en 1', 'Pasillo'],
      source: 'ChessDiamond Local'
    },
    {
      id: 'local-3',
      fen: 'r5k1/5ppp/8/8/8/8/5PPP/1R4K1 w - - 0 1',
      moves: ['b1b8', 'a8b8'],
      rating: 950,
      themes: ['Pasillo', 'Táctica'],
      source: 'ChessDiamond Local'
    },
    {
      id: 'local-4',
      fen: 'r1bqkb1r/pppp1ppp/2n2n2/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 4',
      moves: ['b5c6', 'd7c6'],
      rating: 1100,
      themes: ['Clavada', 'Apertura'],
      source: 'ChessDiamond Local'
    },
    {
      id: 'local-5',
      fen: '8/P7/8/8/8/8/8/k1K5 w - - 0 1',
      moves: ['a7a8q', 'a1b1'],
      rating: 1000,
      themes: ['Coronación', 'Final'],
      source: 'ChessDiamond Local'
    },
    {
      id: 'local-6',
      fen: 'r2qk2r/ppp2ppp/2n1pn2/3p4/1b1P4/2NBP3/PPP2PPP/R1BQK2R w KQkq - 0 7',
      moves: ['c3b5', 'd8b6'],
      rating: 1300,
      themes: ['Desviación', 'Táctica'],
      source: 'ChessDiamond Local'
    },
    {
      id: 'local-7',
      fen: 'r1bqkb1r/pppp1ppp/2n5/4p3/2BpP3/5N2/PPP2PPP/RNBQK2R w KQkq - 0 5',
      moves: ['f3d4', 'c6d4'],
      rating: 1200,
      themes: ['Ataque descubierto', 'Centro'],
      source: 'ChessDiamond Local'
    },
    {
      id: 'local-8',
      fen: '2r3k1/5ppp/8/8/8/8/5PPP/2R3K1 w - - 0 1',
      moves: ['c1c8'],
      rating: 900,
      themes: ['Pasillo', 'Mate en 1'],
      source: 'ChessDiamond Local'
    }
  ];

  class PuzzleController {
    /**
     * @param {Object} [options]
     * @param {string} [options.boardContainerId]
     * @param {string} [options.apiBase='']
     */
    constructor(options = {}) {
      const Engine = global.ChessEngine;
      const Board = global.BoardUI;
      if (!Engine || !Board) {
        throw new Error('ChessEngine and BoardUI must be loaded before puzzles.js');
      }

      this.engine = new Engine();
      this.apiBase = options.apiBase ?? '';

      const containerId = this._resolveId(options.boardContainerId, [
        'chess-board', 'board-container', 'puzzleBoard'
      ]);
      if (!containerId) throw new Error('Puzzle board container not found');

      this.boardUI = new Board(containerId, this.engine, {
        orientation: 'w',
        showCoords: true,
        showLegalMoves: true,
        draggable: true,
        onMove: (ff, fr, tf, tr, promo) => this.onPlayerMove({ file: ff, rank: fr }, { file: tf, rank: tr }, promo)
      });

      this.currentPuzzle = null;
      this.solutionMoves = [];
      this.currentMoveIdx = 0;
      this.puzzleSolved = false;
      this.failedAttempt = false;
      this._localIdx = 0;
      this._timers = [];

      this.stats = this._loadStats();
      this.rushActive = false;
      this.rushTimeLeft = 0;
      this.rushScore = 0;
      this._rushInterval = null;

      this._bindControls();
      this.updateStats();
      this.nextPuzzle();
    }

    // ─── Load Puzzle ─────────────────────────────────────────────────────────

    /**
     * Load a puzzle object into engine & board, orienting to side-to-move.
     * @param {Object} puzzle
     */
    loadPuzzle(puzzle) {
      try {
        this._clearTimers();
        this.currentPuzzle = puzzle;
        this.engine.fromFen(puzzle.fen);
        this.solutionMoves = (puzzle.moves || []).map(m => String(m).replace('-', '').trim().toLowerCase());
        this.currentMoveIdx = 0;
        this.puzzleSolved = false;
        this.failedAttempt = false;

        const sideToMove = this.engine.currentTurn; // 'w' or 'b'
        this.boardUI.options.orientation = sideToMove;
        this.boardUI.render();
        this.boardUI.clearHighlights();

        this._updatePuzzleInfoUI(puzzle, sideToMove);
        this._setFeedback('idle', 'Haz tu movimiento...');
      } catch (err) {
        console.error('PuzzleController.loadPuzzle error:', err);
        this._setFeedback('wrong', 'Error al cargar el puzzle.');
      }
    }

    // ─── Player Move ─────────────────────────────────────────────────────────

    /**
     * Validate player's move against solutionMoves[currentMoveIdx].
     * @param {{file: number, rank: number}} from
     * @param {{file: number, rank: number}} to
     * @param {string|null} [promo=null]
     */
    onPlayerMove(from, to, promo = null) {
      try {
        if (this.puzzleSolved || !this.currentPuzzle) return;

        const uci = this._coordsToUci(from.file, from.rank, to.file, to.rank, promo);
        const expected = this.solutionMoves[this.currentMoveIdx];
        if (!expected) return;

        const prevFen = this.engine.toFen();
        const move = this.engine.makeMove(from.file, from.rank, to.file, to.rank, promo);
        if (!move) return;

        if (this._movesMatch(uci, expected)) {
          this.boardUI.renderPieces();
          this.boardUI.highlightLastMove(move.from, move.to);
          this._flashSquare(to.file, to.rank, 'correct-flash');
          this.currentMoveIdx++;

          if (this.currentMoveIdx >= this.solutionMoves.length) {
            this._completePuzzle();
          } else {
            this._setFeedback('correct', '✅ ¡Correcto! Continúa...');
            const t = setTimeout(() => this._playComputerReply(), 420);
            this._timers.push(t);
          }
        } else {
          this.engine.fromFen(prevFen);
          this.boardUI.renderPieces();
          this._flashSquare(to.file, to.rank, 'wrong-flash');
          this._setFeedback('wrong', '❌ Incorrecto, inténtalo de nuevo.');

          if (!this.failedAttempt) {
            this.failedAttempt = true;
            this.updateStreak(false);
          }
        }
      } catch (err) {
        console.error('PuzzleController.onPlayerMove error:', err);
      }
    }

    /** Alias matching original brief method name */
    onMove(move) {
      if (move.from && move.to) {
        this.onPlayerMove(move.from, move.to, move.promotion || null);
      } else {
        this.onPlayerMove({ file: move.ff, rank: move.fr }, { file: move.tf, rank: move.tr }, move.promo || null);
      }
    }

    /** @private */
    _playComputerReply() {
      if (this.currentMoveIdx >= this.solutionMoves.length) return;
      const uci = this.solutionMoves[this.currentMoveIdx];
      const parsed = this._uciToCoords(uci);
      if (!parsed) return;

      const move = this.engine.makeMove(parsed.ff, parsed.fr, parsed.tf, parsed.tr, parsed.promo);
      if (move) {
        this.boardUI.renderPieces();
        this.boardUI.highlightLastMove(move.from, move.to);
        if (this.engine.isInCheck(this.engine.currentTurn)) this.boardUI.highlightCheck();
      }
      this.currentMoveIdx++;

      if (this.currentMoveIdx >= this.solutionMoves.length) {
        this._completePuzzle();
      } else {
        this._setFeedback('idle', 'Tu turno — encuentra la continuación.');
      }
    }

    /** @private */
    _completePuzzle() {
      this.puzzleSolved = true;
      this._setFeedback('correct', '🎉 ¡Puzzle resuelto!');

      if (!this.failedAttempt) {
        this.updateStreak(true);
      } else {
        this.stats.solvedToday++;
        this._saveStats();
        this.updateStats();
      }

      if (this.rushActive) {
        this.rushScore++;
        this._updateRushUI();
        const t = setTimeout(() => this.nextPuzzle(), 500);
        this._timers.push(t);
      }
    }

    // ─── Hints, Solution & Next ──────────────────────────────────────────────

    /** Pulse/highlight the origin square of the expected solution move */
    showHint() {
      try {
        if (this.puzzleSolved || !this.solutionMoves[this.currentMoveIdx]) return;
        const parsed = this._uciToCoords(this.solutionMoves[this.currentMoveIdx]);
        if (!parsed) return;
        const sq = this.boardUI._squares?.[`${parsed.ff},${parsed.fr}`];
        if (sq) {
          sq.classList.add('hint');
          sq.style.boxShadow = 'inset 0 0 0 4px #1f96db';
          setTimeout(() => {
            sq.classList.remove('hint');
            sq.style.boxShadow = '';
          }, 1800);
        }
        this._setFeedback('idle', '💡 Pista: mueve la pieza resaltada.');
      } catch (err) {
        console.error('showHint error:', err);
      }
    }

    /** Animate all remaining solution moves every 800ms */
    showSolution() {
      try {
        if (!this.currentPuzzle) return;
        this._clearTimers();
        this.puzzleSolved = true;
        this._setFeedback('idle', `Solución: ${this.solutionMoves.join(' → ')}`);

        const remaining = this.solutionMoves.slice(this.currentMoveIdx);
        remaining.forEach((uci, idx) => {
          const t = setTimeout(async () => {
            const parsed = this._uciToCoords(uci);
            if (!parsed) return;
            await this.boardUI.animateMove({ file: parsed.ff, rank: parsed.fr }, { file: parsed.tf, rank: parsed.tr });
            const move = this.engine.makeMove(parsed.ff, parsed.fr, parsed.tf, parsed.tr, parsed.promo);
            if (move) {
              this.boardUI.renderPieces();
              this.boardUI.highlightLastMove(move.from, move.to);
              this.boardUI.drawArrow(move.from, move.to, 'rgba(31,150,219,0.85)');
            }
            this.currentMoveIdx++;
          }, (idx + 1) * 800);
          this._timers.push(t);
        });
      } catch (err) {
        console.error('showSolution error:', err);
      }
    }

    /**
     * Fetch next puzzle from GET /api/puzzles/random, falling back to LOCAL_PUZZLES.
     * @param {string|null} [theme=null]
     */
    async nextPuzzle(theme = null) {
      const prevId = this.currentPuzzle ? this.currentPuzzle.id : null;
      try {
        const query = theme ? `?theme=${encodeURIComponent(theme)}` : '';
        for (let attempt = 0; attempt < 3; attempt++) {
          const res = await fetch(`${this.apiBase}/api/puzzles/random${query}`);
          if (res.ok) {
            const data = await res.json();
            if (data && data.fen && Array.isArray(data.moves) && data.moves.length > 0) {
              if (data.id !== prevId || attempt === 2) {
                this.loadPuzzle(data);
                return;
              }
            }
          }
        }
      } catch {
        // Offline / API unavailable — use fallback
      }

      let puzzle = LOCAL_PUZZLES[this._localIdx % LOCAL_PUZZLES.length];
      this._localIdx++;
      if (puzzle.id === prevId && LOCAL_PUZZLES.length > 1) {
        puzzle = LOCAL_PUZZLES[this._localIdx % LOCAL_PUZZLES.length];
        this._localIdx++;
      }
      this.loadPuzzle(puzzle);
    }

    // ─── Streak & Stats ──────────────────────────────────────────────────────

    /**
     * Update streak counter and rating.
     * @param {boolean} won
     */
    updateStreak(won) {
      this.stats.attempts++;
      if (won) {
        this.stats.streak++;
        this.stats.correctCount++;
        this.stats.solvedToday++;
        this.stats.weekSolved++;
        this.stats.rating += 12;
        if (this.stats.streak > this.stats.maxStreak) {
          this.stats.maxStreak = this.stats.streak;
        }
      } else {
        this.stats.streak = 0;
        this.stats.rating = Math.max(400, this.stats.rating - 10);
      }
      this._saveStats();
      this.updateStats();

      const streakBadge = document.getElementById('streak-counter') || document.getElementById('streakCount');
      if (streakBadge) {
        streakBadge.style.transform = 'scale(1.25)';
        setTimeout(() => { streakBadge.style.transform = ''; }, 250);
      }
    }

    /** Sync stats to DOM */
    updateStats() {
      const streakCounter = document.getElementById('streak-counter');
      if (streakCounter) streakCounter.textContent = `🔥 ${this.stats.streak}`;

      const set = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(val);
      };
      set('streakCount', this.stats.streak);
      set('solvedToday', this.stats.solvedToday);
      set('maxStreak', this.stats.maxStreak);
      set('weekSolved', this.stats.weekSolved);
      set('myPuzzleRating', this.stats.rating);

      const acc = this.stats.attempts > 0
        ? Math.round((this.stats.correctCount / this.stats.attempts) * 100)
        : 100;
      set('accuracy', `${acc}%`);
      set('dailyProgress', `${this.stats.solvedToday} / 20`);
    }

    // ─── Puzzle Rush ─────────────────────────────────────────────────────────

    /**
     * Start timed Puzzle Rush mode.
     * @param {number} [durationSeconds=180]
     */
    puzzleRush(durationSeconds = 180) {
      try {
        this.stopPuzzleRush();
        this.rushActive = true;
        this.rushTimeLeft = durationSeconds;
        this.rushScore = 0;
        this._updateRushUI();
        this._setFeedback('idle', `⚡ Puzzle Rush (${durationSeconds}s) — ¡Empieza!`);
        this.nextPuzzle();

        this._rushInterval = setInterval(() => {
          this.rushTimeLeft--;
          this._updateRushUI();
          if (this.rushTimeLeft <= 0) {
            this.stopPuzzleRush();
            this._setFeedback('correct', `⏱️ ¡Tiempo! Puntuación Puzzle Rush: ${this.rushScore}`);
          }
        }, 1000);
      } catch (err) {
        console.error('puzzleRush error:', err);
      }
    }

    /** Alias for puzzleRush */
    puzzleRushMode(durationSeconds = 180) {
      this.puzzleRush(durationSeconds);
    }

    /** Stop active Puzzle Rush timer */
    stopPuzzleRush() {
      this.rushActive = false;
      if (this._rushInterval) {
        clearInterval(this._rushInterval);
        this._rushInterval = null;
      }
    }

    /** @private */
    _updateRushUI() {
      const timerEl = document.getElementById('rushTimer') || document.getElementById('rush-timer');
      const scoreEl = document.getElementById('rushScore') || document.getElementById('rush-score');
      if (timerEl) {
        const m = Math.floor(this.rushTimeLeft / 60).toString().padStart(2, '0');
        const s = (this.rushTimeLeft % 60).toString().padStart(2, '0');
        timerEl.textContent = `${m}:${s}`;
      }
      if (scoreEl) scoreEl.textContent = String(this.rushScore);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    /** @private */
    _updatePuzzleInfoUI(puzzle, sideToMove) {
      const infoEl = document.getElementById('puzzle-info');
      if (infoEl) {
        const themes = Array.isArray(puzzle.themes)
          ? puzzle.themes.join(', ')
          : String(puzzle.themes || '');
        infoEl.innerHTML = `
          <div><strong>Rating:</strong> ${puzzle.rating || 1500}</div>
          <div><strong>Temas:</strong> ${themes || 'Táctica'}</div>
          <div><strong>Turno:</strong> ${sideToMove === 'w' ? 'Blancas' : 'Negras'}</div>
        `;
      }

      const ratingEl = document.getElementById('puzzleRating');
      if (ratingEl && puzzle.rating) ratingEl.textContent = String(puzzle.rating);

      const tagsEl = document.getElementById('themeTags');
      if (tagsEl && puzzle.themes) {
        const list = Array.isArray(puzzle.themes) ? puzzle.themes : String(puzzle.themes).split(/[\s,]+/);
        tagsEl.innerHTML = list.filter(Boolean).map(t => `<span class="tag">${t.replace(/_/g, ' ')}</span>`).join('');
      }

      const srcEl = document.getElementById('puzzleSource');
      if (srcEl && puzzle.source) srcEl.textContent = puzzle.source;

      const dotEl = document.getElementById('turnDot');
      if (dotEl) dotEl.className = `turn-dot ${sideToMove === 'w' ? 'white' : 'black'}`;

      const turnEl = document.getElementById('turnText');
      if (turnEl) turnEl.textContent = `Turno de las ${sideToMove === 'w' ? 'blancas' : 'negras'} — Tu turno`;
    }

    /** @private */
    _setFeedback(type, msg) {
      const fb = document.getElementById('puzzle-feedback') || document.getElementById('feedbackBox');
      if (!fb) return;
      fb.hidden = false;
      fb.className = `feedback-box ${type}`;
      fb.textContent = msg;
    }

    /** @private */
    _flashSquare(file, rank, cls) {
      const sq = this.boardUI._squares?.[`${file},${rank}`];
      if (!sq) return;
      const prevBg = sq.style.backgroundColor;
      sq.classList.add(cls);
      sq.style.backgroundColor = cls === 'correct-flash'
        ? 'rgba(50, 200, 50, 0.65)'
        : 'rgba(217, 48, 37, 0.65)';
      setTimeout(() => {
        sq.classList.remove(cls);
        sq.style.backgroundColor = prevBg;
      }, 550);
    }

    /** @private */
    _bindControls() {
      global.showHint = () => this.showHint();
      global.showSolution = () => this.showSolution();
      global.nextPuzzle = () => this.nextPuzzle();
      global.startPuzzleRush = (sec = 180) => this.puzzleRush(sec);

      const bind = (ids, fn) => {
        for (const id of ids) {
          const el = document.getElementById(id);
          if (el) el.onclick = fn;
        }
      };
      bind(['btn-hint'], () => this.showHint());
      bind(['btn-solution'], () => this.showSolution());
      bind(['btn-next-puzzle'], () => this.nextPuzzle());
      bind(['btn-puzzle-rush', 'puzzle-rush-btn'], () => this.puzzleRush(180));
    }

    /** @private */
    _coordsToUci(ff, fr, tf, tr, promo = null) {
      return (
        String.fromCharCode(97 + ff) + (fr + 1) +
        String.fromCharCode(97 + tf) + (tr + 1) +
        (promo ? promo.toLowerCase() : '')
      );
    }

    /** @private */
    _uciToCoords(uci) {
      const clean = String(uci).replace('-', '').trim().toLowerCase();
      if (clean.length < 4) return null;
      return {
        ff: clean.charCodeAt(0) - 97,
        fr: parseInt(clean[1], 10) - 1,
        tf: clean.charCodeAt(2) - 97,
        tr: parseInt(clean[3], 10) - 1,
        promo: clean[4] || null
      };
    }

    /** @private */
    _movesMatch(a, b) {
      if (a === b) return true;
      if (a.length === 5 && b.length === 4 && a.startsWith(b)) return true;
      return false;
    }

    /** @private */
    _clearTimers() {
      this._timers.forEach(t => clearTimeout(t));
      this._timers = [];
    }

    /** @private */
    _resolveId(preferred, candidates) {
      if (preferred && document.getElementById(preferred)) return preferred;
      return candidates.find(id => document.getElementById(id)) || null;
    }

    /** @private */
    _loadStats() {
      const today = new Date().toISOString().slice(0, 10);
      const defaults = {
        date: today, streak: 0, maxStreak: 0, solvedToday: 0,
        weekSolved: 0, attempts: 0, correctCount: 0, rating: 1200
      };
      try {
        const raw = global.localStorage?.getItem('chessdiamond_puzzle_stats');
        if (!raw) return defaults;
        const parsed = JSON.parse(raw);
        if (parsed.date !== today) {
          parsed.date = today;
          parsed.solvedToday = 0;
        }
        return { ...defaults, ...parsed };
      } catch {
        return defaults;
      }
    }

    /** @private */
    _saveStats() {
      try {
        global.localStorage?.setItem('chessdiamond_puzzle_stats', JSON.stringify(this.stats));
      } catch {}
    }
  }

  global.PuzzleController = PuzzleController;

  document.addEventListener('DOMContentLoaded', () => {
    try {
      const isPuzzlePage = Boolean(
        document.getElementById('puzzleBoard') ||
        document.getElementById('puzzle-info') ||
        document.getElementById('streak-counter')
      );
      if (isPuzzlePage) {
        global.puzzleController = new PuzzleController();
      }
    } catch (err) {
      console.error('PuzzleController auto-init error:', err);
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);
