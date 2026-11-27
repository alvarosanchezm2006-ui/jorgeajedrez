/**
 * chess-engine.js — Standalone Chess Rules Engine
 * Zero external dependencies. Exposes window.ChessEngine.
 */
(function (global) {
  'use strict';

  const PAWN   = 'p';
  const ROOK   = 'r';
  const KNIGHT = 'n';
  const BISHOP = 'b';
  const QUEEN  = 'q';
  const KING   = 'k';

  const WHITE = 'w';
  const BLACK = 'b';

  /**
   * Normalize color input ('white'|'w' -> 'w', 'black'|'b' -> 'b').
   * @param {string} c
   * @returns {'w'|'b'}
   */
  function normalizeColor(c) {
    if (c === 'white' || c === 'w') return WHITE;
    if (c === 'black' || c === 'b') return BLACK;
    return c;
  }

  /**
   * Full chess rules engine.
   */
  class ChessEngine {
    constructor() {
      /** @type {Array<Array<{type: string, color: 'w'|'b'}|null>>} */
      this.board = [];
      /** @type {'w'|'b'} */
      this.currentTurn = WHITE;
      /** @type {{K: boolean, Q: boolean, k: boolean, q: boolean}} */
      this.castlingRights = { K: true, Q: true, k: true, q: true };
      /** @type {{file: number, rank: number}|null} */
      this.enPassantSquare = null;
      this.halfMoveClock = 0;
      this.fullMoveNumber = 1;
      /** @type {Array<Object>} */
      this.moveHistory = [];
      this.initBoard();
    }

    /**
     * Initialise board to standard chess starting position.
     */
    initBoard() {
      this.board = Array.from({ length: 8 }, () => Array(8).fill(null));
      const backRank = [ROOK, KNIGHT, BISHOP, QUEEN, KING, BISHOP, KNIGHT, ROOK];
      for (let f = 0; f < 8; f++) {
        this.board[0][f] = { type: backRank[f], color: WHITE };
        this.board[1][f] = { type: PAWN, color: WHITE };
        this.board[6][f] = { type: PAWN, color: BLACK };
        this.board[7][f] = { type: backRank[f], color: BLACK };
      }
      this.currentTurn = WHITE;
      this.castlingRights = { K: true, Q: true, k: true, q: true };
      this.enPassantSquare = null;
      this.halfMoveClock = 0;
      this.fullMoveNumber = 1;
      this.moveHistory = [];
    }

    /**
     * Parse a FEN string and populate the board state.
     * @param {string} fen
     */
    fromFen(fen) {
      try {
        const parts = String(fen).trim().split(/\s+/);
        const [placement, active = 'w', castling = '-', ep = '-', half = '0', full = '1'] = parts;

        this.board = Array.from({ length: 8 }, () => Array(8).fill(null));
        const rows = placement.split('/');
        for (let r = 0; r < 8; r++) {
          const row = rows[7 - r] || '';
          let f = 0;
          for (const ch of row) {
            if (/\d/.test(ch)) {
              f += parseInt(ch, 10);
            } else if (f < 8) {
              const color = ch === ch.toUpperCase() ? WHITE : BLACK;
              this.board[r][f] = { type: ch.toLowerCase(), color };
              f++;
            }
          }
        }

        this.currentTurn = active === 'b' ? BLACK : WHITE;
        this.castlingRights = {
          K: castling.includes('K'),
          Q: castling.includes('Q'),
          k: castling.includes('k'),
          q: castling.includes('q')
        };
        this.enPassantSquare = ep === '-' ? null : this._algebraicToSquare(ep);
        this.halfMoveClock = parseInt(half, 10) || 0;
        this.fullMoveNumber = parseInt(full, 10) || 1;
        this.moveHistory = [];
      } catch (err) {
        console.error('ChessEngine.fromFen error:', err);
      }
    }

    /**
     * Generate FEN string from current board state.
     * @returns {string}
     */
    toFen() {
      let placement = '';
      for (let r = 7; r >= 0; r--) {
        let empty = 0;
        for (let f = 0; f < 8; f++) {
          const piece = this.board[r][f];
          if (!piece) {
            empty++;
          } else {
            if (empty > 0) { placement += empty; empty = 0; }
            placement += piece.color === WHITE ? piece.type.toUpperCase() : piece.type;
          }
        }
        if (empty > 0) placement += empty;
        if (r > 0) placement += '/';
      }

      let castling = '';
      if (this.castlingRights.K) castling += 'K';
      if (this.castlingRights.Q) castling += 'Q';
      if (this.castlingRights.k) castling += 'k';
      if (this.castlingRights.q) castling += 'q';
      if (!castling) castling = '-';

      const ep = this.enPassantSquare ? this._squareToAlgebraic(this.enPassantSquare) : '-';
      return `${placement} ${this.currentTurn} ${castling} ${ep} ${this.halfMoveClock} ${this.fullMoveNumber}`;
    }

    /**
     * Get all legal destination squares for the piece at (file, rank).
     * Handles pins, castling through/out of check, en passant pins, and all piece rules.
     * @param {number} file 0-7
     * @param {number} rank 0-7
     * @returns {Array<{file: number, rank: number}>}
     */
    getLegalMoves(file, rank) {
      if (!this._inBounds(file, rank)) return [];
      const piece = this.board[rank][file];
      if (!piece || piece.color !== this.currentTurn) return [];

      const pseudo = this._getPseudoLegalMoves(file, rank, piece);
      return pseudo.filter(to => !this._wouldLeaveKingInCheck(file, rank, to.file, to.rank));
    }

    /**
     * Execute a move on the board if legal.
     * @param {number} fromFile
     * @param {number} fromRank
     * @param {number} toFile
     * @param {number} toRank
     * @param {string|null} [promotion=null]
     * @returns {Object|null} Move object or null if illegal
     */
    makeMove(fromFile, fromRank, toFile, toRank, promotion = null) {
      try {
        const piece = this.board[fromRank]?.[fromFile];
        if (!piece || piece.color !== this.currentTurn) return null;

        const legal = this.getLegalMoves(fromFile, fromRank);
        if (!legal.some(sq => sq.file === toFile && sq.rank === toRank)) return null;

        const prevFen = this.toFen();
        const prevState = {
          castlingRights: { ...this.castlingRights },
          enPassantSquare: this.enPassantSquare ? { ...this.enPassantSquare } : null,
          halfMoveClock: this.halfMoveClock,
          fullMoveNumber: this.fullMoveNumber
        };

        const captured = this.board[toRank][toFile];
        const isEnPassant =
          piece.type === PAWN &&
          this.enPassantSquare &&
          this.enPassantSquare.file === toFile &&
          this.enPassantSquare.rank === toRank;

        const isCastle = piece.type === KING && Math.abs(toFile - fromFile) === 2;

        if (piece.type === PAWN && (toRank === 7 || toRank === 0)) {
          promotion = (promotion || QUEEN).toLowerCase();
        } else {
          promotion = null;
        }

        const capturedPiece = isEnPassant
          ? { type: PAWN, color: this._opponent(this.currentTurn) }
          : (captured ? { ...captured } : undefined);

        const sanBase = this._computeSanBase(fromFile, fromRank, toFile, toRank, piece, capturedPiece, promotion, isCastle);

        this.board[toRank][toFile] = promotion
          ? { type: promotion, color: piece.color }
          : { ...piece };
        this.board[fromRank][fromFile] = null;

        if (isEnPassant) {
          const epRank = this.currentTurn === WHITE ? toRank - 1 : toRank + 1;
          this.board[epRank][toFile] = null;
        }

        if (isCastle) {
          if (toFile === 6) {
            this.board[fromRank][5] = this.board[fromRank][7];
            this.board[fromRank][7] = null;
          } else {
            this.board[fromRank][3] = this.board[fromRank][0];
            this.board[fromRank][0] = null;
          }
        }

        if (piece.type === KING) {
          if (this.currentTurn === WHITE) {
            this.castlingRights.K = false;
            this.castlingRights.Q = false;
          } else {
            this.castlingRights.k = false;
            this.castlingRights.q = false;
          }
        }
        if (piece.type === ROOK) {
          if (fromFile === 0 && fromRank === 0) this.castlingRights.Q = false;
          if (fromFile === 7 && fromRank === 0) this.castlingRights.K = false;
          if (fromFile === 0 && fromRank === 7) this.castlingRights.q = false;
          if (fromFile === 7 && fromRank === 7) this.castlingRights.k = false;
        }
        if (toFile === 0 && toRank === 0) this.castlingRights.Q = false;
        if (toFile === 7 && toRank === 0) this.castlingRights.K = false;
        if (toFile === 0 && toRank === 7) this.castlingRights.q = false;
        if (toFile === 7 && toRank === 7) this.castlingRights.k = false;

        if (piece.type === PAWN && Math.abs(toRank - fromRank) === 2) {
          this.enPassantSquare = { file: fromFile, rank: (fromRank + toRank) / 2 };
        } else {
          this.enPassantSquare = null;
        }

        if (piece.type === PAWN || captured || isEnPassant) {
          this.halfMoveClock = 0;
        } else {
          this.halfMoveClock++;
        }
        if (this.currentTurn === BLACK) this.fullMoveNumber++;

        this.currentTurn = this._opponent(this.currentTurn);

        let san = sanBase;
        if (this.isCheckmate()) san += '#';
        else if (this.isInCheck(this.currentTurn)) san += '+';

        const uci =
          this._squareToAlgebraic({ file: fromFile, rank: fromRank }) +
          this._squareToAlgebraic({ file: toFile, rank: toRank }) +
          (promotion || '');

        const moveObj = {
          from: { file: fromFile, rank: fromRank },
          to: { file: toFile, rank: toRank },
          piece: { ...piece },
          captured: capturedPiece,
          promotion: promotion || undefined,
          isCastle,
          isEnPassant,
          san,
          uci,
          prevFen,
          prevState,
          fen: this.toFen()
        };

        this.moveHistory.push(moveObj);
        return moveObj;
      } catch (err) {
        console.error('ChessEngine.makeMove error:', err);
        return null;
      }
    }

    /**
     * Undo the last move made.
     * @returns {Object|null} The undone move or null
     */
    undoMove() {
      const last = this.moveHistory.pop();
      if (!last) return null;
      const savedHistory = this.moveHistory;
      this.fromFen(last.prevFen);
      this.moveHistory = savedHistory;
      return last;
    }

    /**
     * Returns true if the given color's king is currently in check.
     * @param {string} color 'w'|'b'|'white'|'black'
     * @returns {boolean}
     */
    isInCheck(color) {
      const c = normalizeColor(color);
      const kingPos = this._findKing(c);
      if (!kingPos) return false;
      return this._squareAttackedBy(kingPos.file, kingPos.rank, this._opponent(c));
    }

    /**
     * Returns true if the side to move is in checkmate.
     * @returns {boolean}
     */
    isCheckmate() {
      return this.isInCheck(this.currentTurn) && this._hasNoLegalMoves();
    }

    /**
     * Returns true if the side to move is in stalemate.
     * @returns {boolean}
     */
    isStalemate() {
      return !this.isInCheck(this.currentTurn) && this._hasNoLegalMoves();
    }

    /**
     * Returns true for draw by 50-move rule, insufficient material, or threefold repetition.
     * @returns {boolean}
     */
    isDraw() {
      if (this.halfMoveClock >= 100) return true;
      if (this._isInsufficientMaterial()) return true;
      if (this.isThreefoldRepetition()) return true;
      return false;
    }

    /**
     * Returns true if current position has occurred 3+ times in moveHistory.
     * @returns {boolean}
     */
    isThreefoldRepetition() {
      const key = (fen) => fen.split(' ').slice(0, 4).join(' ');
      const currentKey = key(this.toFen());
      let count = 1;
      for (let i = 0; i < this.moveHistory.length; i++) {
        if (key(this.moveHistory[i].prevFen) === currentKey) count++;
      }
      return count >= 3;
    }

    /**
     * Generate PGN string for the played moves.
     * @returns {string}
     */
    getPgn() {
      const tokens = [];
      for (let i = 0; i < this.moveHistory.length; i++) {
        if (i % 2 === 0) tokens.push(`${Math.floor(i / 2) + 1}.`);
        tokens.push(this.moveHistory[i].san);
      }
      return tokens.join(' ');
    }

    /**
     * Return the last move played or null.
     * @returns {Object|null}
     */
    getLastMove() {
      return this.moveHistory.length ? this.moveHistory[this.moveHistory.length - 1] : null;
    }

    // ─── Internal Move Generation ────────────────────────────────────────────

    /** @private */
    _getPseudoLegalMoves(file, rank, piece) {
      switch (piece.type) {
        case PAWN:   return this._pawnMoves(file, rank, piece.color);
        case ROOK:   return this._slidingMoves(file, rank, piece.color, [[1,0],[-1,0],[0,1],[0,-1]]);
        case BISHOP: return this._slidingMoves(file, rank, piece.color, [[1,1],[1,-1],[-1,1],[-1,-1]]);
        case QUEEN:  return this._slidingMoves(file, rank, piece.color, [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]);
        case KNIGHT: return this._knightMoves(file, rank, piece.color);
        case KING:   return this._kingMoves(file, rank, piece.color);
        default:     return [];
      }
    }

    /** @private */
    _pawnMoves(file, rank, color) {
      const moves = [];
      const dir = color === WHITE ? 1 : -1;
      const startRank = color === WHITE ? 1 : 6;
      const r1 = rank + dir;

      if (this._inBounds(file, r1) && !this.board[r1][file]) {
        moves.push({ file, rank: r1 });
        const r2 = rank + 2 * dir;
        if (rank === startRank && !this.board[r2][file]) {
          moves.push({ file, rank: r2 });
        }
      }

      for (const df of [-1, 1]) {
        const tf = file + df;
        if (!this._inBounds(tf, r1)) continue;
        const target = this.board[r1][tf];
        if (target && target.color !== color) {
          moves.push({ file: tf, rank: r1 });
        }
        if (this.enPassantSquare && this.enPassantSquare.file === tf && this.enPassantSquare.rank === r1) {
          moves.push({ file: tf, rank: r1 });
        }
      }
      return moves;
    }

    /** @private */
    _slidingMoves(file, rank, color, directions) {
      const moves = [];
      for (const [df, dr] of directions) {
        let f = file + df;
        let r = rank + dr;
        while (this._inBounds(f, r)) {
          const target = this.board[r][f];
          if (!target) {
            moves.push({ file: f, rank: r });
          } else {
            if (target.color !== color) moves.push({ file: f, rank: r });
            break;
          }
          f += df;
          r += dr;
        }
      }
      return moves;
    }

    /** @private */
    _knightMoves(file, rank, color) {
      const offsets = [[2,1],[2,-1],[-2,1],[-2,-1],[1,2],[1,-2],[-1,2],[-1,-2]];
      const moves = [];
      for (const [df, dr] of offsets) {
        const f = file + df;
        const r = rank + dr;
        if (!this._inBounds(f, r)) continue;
        const t = this.board[r][f];
        if (!t || t.color !== color) moves.push({ file: f, rank: r });
      }
      return moves;
    }

    /** @private */
    _kingMoves(file, rank, color) {
      const offsets = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
      const moves = [];
      for (const [df, dr] of offsets) {
        const f = file + df;
        const r = rank + dr;
        if (!this._inBounds(f, r)) continue;
        const t = this.board[r][f];
        if (!t || t.color !== color) moves.push({ file: f, rank: r });
      }

      const baseRank = color === WHITE ? 0 : 7;
      const ksKey = color === WHITE ? 'K' : 'k';
      const qsKey = color === WHITE ? 'Q' : 'q';
      const opp = this._opponent(color);

      if (rank === baseRank && file === 4 && !this.isInCheck(color)) {
        if (this.castlingRights[ksKey] &&
            this.board[baseRank][7]?.type === ROOK &&
            this.board[baseRank][7]?.color === color &&
            !this.board[baseRank][5] && !this.board[baseRank][6] &&
            !this._squareAttackedBy(5, baseRank, opp) &&
            !this._squareAttackedBy(6, baseRank, opp)) {
          moves.push({ file: 6, rank: baseRank });
        }
        if (this.castlingRights[qsKey] &&
            this.board[baseRank][0]?.type === ROOK &&
            this.board[baseRank][0]?.color === color &&
            !this.board[baseRank][3] && !this.board[baseRank][2] && !this.board[baseRank][1] &&
            !this._squareAttackedBy(3, baseRank, opp) &&
            !this._squareAttackedBy(2, baseRank, opp)) {
          moves.push({ file: 2, rank: baseRank });
        }
      }
      return moves;
    }

    /** @private */
    _squareAttackedBy(file, rank, attackerColor) {
      const oppPawnDir = attackerColor === WHITE ? -1 : 1;
      for (const df of [-1, 1]) {
        const pf = file + df;
        const pr = rank + oppPawnDir;
        if (this._inBounds(pf, pr)) {
          const p = this.board[pr][pf];
          if (p && p.color === attackerColor && p.type === PAWN) return true;
        }
      }
      for (const [df, dr] of [[2,1],[2,-1],[-2,1],[-2,-1],[1,2],[1,-2],[-1,2],[-1,-2]]) {
        const nf = file + df, nr = rank + dr;
        if (this._inBounds(nf, nr)) {
          const p = this.board[nr][nf];
          if (p && p.color === attackerColor && p.type === KNIGHT) return true;
        }
      }
      for (const [df, dr] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]) {
        const kf = file + df, kr = rank + dr;
        if (this._inBounds(kf, kr)) {
          const p = this.board[kr][kf];
          if (p && p.color === attackerColor && p.type === KING) return true;
        }
      }
      for (const [df, dr] of [[1,0],[-1,0],[0,1],[0,-1]]) {
        let f = file + df, r = rank + dr;
        while (this._inBounds(f, r)) {
          const p = this.board[r][f];
          if (p) {
            if (p.color === attackerColor && (p.type === ROOK || p.type === QUEEN)) return true;
            break;
          }
          f += df; r += dr;
        }
      }
      for (const [df, dr] of [[1,1],[1,-1],[-1,1],[-1,-1]]) {
        let f = file + df, r = rank + dr;
        while (this._inBounds(f, r)) {
          const p = this.board[r][f];
          if (p) {
            if (p.color === attackerColor && (p.type === BISHOP || p.type === QUEEN)) return true;
            break;
          }
          f += df; r += dr;
        }
      }
      return false;
    }

    /** @private */
    _wouldLeaveKingInCheck(fromFile, fromRank, toFile, toRank) {
      const piece = this.board[fromRank][fromFile];
      const captured = this.board[toRank][toFile];
      const isEP = piece.type === PAWN && this.enPassantSquare &&
        this.enPassantSquare.file === toFile && this.enPassantSquare.rank === toRank;
      const epRank = piece.color === WHITE ? toRank - 1 : toRank + 1;
      const epCaptured = isEP ? this.board[epRank][toFile] : null;

      this.board[toRank][toFile] = piece;
      this.board[fromRank][fromFile] = null;
      if (isEP) this.board[epRank][toFile] = null;

      const inCheck = this.isInCheck(piece.color);

      this.board[fromRank][fromFile] = piece;
      this.board[toRank][toFile] = captured;
      if (isEP) this.board[epRank][toFile] = epCaptured;

      return inCheck;
    }

    /** @private */
    _hasNoLegalMoves() {
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = this.board[r][f];
          if (p && p.color === this.currentTurn && this.getLegalMoves(f, r).length > 0) {
            return false;
          }
        }
      }
      return true;
    }

    /** @private */
    _isInsufficientMaterial() {
      const pieces = [];
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = this.board[r][f];
          if (p && p.type !== KING) pieces.push({ ...p, sqColor: (r + f) % 2 });
        }
      }
      if (pieces.length === 0) return true;
      if (pieces.length === 1 && (pieces[0].type === BISHOP || pieces[0].type === KNIGHT)) return true;
      if (pieces.length === 2 &&
          pieces[0].type === BISHOP && pieces[1].type === BISHOP &&
          pieces[0].color !== pieces[1].color &&
          pieces[0].sqColor === pieces[1].sqColor) {
        return true;
      }
      return false;
    }

    /** @private */
    _computeSanBase(fromFile, fromRank, toFile, toRank, piece, captured, promotion, isCastle) {
      if (isCastle) return toFile === 6 ? 'O-O' : 'O-O-O';
      let san = '';
      if (piece.type !== PAWN) {
        san += piece.type.toUpperCase();
        const others = [];
        for (let r = 0; r < 8; r++) {
          for (let f = 0; f < 8; f++) {
            if (f === fromFile && r === fromRank) continue;
            const p = this.board[r][f];
            if (p && p.color === piece.color && p.type === piece.type) {
              const legal = this.getLegalMoves(f, r);
              if (legal.some(sq => sq.file === toFile && sq.rank === toRank)) {
                others.push({ file: f, rank: r });
              }
            }
          }
        }
        if (others.length > 0) {
          const sameFile = others.some(sq => sq.file === fromFile);
          const sameRank = others.some(sq => sq.rank === fromRank);
          if (!sameFile) san += String.fromCharCode(97 + fromFile);
          else if (!sameRank) san += (fromRank + 1);
          else san += String.fromCharCode(97 + fromFile) + (fromRank + 1);
        }
      }
      if (captured) {
        if (piece.type === PAWN) san += String.fromCharCode(97 + fromFile);
        san += 'x';
      }
      san += String.fromCharCode(97 + toFile) + (toRank + 1);
      if (promotion) san += '=' + promotion.toUpperCase();
      return san;
    }

    /** @private */
    _findKing(color) {
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = this.board[r][f];
          if (p && p.type === KING && p.color === color) return { file: f, rank: r };
        }
      }
      return null;
    }

    /** @private */
    _inBounds(file, rank) { return file >= 0 && file < 8 && rank >= 0 && rank < 8; }
    /** @private */
    _opponent(color) { return color === WHITE ? BLACK : WHITE; }
    /** @private */
    _algebraicToSquare(alg) { return { file: alg.charCodeAt(0) - 97, rank: parseInt(alg[1], 10) - 1 }; }
    /** @private */
    _squareToAlgebraic({ file, rank }) { return String.fromCharCode(97 + file) + (rank + 1); }
  }

  ChessEngine.PAWN   = PAWN;
  ChessEngine.ROOK   = ROOK;
  ChessEngine.KNIGHT = KNIGHT;
  ChessEngine.BISHOP = BISHOP;
  ChessEngine.QUEEN  = QUEEN;
  ChessEngine.KING   = KING;
  ChessEngine.WHITE  = WHITE;
  ChessEngine.BLACK  = BLACK;

  global.ChessEngine = ChessEngine;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ChessEngine, PAWN, ROOK, KNIGHT, BISHOP, QUEEN, KING, WHITE, BLACK };
  }
})(typeof window !== 'undefined' ? window : globalThis);
