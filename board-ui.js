'use strict';

// Canonical Minesweeper board renderer and input controller shared across
// every page, drill, replay, and hover example board on the site.
// Requires board-icons.js (and style.css for .board-grid / .cell rules).

const BoardUI = (() => {
  // Brief minimum press-flex duration (ms) when chording an open number whose
  // marked mines do not meet its count under act-on-press or Ctrl-chord.
  const SHORT_CHORD_FLEX_MS = 80;

  function applyLook(root, prefs) {
    if (!root || !prefs) throw new Error('BoardUI.applyLook requires root and preferences');
    root.style.setProperty('--flag-size', String(prefs.flagSize / 100));
    root.style.setProperty('--mine-size', String(prefs.mineSize / 100));
    root.style.setProperty('--number-size', String(prefs.numberSize / 100));
  }

  function flagMarkup(prefs) {
    return flagSvg(prefs.flagStyle, prefs.flagIntensity);
  }

  function mineMarkup(prefs) {
    return mineSvg(prefs.mineStyle);
  }

  function wrongFlagMarkup(prefs) {
    return wrongFlagSvg(prefs.mineStyle);
  }

  function paintCount(el, adjacent, numberDisplay) {
    if (adjacent <= 0) {
      if (el.firstChild !== null) el.textContent = '';
      return;
    }
    if (numberDisplay === 'dots') el.innerHTML = '<span class="num-dot"></span>';
    else if (numberDisplay === 'letters') el.textContent = String.fromCharCode(64 + adjacent);
    else el.textContent = String(adjacent);
  }

  function paintCell(el, square, prefs, opts) {
    const extra = opts && opts.extraClass ? ' ' + opts.extraClass : '';
    const kind = square.kind;
    if (kind === 'open') {
      const n = square.adjacent || 0;
      el.className = 'cell revealed' + (n > 0 ? ' n' + n : '') + extra;
      paintCount(el, n, prefs.numberDisplay);
      return;
    }
    if (kind === 'mine-hit') {
      el.className = 'cell revealed mine-hit' + extra;
      el.innerHTML = mineMarkup(prefs);
      return;
    }
    if (kind === 'mine') {
      el.className = 'cell revealed' + extra;
      el.innerHTML = mineMarkup(prefs);
      return;
    }
    if (kind === 'wrong-flag') {
      el.className = 'cell revealed' + extra;
      el.innerHTML = wrongFlagMarkup(prefs);
      return;
    }
    if (kind === 'flag') {
      el.className = 'cell hidden' + extra;
      el.innerHTML = flagMarkup(prefs);
      return;
    }
    el.className = 'cell hidden' + extra;
    if (square.refBadge) {
      el.textContent = '';
      const badge = document.createElement('span');
      badge.className = 'cell-ref-badge';
      badge.textContent = String(square.refBadge);
      el.appendChild(badge);
    } else if (el.firstChild !== null) {
      el.textContent = '';
    }
  }

  function createGrid(gridEl, width, height, cellPx) {
    gridEl.classList.add('board-grid');
    gridEl.style.setProperty('--board-width', String(width));
    if (Number.isFinite(cellPx) && cellPx > 0) {
      gridEl.style.setProperty('--cell-size', cellPx + 'px');
    }
    gridEl.textContent = '';
    const cellEls = [];
    for (let i = 0; i < width * height; i++) {
      const el = document.createElement('div');
      el.className = 'cell hidden';
      el.dataset.index = String(i);
      gridEl.appendChild(el);
      cellEls.push(el);
    }
    return cellEls;
  }

  // Updates depressed preview classes in place without rebuilding SVG markup.
  // Returns the newly pressed index list.
  function setPressed(cellEls, prevIndices, nextIndices, isCoveredUnflagged) {
    for (const i of prevIndices) {
      const el = cellEls[i];
      if (!el) continue;
      el.classList.remove('pressed');
      if (isCoveredUnflagged(i)) el.classList.add('hidden');
    }
    const applied = [];
    for (const i of nextIndices) {
      const el = cellEls[i];
      if (!el || !isCoveredUnflagged(i)) continue;
      el.classList.remove('hidden');
      el.classList.add('pressed');
      applied.push(i);
    }
    return applied;
  }

  // Computes which cells (and board-wide crosshair guides) a hover style
  // marks when the pointer rests over `index` with no mouse buttons held.
  function hoverTargetsFor(style, index, getCell, neighbors) {
    if (!style || style === 'off' || index === null || index === undefined) return null;
    const cell = getCell(index);
    if (!cell) return null;
    const coveredUnflagged = (c) => Boolean(c && !c.revealed && !c.flagged && !c.exploded);
    const playable = (c) => Boolean(c && !c.exploded && (!c.revealed || c.adjacent > 0));

    if (style === 'crosshair') {
      if (cell.exploded) return null;
      return {
        style,
        index,
        primary: [index],
        primaryClass: 'hover-crosshair',
        secondary: [],
        secondaryClass: null,
        crosshair: true,
      };
    }
    if (style === 'corner-brackets' || style === 'inner-frame') {
      if (!playable(cell)) return null;
      return {
        style,
        index,
        primary: [index],
        primaryClass: 'hover-' + style,
        secondary: [],
        secondaryClass: null,
        crosshair: false,
      };
    }
    if (style === 'chord-neighbors') {
      if (coveredUnflagged(cell)) {
        return {
          style,
          index,
          primary: [index],
          primaryClass: 'hover-chord-neighbors',
          secondary: [],
          secondaryClass: null,
          crosshair: false,
        };
      }
      if (cell.revealed && cell.adjacent > 0 && typeof neighbors === 'function') {
        const targets = neighbors(index).filter((n) => coveredUnflagged(getCell(n)));
        if (targets.length === 0) return null;
        return {
          style,
          index,
          primary: [index],
          primaryClass: 'hover-chord-neighbors',
          secondary: targets,
          secondaryClass: 'hover-chord-neighbor',
          crosshair: false,
        };
      }
      return null;
    }
    if (!coveredUnflagged(cell)) return null;
    return {
      style,
      index,
      primary: [index],
      primaryClass: 'hover-' + style,
      secondary: [],
      secondaryClass: null,
      crosshair: false,
    };
  }

  function clearHover(gridEl, cellEls, prevState) {
    if (!prevState) return null;
    if (prevState.primaryClass) {
      for (const i of prevState.primary) {
        const el = cellEls[i];
        if (el) el.classList.remove(prevState.primaryClass);
      }
    }
    if (prevState.secondaryClass) {
      for (const i of prevState.secondary) {
        const el = cellEls[i];
        if (el) el.classList.remove(prevState.secondaryClass);
      }
    }
    if (prevState.crosshair && gridEl) {
      gridEl.classList.remove('hover-crosshair-active');
      gridEl.style.removeProperty('--hover-col');
      gridEl.style.removeProperty('--hover-row');
    }
    return null;
  }

  // Applies or updates the configured mouseover style in place without
  // rebuilding cell markup or stripping .hidden/.revealed classes.
  function applyHover(gridEl, cellEls, prevState, opts) {
    const next = hoverTargetsFor(opts.style, opts.index, opts.getCell, opts.neighbors);
    if (prevState && next
        && prevState.style === next.style
        && prevState.index === next.index
        && prevState.primary.length === next.primary.length
        && prevState.secondary.length === next.secondary.length
        && prevState.primary.every((v, k) => v === next.primary[k]
          && cellEls[v] && cellEls[v].classList.contains(next.primaryClass))
        && prevState.secondary.every((v, k) => v === next.secondary[k]
          && cellEls[v] && cellEls[v].classList.contains(next.secondaryClass))
        && (!next.crosshair || (gridEl && gridEl.classList.contains('hover-crosshair-active')))) {
      return prevState;
    }
    clearHover(gridEl, cellEls, prevState);
    if (!next) return null;
    if (next.primaryClass) {
      for (const i of next.primary) {
        const el = cellEls[i];
        if (el) el.classList.add(next.primaryClass);
      }
    }
    if (next.secondaryClass) {
      for (const i of next.secondary) {
        const el = cellEls[i];
        if (el) el.classList.add(next.secondaryClass);
      }
    }
    if (next.crosshair && gridEl) {
      const width = Number.isInteger(opts.width) && opts.width > 0
        ? opts.width : Number(gridEl.style.getPropertyValue('--board-width'));
      if (!Number.isInteger(width) || width <= 0) {
        throw new Error('BoardUI.applyHover crosshair requires a positive board width');
      }
      gridEl.style.setProperty('--hover-col', String(next.index % width));
      gridEl.style.setProperty('--hover-row', String(Math.floor(next.index / width)));
      gridEl.classList.add('hover-crosshair-active');
    }
    return next;
  }

  // Canonical Minesweeper mouse/keyboard gesture handler scoped to one grid.
  // Follows the exact behavior of game/controls.js: standard and leftClickFlags
  // schemes, actOnPress immediate actions, independent hoverStyle mouseover
  // feedback, both-button chords, drag-to-retarget, outside release cleanup,
  // and ctrlChord.
  function bindInput(gridEl, cellEls, opts) {
    let leftDown = false;
    let rightDown = false;
    let pendingRightFlag = false;
    let pendingLeftChord = false;
    let chordGesture = false;
    let hoveredIndex = null;
    let pressedIndices = [];
    let hoverState = null;
    let shortChordFlexTimer = null;
    let shortChordFlexShownAt = 0;

    const isCoveredUnflagged = (i) => {
      const c = opts.getCell(i);
      return Boolean(c && !c.revealed && !c.exploded && !c.flagged);
    };

    const chordFlexTargets = (i) => {
      if (i === null || !opts.isActive()) return [];
      const c = opts.getCell(i);
      if (!c || !c.revealed || !(c.adjacent > 0)) return [];
      return opts.neighbors(i).filter(isCoveredUnflagged);
    };

    const canChordAt = (i) => {
      if (i === null) return false;
      const c = opts.getCell(i);
      if (!c || !c.revealed || !(c.adjacent > 0)) return false;
      const around = opts.neighbors(i);
      let flags = 0;
      let unflaggedCovered = 0;
      for (const n of around) {
        const nb = opts.getCell(n);
        if (!nb || nb.revealed) continue;
        if (nb.flagged || nb.exploded) flags++;
        else unflaggedCovered++;
      }
      return flags === c.adjacent && unflaggedCovered > 0;
    };

    const cellIndexFromEvent = (event) => {
      const target = event.target && event.target.closest ? event.target.closest('.cell') : null;
      if (target && gridEl.contains(target)) {
        const idx = Number(target.dataset.index);
        return Number.isInteger(idx) ? idx : null;
      }
      if (event.target === gridEl && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        const width = Number.isInteger(opts.width) && opts.width > 0
          ? opts.width : Number(gridEl.style.getPropertyValue('--board-width'));
        const height = width > 0 ? Math.floor(cellEls.length / width) : 0;
        const innerW = gridEl.clientWidth;
        const innerH = gridEl.clientHeight;
        if (width > 0 && height > 0 && innerW > 0 && innerH > 0) {
          const rect = gridEl.getBoundingClientRect();
          const borderX = (rect.width - innerW) / 2;
          const borderY = (rect.height - innerH) / 2;
          const gx = event.clientX - (rect.left + borderX);
          const gy = event.clientY - (rect.top + borderY);
          if (gx >= 0 && gx < innerW && gy >= 0 && gy < innerH) {
            const col = Math.min(width - 1, Math.floor(gx * width / innerW));
            const row = Math.min(height - 1, Math.floor(gy * height / innerH));
            return row * width + col;
          }
        }
      }
      return null;
    };

    const clearHoverState = () => {
      if (hoverState === null) return;
      hoverState = clearHover(gridEl, cellEls, hoverState);
    };

    const clearPresses = () => {
      if (shortChordFlexTimer !== null) {
        clearTimeout(shortChordFlexTimer);
        shortChordFlexTimer = null;
      }
      shortChordFlexShownAt = 0;
      if (pressedIndices.length === 0) return;
      pressedIndices = setPressed(cellEls, pressedIndices, [], isCoveredUnflagged);
    };

    const applyShortChordFlex = (index, keepStart = false) => {
      const prevStart = keepStart ? shortChordFlexShownAt : 0;
      clearHoverState();
      clearPresses();
      const targets = chordFlexTargets(index);
      if (targets.length === 0) return false;
      pressedIndices = setPressed(cellEls, pressedIndices, targets, isCoveredUnflagged);
      shortChordFlexShownAt = prevStart > 0 ? prevStart : performance.now();
      return true;
    };

    const pulseShortChordFlex = (index) => {
      if (!applyShortChordFlex(index)) return;
      shortChordFlexTimer = setTimeout(() => {
        shortChordFlexTimer = null;
        clearPresses();
        refreshHover(hoveredIndex);
      }, SHORT_CHORD_FLEX_MS);
    };

    const finishShortChordFlex = (index) => {
      if (shortChordFlexShownAt === 0 || pressedIndices.length === 0) {
        clearPresses();
        refreshHover(index);
        return;
      }
      const remaining = SHORT_CHORD_FLEX_MS - (performance.now() - shortChordFlexShownAt);
      if (remaining <= 0) {
        clearPresses();
        refreshHover(index);
        return;
      }
      if (shortChordFlexTimer !== null) clearTimeout(shortChordFlexTimer);
      shortChordFlexTimer = setTimeout(() => {
        shortChordFlexTimer = null;
        clearPresses();
        refreshHover(hoveredIndex);
      }, remaining);
    };

    const pressTargetsFor = (index) => {
      if (!opts.isActive() || (!leftDown && !rightDown)) return [];
      const c = opts.getCell(index);
      if (!c) return [];
      const controls = opts.getControls();
      if (controls.leftClickFlags) {
        if (rightDown) return isCoveredUnflagged(index) ? [index] : [];
        if (leftDown && c.revealed && c.adjacent > 0) {
          return opts.neighbors(index).filter(isCoveredUnflagged);
        }
        return [];
      }
      if (!chordGesture && isCoveredUnflagged(index)) return [index];
      if (c.revealed && c.adjacent > 0) {
        return opts.neighbors(index).filter(isCoveredUnflagged);
      }
      return [];
    };

    const pressAt = (index) => {
      clearHoverState();
      const targets = index === null ? [] : pressTargetsFor(index);
      pressedIndices = setPressed(cellEls, pressedIndices, targets, isCoveredUnflagged);
    };

    const refreshHover = (index = hoveredIndex) => {
      if (leftDown || rightDown || pendingLeftChord || pressedIndices.length > 0) {
        clearHoverState();
        return;
      }
      const controls = opts.getControls();
      const style = controls.hoverStyle;
      if (!style || style === 'off' || !opts.isActive() || index === null) {
        clearHoverState();
        return;
      }
      hoverState = applyHover(gridEl, cellEls, hoverState, {
        style,
        index,
        width: opts.width,
        getCell: opts.getCell,
        neighbors: opts.neighbors,
      });
    };

    const syncButtons = (event) => {
      if (!event.isTrusted) return;
      const controls = opts.getControls();
      if (leftDown) {
        const newLeftPress = event.type === 'mousedown' && event.button === 0;
        const leftRelease = event.type === 'mouseup' && event.button === 0;
        if (newLeftPress || (!leftRelease && (event.buttons & 1) === 0)) {
          leftDown = false;
          chordGesture = !controls.leftClickFlags && chordGesture && (event.buttons & 2) !== 0;
          clearPresses();
        }
      }
      if (rightDown) {
        const newRightPress = event.type === 'mousedown' && event.button === 2;
        const rightRelease = event.type === 'mouseup' && event.button === 2;
        if (newRightPress || (!rightRelease && (event.buttons & 2) === 0)) {
          rightDown = false;
          clearPresses();
        }
      }
      if (pendingRightFlag) {
        const newRightPress = event.type === 'mousedown' && event.button === 2;
        const rightRelease = event.type === 'mouseup' && event.button === 2;
        if (newRightPress || (!rightRelease && (event.buttons & 2) === 0)) {
          pendingRightFlag = false;
        }
      }
      if (pendingLeftChord) {
        const newLeftPress = event.type === 'mousedown' && event.button === 0;
        const leftRelease = event.type === 'mouseup' && event.button === 0;
        if (newLeftPress || (!leftRelease && (event.buttons & 1) === 0)) {
          pendingLeftChord = false;
          clearPresses();
        }
      }
    };

    const onContextMenu = (event) => {
      event.preventDefault();
    };

    const onMouseDown = (event) => {
      syncButtons(event);
      if (!opts.isActive()) return;
      const index = cellIndexFromEvent(event);
      const controls = opts.getControls();
      if (index === null) {
        if (event.button === 0 && controls.recoverEarlyChords) {
          pendingLeftChord = true;
          if (!controls.leftClickFlags && (event.buttons & 2) !== 0) pendingRightFlag = false;
        } else if (!controls.leftClickFlags && controls.recoverEarlyMineMarkings && event.button === 2 && !leftDown) {
          pendingRightFlag = true;
        }
        return;
      }
      hoveredIndex = index;
      const c = opts.getCell(index);
      if (!c) return;

      if (controls.leftClickFlags) {
        if (event.button !== 0 && event.button !== 2) return;
        pendingLeftChord = false;
        if (event.button === 0) {
          if (!c.revealed && !c.exploded) {
            clearHoverState();
            clearPresses();
            if (opts.onFlag) opts.onFlag(index);
            refreshHover(index);
            return;
          }
          if (c.revealed) {
            if (controls.actOnPress) {
              if (controls.recoverEarlyChords && !canChordAt(index)) {
                pendingLeftChord = true;
                applyShortChordFlex(index);
                return;
              }
              clearHoverState();
              clearPresses();
              const ready = canChordAt(index);
              if (opts.onChord) opts.onChord(index);
              if (!ready) pulseShortChordFlex(index);
              else refreshHover(index);
              return;
            }
            leftDown = true;
            chordGesture = true;
            pressAt(index);
          }
          return;
        }
        // button === 2 opens in swapped mode
        if (controls.actOnPress) {
          clearHoverState();
          clearPresses();
          if (isCoveredUnflagged(index) && opts.onOpen) opts.onOpen(index);
          refreshHover(index);
          return;
        }
        rightDown = true;
        pressAt(index);
        return;
      }

      // Standard button scheme
      if (event.button === 2) {
        if (pendingLeftChord) {
          pendingLeftChord = false;
          clearPresses();
        }
        if (leftDown) {
          pendingRightFlag = false;
          chordGesture = true;
          if (controls.actOnPress) {
            leftDown = false;
            clearHoverState();
            clearPresses();
            const ready = c.revealed && canChordAt(index);
            if (c.revealed && opts.onChord) opts.onChord(index);
            if (c.revealed && !ready) pulseShortChordFlex(index);
            else refreshHover(index);
            return;
          }
          pressAt(index);
          return;
        }
        if (!c.revealed && !c.exploded) {
          pendingRightFlag = false;
          clearHoverState();
          clearPresses();
          if (opts.onFlag) opts.onFlag(index);
          refreshHover(index);
        } else if (c.revealed && controls.recoverEarlyMineMarkings) {
          pendingRightFlag = true;
        }
        return;
      }

      if (event.button !== 0) return;
      pendingLeftChord = false;
      const rightHeld = (event.buttons & 2) !== 0;
      if (rightHeld) pendingRightFlag = false;
      else chordGesture = false;
      if (controls.actOnPress) {
        if (rightHeld) {
          chordGesture = true;
          if (canChordAt(index)) {
            clearHoverState();
            clearPresses();
            if (opts.onChord) opts.onChord(index);
            refreshHover(index);
          } else if (controls.recoverEarlyChords) {
            pendingLeftChord = true;
            if (c.revealed) applyShortChordFlex(index);
            else clearPresses();
          } else if (c.revealed) {
            clearHoverState();
            clearPresses();
            if (opts.onChord) opts.onChord(index);
            pulseShortChordFlex(index);
          }
          return;
        }
        if (isCoveredUnflagged(index)) {
          clearHoverState();
          clearPresses();
          if (opts.onOpen) opts.onOpen(index);
          refreshHover(index);
          return;
        }
        if (canChordAt(index)) {
          clearHoverState();
          clearPresses();
          if (opts.onChord) opts.onChord(index);
          refreshHover(index);
        } else if (controls.recoverEarlyChords) {
          pendingLeftChord = true;
          if (c.revealed) applyShortChordFlex(index);
          else clearPresses();
        } else if (c.revealed) {
          clearHoverState();
          clearPresses();
          if (opts.onChord) opts.onChord(index);
          pulseShortChordFlex(index);
        }
        return;
      }
      leftDown = true;
      if (rightHeld) chordGesture = true;
      pressAt(index);
    };

    const onMouseOver = (event) => {
      syncButtons(event);
      const index = cellIndexFromEvent(event);
      hoveredIndex = index;
      if (leftDown || rightDown) {
        if (index !== null) pressAt(index);
        return;
      }
      if (pendingLeftChord) {
        const c = index !== null ? opts.getCell(index) : null;
        if (c && c.revealed && c.adjacent > 0) applyShortChordFlex(index, true);
        else clearPresses();
        return;
      }
      refreshHover(index);
    };

    const onMouseLeave = () => {
      hoveredIndex = null;
      clearHoverState();
      if (!leftDown && !rightDown && !pendingLeftChord && shortChordFlexTimer === null) clearPresses();
    };

    const onMouseUp = (event) => {
      if (!opts.isActive()) return;
      const index = cellIndexFromEvent(event);
      if (index === null) return;
      const controls = opts.getControls();
      const c = opts.getCell(index);
      if (!c) return;

      if (event.button === 2 && rightDown) {
        rightDown = false;
        clearPresses();
        if (isCoveredUnflagged(index) && opts.onOpen) opts.onOpen(index);
        refreshHover(index);
        return;
      }
      if (event.button === 2 && pendingRightFlag && !leftDown && controls.recoverEarlyMineMarkings) {
        pendingRightFlag = false;
        if (isCoveredUnflagged(index)) {
          clearHoverState();
          clearPresses();
          if (opts.onFlag) opts.onFlag(index);
          refreshHover(index);
        }
        return;
      }
      if (event.button === 0 && pendingLeftChord && controls.recoverEarlyChords) {
        pendingLeftChord = false;
        if (canChordAt(index) && opts.onChord) {
          clearHoverState();
          clearPresses();
          opts.onChord(index);
          refreshHover(index);
        } else {
          finishShortChordFlex(index);
        }
        return;
      }
      if (event.button !== 0 || !leftDown) return;
      const wasChord = chordGesture;
      leftDown = false;
      chordGesture = !controls.leftClickFlags && chordGesture && (event.buttons & 2) !== 0;
      clearPresses();
      if (wasChord) {
        if (c.revealed && opts.onChord) opts.onChord(index);
      } else if (isCoveredUnflagged(index)) {
        if (opts.onOpen) opts.onOpen(index);
      } else if (c.revealed) {
        if (opts.onChord) opts.onChord(index);
      }
      refreshHover(index);
    };

    const onDocMouseUp = (event) => {
      const controls = opts.getControls();
      if (event.button === 2) {
        pendingRightFlag = false;
        if (rightDown) {
          rightDown = false;
          clearPresses();
          refreshHover(cellIndexFromEvent(event));
          return;
        }
        if (!leftDown) {
          chordGesture = false;
          clearPresses();
          refreshHover(cellIndexFromEvent(event));
        }
        return;
      }
      if (event.button !== 0) return;
      const hadPendingFlex = pendingLeftChord && shortChordFlexShownAt > 0;
      pendingLeftChord = false;
      if (leftDown) {
        leftDown = false;
        chordGesture = !controls.leftClickFlags && chordGesture && (event.buttons & 2) !== 0;
        clearPresses();
        refreshHover(cellIndexFromEvent(event));
      } else if (hadPendingFlex) {
        finishShortChordFlex(cellIndexFromEvent(event));
      }
    };

    const onDocBlur = () => {
      leftDown = false;
      rightDown = false;
      pendingRightFlag = false;
      pendingLeftChord = false;
      chordGesture = false;
      hoveredIndex = null;
      clearHoverState();
      clearPresses();
    };

    const onDocKeyDown = (event) => {
      if (event.key !== 'Control' || event.repeat) return;
      const controls = opts.getControls();
      if (!controls.ctrlChord || hoveredIndex === null || !opts.isActive()) return;
      const c = opts.getCell(hoveredIndex);
      if (!c || !c.revealed) return;
      pendingRightFlag = false;
      pendingLeftChord = false;
      clearHoverState();
      clearPresses();
      const ready = canChordAt(hoveredIndex);
      if (opts.onChord) opts.onChord(hoveredIndex);
      if (!ready) pulseShortChordFlex(hoveredIndex);
      else refreshHover(hoveredIndex);
    };

    gridEl.addEventListener('contextmenu', onContextMenu);
    gridEl.addEventListener('mousedown', onMouseDown);
    gridEl.addEventListener('mouseover', onMouseOver);
    gridEl.addEventListener('mouseleave', onMouseLeave);
    gridEl.addEventListener('mouseup', onMouseUp);
    document.addEventListener('mouseup', onDocMouseUp);
    window.addEventListener('blur', onDocBlur);
    document.addEventListener('keydown', onDocKeyDown);

    return {
      clearHover: clearHoverState,
      clearPresses,
      refreshHover,
      destroy() {
        clearHoverState();
        clearPresses();
        gridEl.removeEventListener('contextmenu', onContextMenu);
        gridEl.removeEventListener('mousedown', onMouseDown);
        gridEl.removeEventListener('mouseover', onMouseOver);
        gridEl.removeEventListener('mouseleave', onMouseLeave);
        gridEl.removeEventListener('mouseup', onMouseUp);
        document.removeEventListener('mouseup', onDocMouseUp);
        window.removeEventListener('blur', onDocBlur);
        document.removeEventListener('keydown', onDocKeyDown);
      },
    };
  }

  return Object.freeze({
    SHORT_CHORD_FLEX_MS,
    applyLook,
    flagMarkup,
    mineMarkup,
    wrongFlagMarkup,
    paintCount,
    paintCell,
    createGrid,
    setPressed,
    hoverTargetsFor,
    clearHover,
    applyHover,
    bindInput,
  });
})();

if (typeof module !== 'undefined' && module.exports) module.exports = BoardUI;
