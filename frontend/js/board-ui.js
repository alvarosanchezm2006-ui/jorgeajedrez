/**
 * board-ui.js — Chess Board Rendering & Interaction
 * Depends only on chess-engine.js (window.ChessEngine).
 * Exposes window.BoardUI.
 */
(function (global) {
  'use strict';

  const PIECE_UNICODE = {
    // Use SOLID/FILLED glyphs (♟♞♝♜♛♚) for BOTH colors.
    // CSS color property then makes white pieces appear white and black pieces dark.
    // The outline/hollow glyphs (♙♘♗♖♕♔) are transparent inside and cause color bugs.
    wp: '♟', wn: '♞', wb: '♝', wr: '♜', wq: '♛', wk: '♚',
    bp: '♟', bn: '♞', bb: '♝', br: '♜', bq: '♛', bk: '♚'
  };

  function normalizeColor(c) {
    if (c === 'white' || c === 'w') return 'w';
    if (c === 'black' || c === 'b') return 'b';
    return 'w';
  }

  class BoardUI {
    /**
     * @param {string} containerId — ID of the board container element
     * @param {Object} engine — ChessEngine instance
     * @param {Object} [options]
     * @param {'white'|'black'|'w'|'b'} [options.orientation='w']
     * @param {boolean} [options.showCoords=true]
     * @param {boolean} [options.showLegalMoves=true]
     * @param {boolean} [options.draggable=true]
     * @param {Function|null} [options.onMove=null] — callback(fromFile, fromRank, toFile, toRank, promotion)
     */
    constructor(containerId, engine, options = {}) {
      this.container = typeof containerId === 'string'
        ? document.getElementById(containerId)
        : containerId;
      if (!this.container) throw new Error(`Board container #${containerId} not found`);

      this.engine = engine;
      this.options = {
        orientation: normalizeColor(options.orientation ?? 'w'),
        showCoords: options.showCoords ?? true,
        showLegalMoves: options.showLegalMoves ?? true,
        draggable: options.draggable ?? true,
        onMove: options.onMove ?? null
      };

      this.selectedSquare = null;
      this.legalMoveSquares = [];
      this.dragState = null;
      this._squares = {};
      this._pieces = {};
      this._boardEl = null;

      this._injectFallbackStyles();
      this.render();
      this._setupEventListeners();
    }

    // ─── Rendering ───────────────────────────────────────────────────────────

    /**
     * Draw 8x8 square grid (`id="sq-{file}-{rank}"`) with coordinate labels.
     */
    render() {
      try {
        this.container.innerHTML = '';

        // If container itself is already styled as .chess-board, render squares inside a wrapper or directly
        const useContainerDirectly = this.container.classList.contains('chess-board');
        const boardEl = useContainerDirectly ? this.container : document.createElement('div');
        if (!useContainerDirectly) {
          boardEl.className = 'chess-board';
          this.container.appendChild(boardEl);
        }

        boardEl.style.position = 'relative';
        boardEl.style.userSelect = 'none';
        this._boardEl = boardEl;
        this._squares = {};
        this._pieces = {};

        for (let visualRank = 7; visualRank >= 0; visualRank--) {
          for (let visualFile = 0; visualFile < 8; visualFile++) {
            const { file, rank } = this._visualToLogical(visualFile, visualRank);
            const isLight = (file + rank) % 2 !== 0;

            const sq = document.createElement('div');
            sq.id = `sq-${file}-${rank}`;
            sq.className = `square ${isLight ? 'light' : 'dark'}`;
            sq.dataset.file = String(file);
            sq.dataset.rank = String(rank);
            sq.dataset.square = String.fromCharCode(97 + file) + (rank + 1);

            if (this.options.showCoords) {
              if (visualFile === 0) {
                const rankLabel = document.createElement('span');
                rankLabel.className = 'coord-label coord-rank';
                rankLabel.textContent = String(rank + 1);
                rankLabel.style.cssText = 'position:absolute;top:2px;left:3px;font-size:11px;font-weight:700;pointer-events:none;z-index:2;';
                rankLabel.style.color = isLight ? '#739552' : '#EBECD0';
                sq.appendChild(rankLabel);
              }
              if (visualRank === 0) {
                const fileLabel = document.createElement('span');
                fileLabel.className = 'coord-label coord-file';
                fileLabel.textContent = String.fromCharCode(97 + file);
                fileLabel.style.cssText = 'position:absolute;bottom:2px;right:3px;font-size:11px;font-weight:700;pointer-events:none;z-index:2;';
                fileLabel.style.color = isLight ? '#739552' : '#EBECD0';
                sq.appendChild(fileLabel);
              }
            }

            boardEl.appendChild(sq);
            this._squares[`${file},${rank}`] = sq;
          }
        }

        this.renderPieces();
      } catch (err) {
        console.error('BoardUI.render error:', err);
      }
    }

    /**
     * Place Unicode pieces on squares from current engine state.
     */
    renderPieces() {
      try {
        Object.values(this._pieces).forEach(el => el.remove());
        this._pieces = {};

        for (let rank = 0; rank < 8; rank++) {
          for (let file = 0; file < 8; file++) {
            const piece = this.engine.board[rank][file];
            if (!piece) continue;
            const sq = this._squares[`${file},${rank}`];
            if (!sq) continue;

            const colorCode = normalizeColor(piece.color);
            const span = document.createElement('span');
            const colorName = colorCode === 'w' ? 'white' : 'black';
            span.className = `piece ${colorName}`;
            span.textContent = PIECE_UNICODE[colorCode + piece.type] || '';
            span.dataset.file = String(file);
            span.dataset.rank = String(rank);
            span.dataset.color = colorCode;
            span.dataset.type = piece.type;
            span.style.cursor = this.options.draggable ? 'grab' : 'pointer';

            sq.appendChild(span);
            this._pieces[`${file},${rank}`] = span;
          }
        }
      } catch (err) {
        console.error('BoardUI.renderPieces error:', err);
      }
    }

    // ─── Selection & Highlights ──────────────────────────────────────────────

    /**
     * Select a square and render legal move indicators.
     * @param {number} file
     * @param {number} rank
     */
    selectSquare(file, rank) {
      this.clearSelection();
      this.selectedSquare = { file, rank };
      const sq = this._squares[`${file},${rank}`];
      if (sq) sq.classList.add('selected');

      if (this.options.showLegalMoves) {
        this.legalMoveSquares = this.engine.getLegalMoves(file, rank);
        for (const { file: tf, rank: tr } of this.legalMoveSquares) {
          const tsq = this._squares[`${tf},${tr}`];
          if (!tsq) continue;
          const hasPiece = Boolean(this.engine.board[tr][tf]);
          tsq.classList.add('legal-move');
          if (hasPiece) tsq.classList.add('legal-capture');
        }
      }
    }

    /** Remove current selection and legal move indicators */
    clearSelection() {
      if (this.selectedSquare) {
        const sq = this._squares[`${this.selectedSquare.file},${this.selectedSquare.rank}`];
        if (sq) sq.classList.remove('selected');
      }
      this.selectedSquare = null;
      this.legalMoveSquares = [];
      this.container.querySelectorAll('.legal-move, .legal-capture, .selected').forEach(el => {
        el.classList.remove('legal-move', 'legal-capture', 'selected');
      });
    }

    /** Remove all highlight classes from the board */
    clearHighlights() {
      this.clearSelection();
      this.container.querySelectorAll('.last-move, .in-check, .hint, .correct-flash, .wrong-flash').forEach(el => {
        el.classList.remove('last-move', 'in-check', 'hint', 'correct-flash', 'wrong-flash');
      });
      this._clearArrows();
    }

    /**
     * Highlight the last move's origin and destination squares.
     * @param {{file: number, rank: number}} from
     * @param {{file: number, rank: number}} to
     */
    highlightLastMove(from, to) {
      this.container.querySelectorAll('.last-move').forEach(el => el.classList.remove('last-move'));
      if (from) this.highlightSquare(from.file, from.rank, 'last-move');
      if (to) this.highlightSquare(to.file, to.rank, 'last-move');
    }

    /** Highlight the king in check */
    highlightCheck() {
      this.container.querySelectorAll('.in-check').forEach(el => el.classList.remove('in-check'));
      const turn = normalizeColor(this.engine.currentTurn);
      if (!this.engine.isInCheck(turn)) return;
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = this.engine.board[r][f];
          if (p && p.type === 'k' && normalizeColor(p.color) === turn) {
            this.highlightSquare(f, r, 'in-check');
          }
        }
      }
    }

    /** Alias for highlightCheck */
    showCheck() {
      this.highlightCheck();
    }

    /**
     * Add a CSS class to a square.
     * @param {number} file
     * @param {number} rank
     * @param {string} cssClass
     */
    highlightSquare(file, rank, cssClass) {
      const sq = this._squares[`${file},${rank}`];
      if (sq) sq.classList.add(cssClass);
    }

    // ─── Animation & Orientation ─────────────────────────────────────────────

    /**
     * Smoothly animate a piece from one square to another.
     * @param {{file: number, rank: number}} from
     * @param {{file: number, rank: number}} to
     * @returns {Promise<void>}
     */
    animateMove(from, to) {
      return new Promise(resolve => {
        const fromSq = this._squares[`${from.file},${from.rank}`];
        const toSq = this._squares[`${to.file},${to.rank}`];
        const pieceEl = this._pieces[`${from.file},${from.rank}`];
        if (!fromSq || !toSq || !pieceEl) {
          resolve();
          return;
        }
        const r1 = fromSq.getBoundingClientRect();
        const r2 = toSq.getBoundingClientRect();
        const dx = r2.left - r1.left;
        const dy = r2.top - r1.top;

        pieceEl.style.transition = 'transform 0.16s ease-out';
        pieceEl.style.transform = `translate(${dx}px, ${dy}px)`;
        pieceEl.style.zIndex = '20';

        const done = () => {
          pieceEl.style.transition = '';
          pieceEl.style.transform = '';
          pieceEl.style.zIndex = '';
          resolve();
        };
        pieceEl.addEventListener('transitionend', done, { once: true });
        setTimeout(done, 200);
      });
    }

    /** Flip board orientation */
    flip() {
      this.options.orientation = this.options.orientation === 'w' ? 'b' : 'w';
      this.render();
    }

    /** Alias for flip() */
    flipBoard() {
      this.flip();
    }

    // ─── Promotion Dialog ────────────────────────────────────────────────────

    /**
     * Display pawn promotion modal overlay for (q, r, b, n).
     * Supports both callback and Promise return value.
     * @param {'w'|'b'|'white'|'black'} color
     * @param {Function} [callback]
     * @returns {Promise<string>}
     */
    showPromotionDialog(color, callback = null) {
      const c = normalizeColor(color);
      return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'promotion-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.68);display:flex;align-items:center;justify-content:center;z-index:9999;';

        const box = document.createElement('div');
        box.style.cssText = 'background:#262421;border:1px solid #4B4847;border-radius:12px;padding:20px;display:flex;gap:12px;box-shadow:0 12px 36px rgba(0,0,0,0.6);';

        for (const type of ['q', 'r', 'b', 'n']) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = PIECE_UNICODE[c + type];
          btn.style.cssText = 'font-size:2.8rem;background:#312E2B;border:1px solid #4B4847;border-radius:8px;padding:10px 16px;cursor:pointer;color:#fff;transition:background 0.15s;';
          btn.onmouseenter = () => { btn.style.background = '#1f96db'; };
          btn.onmouseleave = () => { btn.style.background = '#312E2B'; };
          btn.onclick = () => {
            overlay.remove();
            if (typeof callback === 'function') callback(type);
            resolve(type);
          };
          box.appendChild(btn);
        }

        overlay.appendChild(box);
        document.body.appendChild(overlay);
      });
    }

    // ─── Arrow Overlay ───────────────────────────────────────────────────────

    /**
     * Draw an SVG arrow between two squares.
     * @param {{file: number, rank: number}} from
     * @param {{file: number, rank: number}} to
     * @param {string} [color='rgba(31,150,219,0.85)']
     */
    drawArrow(from, to, color = 'rgba(31,150,219,0.85)') {
      this._clearArrows();
      if (!this._boardEl) return;
      const fromSq = this._squares[`${from.file},${from.rank}`];
      const toSq = this._squares[`${to.file},${to.rank}`];
      if (!fromSq || !toSq) return;

      const boardRect = this._boardEl.getBoundingClientRect();
      if (!boardRect.width) return;
      const sqSize = boardRect.width / 8;
      const r1 = fromSq.getBoundingClientRect();
      const r2 = toSq.getBoundingClientRect();

      const x1 = r1.left - boardRect.left + sqSize / 2;
      const y1 = r1.top - boardRect.top + sqSize / 2;
      const x2 = r2.left - boardRect.left + sqSize / 2;
      const y2 = r2.top - boardRect.top + sqSize / 2;

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'best-move-arrow');
      svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:50;overflow:visible;';

      const markerId = `arrow-${Math.random().toString(36).slice(2, 8)}`;
      const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
      const marker = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
      marker.setAttribute('id', markerId);
      marker.setAttribute('markerWidth', '4');
      marker.setAttribute('markerHeight', '4');
      marker.setAttribute('refX', '3');
      marker.setAttribute('refY', '2');
      marker.setAttribute('orient', 'auto');
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      poly.setAttribute('points', '0 0, 4 2, 0 4');
      poly.setAttribute('fill', color);
      marker.appendChild(poly);
      defs.appendChild(marker);
      svg.appendChild(defs);

      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', String(x1));
      line.setAttribute('y1', String(y1));
      line.setAttribute('x2', String(x2));
      line.setAttribute('y2', String(y2));
      line.setAttribute('stroke', color);
      line.setAttribute('stroke-width', String(Math.max(4, sqSize * 0.14)));
      line.setAttribute('stroke-linecap', 'round');
      line.setAttribute('marker-end', `url(#${markerId})`);
      svg.appendChild(line);

      this._boardEl.appendChild(svg);
    }

    /** @private */
    _clearArrows() {
      this.container.querySelectorAll('.best-move-arrow').forEach(el => el.remove());
    }

    // ─── Event Handling (Drag + Click + Touch) ───────────────────────────────

    /** @private — bound to container once so render()/flip() preserves listeners */
    _setupEventListeners() {
      this.container.addEventListener('mousedown', e => this._onMouseDown(e));
      this.container.addEventListener('touchstart', e => this._onTouchStart(e), { passive: false });

      this._onDocMouseMove = e => this._onMouseMove(e);
      this._onDocMouseUp = e => this._onMouseUp(e);
      this._onDocTouchMove = e => this._onTouchMove(e);
      this._onDocTouchEnd = e => this._onTouchEnd(e);

      document.addEventListener('mousemove', this._onDocMouseMove);
      document.addEventListener('mouseup', this._onDocMouseUp);
      document.addEventListener('touchmove', this._onDocTouchMove, { passive: false });
      document.addEventListener('touchend', this._onDocTouchEnd);
    }

    /** @private */
    _squareFromPoint(clientX, clientY) {
      const el = document.elementFromPoint(clientX, clientY)?.closest('.square[data-file]');
      if (!el || !this.container.contains(el)) return null;
      return { file: parseInt(el.dataset.file, 10), rank: parseInt(el.dataset.rank, 10) };
    }

    /** @private */
    _onMouseDown(e) {
      if (e.button !== 0) return;
      const target = e.target.closest('.square[data-file]');
      if (!target) return;
      e.preventDefault();
      this._handlePress(
        { file: parseInt(target.dataset.file, 10), rank: parseInt(target.dataset.rank, 10) },
        e.clientX,
        e.clientY
      );
    }

    /** @private */
    _onMouseMove(e) {
      if (this.dragState) this._handleDragMove(e.clientX, e.clientY);
    }

    /** @private */
    _onMouseUp(e) {
      if (!this.dragState) return;
      this._handleRelease(this._squareFromPoint(e.clientX, e.clientY));
    }

    /** @private */
    _onTouchStart(e) {
      const touch = e.touches[0];
      if (!touch) return;
      const sq = this._squareFromPoint(touch.clientX, touch.clientY);
      if (!sq) return;
      e.preventDefault();
      this._handlePress(sq, touch.clientX, touch.clientY);
    }

    /** @private */
    _onTouchMove(e) {
      if (!this.dragState) return;
      e.preventDefault();
      const touch = e.touches[0];
      if (touch) this._handleDragMove(touch.clientX, touch.clientY);
    }

    /** @private */
    _onTouchEnd(e) {
      if (!this.dragState) return;
      const touch = e.changedTouches[0];
      const to = touch ? this._squareFromPoint(touch.clientX, touch.clientY) : null;
      this._handleRelease(to);
    }

    /** @private */
    _handlePress(sq, clientX, clientY) {
      const { file, rank } = sq;
      const piece = this.engine.board[rank]?.[file];
      const turn = normalizeColor(this.engine.currentTurn);

      if (this.selectedSquare) {
        const isLegal = this.legalMoveSquares.some(s => s.file === file && s.rank === rank);
        if (isLegal) {
          this._attemptMove(this.selectedSquare, sq);
          return;
        }
        if (piece && normalizeColor(piece.color) === turn) {
          this.selectSquare(file, rank);
          this._startDrag(sq, clientX, clientY);
          return;
        }
        this.clearSelection();
        return;
      }

      if (!piece || normalizeColor(piece.color) !== turn) return;
      this.selectSquare(file, rank);
      this._startDrag(sq, clientX, clientY);
    }

    /** @private */
    _startDrag(sq, clientX, clientY) {
      if (!this.options.draggable) return;
      const pieceEl = this._pieces[`${sq.file},${sq.rank}`];
      if (pieceEl) {
        this.dragState = { from: sq, pieceEl, clientX, clientY, dragging: false };
      }
    }

    /** @private */
    _handleDragMove(clientX, clientY) {
      const ds = this.dragState;
      if (!ds) return;
      const dx = clientX - ds.clientX;
      const dy = clientY - ds.clientY;
      if (!ds.dragging && Math.hypot(dx, dy) > 5) {
        ds.dragging = true;
        ds.pieceEl.classList.add('dragging');
      }
      if (!ds.dragging) return;
      ds.pieceEl.style.transform = `translate(${dx}px, ${dy}px) scale(1.12)`;
      ds.pieceEl.style.zIndex = '100';
      ds.pieceEl.style.pointerEvents = 'none';
    }

    /** @private */
    _handleRelease(toSq) {
      const ds = this.dragState;
      this.dragState = null;
      if (!ds) return;

      ds.pieceEl.classList.remove('dragging');
      ds.pieceEl.style.transform = '';
      ds.pieceEl.style.zIndex = '';
      ds.pieceEl.style.pointerEvents = '';

      if (ds.dragging && toSq && (toSq.file !== ds.from.file || toSq.rank !== ds.from.rank)) {
        const isLegal = this.legalMoveSquares.some(s => s.file === toSq.file && s.rank === toSq.rank);
        if (isLegal) {
          this._attemptMove(ds.from, toSq);
        } else {
          this.clearSelection();
        }
      }
    }

    /** @private */
    async _attemptMove(from, to) {
      const piece = this.engine.board[from.rank]?.[from.file];
      let promotion = null;
      if (piece?.type === 'p' && (to.rank === 7 || to.rank === 0)) {
        promotion = await this.showPromotionDialog(piece.color);
      }
      this.clearSelection();
      if (typeof this.options.onMove === 'function') {
        this.options.onMove(from.file, from.rank, to.file, to.rank, promotion);
      }
    }

    /** @private */
    _visualToLogical(visualFile, visualRank) {
      if (this.options.orientation === 'w') {
        return { file: visualFile, rank: visualRank };
      }
      return { file: 7 - visualFile, rank: 7 - visualRank };
    }

    /** @private — low-specificity defaults so external board.css takes priority */
    _injectFallbackStyles() {
      if (document.getElementById('board-ui-fallback-styles')) return;
      const style = document.createElement('style');
      style.id = 'board-ui-fallback-styles';
      style.textContent = `
        :where(.chess-board) {
          display: grid;
          grid-template-columns: repeat(8, 1fr);
          grid-template-rows: repeat(8, 1fr);
          width: 100%;
          aspect-ratio: 1 / 1;
        }
        :where(.chess-board .square) {
          position: relative;
          display: flex;
          align-items: center;
          justify-content: center;
          aspect-ratio: 1 / 1;
        }
        :where(.chess-board .square.light) { background-color: #EBECD0; }
        :where(.chess-board .square.dark)  { background-color: #739552; }
        :where(.chess-board .square.selected) { box-shadow: inset 0 0 0 4px rgba(255, 235, 59, 0.85); }
        :where(.chess-board .square.last-move) { background-color: rgba(255, 255, 0, 0.35); }
        :where(.chess-board .square.in-check) { background-color: rgba(217, 48, 37, 0.72); }
        :where(.chess-board .square.legal-move)::after {
          content: '';
          position: absolute;
          width: 30%;
          height: 30%;
          border-radius: 50%;
          background: rgba(0, 0, 0, 0.25);
          pointer-events: none;
        }
        :where(.chess-board .square.legal-capture)::after {
          width: 84%;
          height: 84%;
          background: transparent;
          border: 4px solid rgba(0, 0, 0, 0.28);
        }
        :where(.chess-board .piece) {
          font-size: clamp(24px, 5vw, 48px);
          line-height: 1;
          user-select: none;
          z-index: 3;
        }
      `;
      document.head.appendChild(style);
    }
  }

  BoardUI.PIECE_UNICODE = PIECE_UNICODE;
  global.BoardUI = BoardUI;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { BoardUI, PIECE_UNICODE };
  }
})(typeof window !== 'undefined' ? window : globalThis);
