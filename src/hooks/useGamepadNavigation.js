// src/hooks/useGamepadNavigation.js
import { useEffect, useRef, useCallback } from 'react';

const ANALOG_DEADZONE = 0.42;
const DIRECTION_COOLDOWN_MS = 175;
const INITIAL_REPEAT_DELAY_MS = 270;
const REPEAT_INTERVAL_MS = 170;
const TRIGGER_COOLDOWN_MS = 260;

const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not([data-gamepad-ignore="true"])',
  'a[href]:not([data-gamepad-ignore="true"])',
  'input:not([disabled]):not([type="hidden"]):not([data-gamepad-ignore="true"])',
  'select:not([disabled]):not([data-gamepad-ignore="true"])',
  '[tabindex]:not([tabindex="-1"]):not([disabled]):not([data-gamepad-ignore="true"])',
].join(', ');

let lastMarkedFocusEl = null;

function setGamepadFocusMarker(el) {
  if (lastMarkedFocusEl && lastMarkedFocusEl !== el) {
    lastMarkedFocusEl.removeAttribute('data-gamepad-focused');
  }
  if (el && el instanceof HTMLElement) {
    el.setAttribute('data-gamepad-focused', 'true');
    lastMarkedFocusEl = el;
  } else {
    lastMarkedFocusEl = null;
  }
}

export function clearGamepadFocus() {
  if (lastMarkedFocusEl) {
    lastMarkedFocusEl.removeAttribute('data-gamepad-focused');
    lastMarkedFocusEl = null;
  }
  const stray = document.querySelectorAll('[data-gamepad-focused="true"]');
  for (let i = 0; i < stray.length; i++) {
    stray[i].removeAttribute('data-gamepad-focused');
  }
  const active = document.activeElement;
  if (
    active &&
    active instanceof HTMLElement &&
    active !== document.body &&
    active.tagName !== 'INPUT' &&
    active.tagName !== 'TEXTAREA' &&
    active.tagName !== 'SELECT'
  ) {
    active.blur();
  }
}

function isElementVisible(el) {
  if (!el || !el.isConnected) return false;
  if (el.offsetWidth === 0 && el.offsetHeight === 0) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
  }
  if (el.closest('[data-gamepad-ignore="true"]')) return false;
  if (el.closest('[inert]')) return false;

  const style = window.getComputedStyle(el);
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.opacity === '0'
  ) {
    return false;
  }
  return true;
}

function getActiveScopeRoot() {
  const scopes = document.querySelectorAll('[data-gamepad-scope]');
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scopeEl = scopes[i];
    if (isElementVisible(scopeEl)) {
      return scopeEl;
    }
  }
  return document.body;
}

function getFocusableElements(root = getActiveScopeRoot()) {
  if (!root) return [];
  const nodes = root.querySelectorAll(FOCUSABLE_SELECTOR);
  const result = [];
  for (let i = 0; i < nodes.length; i++) {
    if (isElementVisible(nodes[i])) {
      result.push(nodes[i]);
    }
  }
  return result;
}

export function focusElementSmooth(el, shouldScroll = true) {
  if (!el || !el.isConnected) return false;
  try {
    el.focus({ preventScroll: true });
    setGamepadFocusMarker(el);

    // Garante que containers de carrossel nunca sofram deslocamento de scrollLeft nativo do navegador
    const carouselViewport = el.closest('[data-gamepad-carousel-viewport="true"]');
    if (carouselViewport && carouselViewport.scrollLeft !== 0) {
      carouselViewport.scrollLeft = 0;
    }

    if (shouldScroll) {
      const inFixedHeader = Boolean(el.closest('header'));
      if (inFixedHeader) {
        if (window.scrollY > 40) {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        return true;
      }

      // Realiza APENAS scroll vertical na página/container quando o elemento focado estiver fora ou próximo das bordas superior/inferior.
      // Nunca utiliza scrollIntoView horizontal para evitar empurrar/cortar a fita do carrossel.
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight;
      const topThreshold = 115;
      const bottomThreshold = vh - 75;

      if (rect.top < topThreshold || rect.bottom > bottomThreshold) {
        const scopeRoot = getActiveScopeRoot();
        const customScroller =
          scopeRoot?.querySelector('[data-gamepad-scroll-container="true"]') ||
          (scopeRoot &&
          scopeRoot !== document.body &&
          scopeRoot.scrollHeight > scopeRoot.clientHeight + 20
            ? scopeRoot
            : null);

        const targetCenterY = vh * 0.52;
        const elCenterY = rect.top + rect.height / 2;
        const deltaY = Math.round(elCenterY - targetCenterY);

        if (Math.abs(deltaY) > 20) {
          if (customScroller) {
            customScroller.scrollBy({ top: deltaY, behavior: 'smooth' });
          } else {
            window.scrollBy({ top: deltaY, behavior: 'smooth' });
          }
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function focusFirstAvailable(preferredSelector = '[data-gamepad-autofocus="true"]') {
  const scopeRoot = getActiveScopeRoot();
  if (!scopeRoot) return false;

  if (preferredSelector) {
    const preferredList = scopeRoot.querySelectorAll(preferredSelector);
    for (let i = 0; i < preferredList.length; i++) {
      if (isElementVisible(preferredList[i])) {
        return focusElementSmooth(preferredList[i], true);
      }
    }
  }

  const all = getFocusableElements(scopeRoot);
  const nonHeaderFirst = all.find((el) => !el.closest('header')) || all[0];
  if (nonHeaderFirst) {
    return focusElementSmooth(nonHeaderFirst, true);
  }
  return false;
}

function findNextInDirection(currentEl, direction, focusables) {
  if (!focusables.length) return null;

  const scopeRoot = getActiveScopeRoot();

  if (!currentEl || !focusables.includes(currentEl)) {
    const auto = scopeRoot?.querySelector('[data-gamepad-autofocus="true"]');
    if (auto && focusables.includes(auto)) return auto;
    return focusables.find((el) => !el.closest('header')) || focusables[0];
  }

  const currentRow = currentEl.closest('[data-gamepad-row]');
  const rowName = currentRow?.getAttribute('data-gamepad-row');

  // Transições direcionais da Tela de Pesquisa (Campo de Busca <-> Pílulas <-> Grade de Resultados)
  if (rowName === 'search-topbar' && direction === 'down') {
    const activePill = scopeRoot?.querySelector('[data-search-filter-active="true"]');
    if (activePill && isElementVisible(activePill)) return activePill;
    const firstPill = scopeRoot?.querySelector('[data-search-filter="true"]');
    if (firstPill && isElementVisible(firstPill)) return firstPill;
  }

  if (rowName === 'search-filters') {
    if (direction === 'down') {
      const firstCard = scopeRoot?.querySelector('[data-search-card="true"]');
      if (firstCard && isElementVisible(firstCard)) return firstCard;
      return null;
    }
    if (direction === 'up') {
      const searchInput = scopeRoot?.querySelector('[data-search-input="true"]');
      if (searchInput && isElementVisible(searchInput)) return searchInput;
    }
  }

  if (currentEl.getAttribute('data-search-card') === 'true' && direction === 'up') {
    const allCards = Array.from(
      scopeRoot?.querySelectorAll('[data-search-card="true"]') || []
    ).filter(isElementVisible);
    const firstCardTop = allCards[0]?.getBoundingClientRect().top ?? 0;
    const curTop = currentEl.getBoundingClientRect().top;
    if (Math.abs(curTop - firstCardTop) < 30) {
      const activePill = scopeRoot?.querySelector('[data-search-filter-active="true"]');
      if (activePill && isElementVisible(activePill)) return activePill;
      const firstPill = scopeRoot?.querySelector('[data-search-filter="true"]');
      if (firstPill && isElementVisible(firstPill)) return firstPill;
    }
  }

  // 1. Navegação horizontal direta por índice dentro de fileiras/carrosséis ([data-gamepad-row])
  if (currentRow && (direction === 'left' || direction === 'right')) {
    const rowItems = Array.from(currentRow.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
      isElementVisible
    );
    const idx = rowItems.indexOf(currentEl);
    if (idx !== -1) {
      const nextIdx = direction === 'right' ? idx + 1 : idx - 1;
      if (nextIdx >= 0 && nextIdx < rowItems.length) {
        return rowItems[nextIdx];
      }
      if (currentRow.getAttribute('data-gamepad-wrap') === 'true' && rowItems.length > 1) {
        return direction === 'right' ? rowItems[0] : rowItems[rowItems.length - 1];
      }
      if (rowName === 'carousel') {
        return null;
      }
    }
  }

  const curRect = currentEl.getBoundingClientRect();
  const curCx = curRect.left + curRect.width / 2;
  const curCy = curRect.top + curRect.height / 2;

  let bestCandidate = null;
  let bestScore = Infinity;

  for (let i = 0; i < focusables.length; i++) {
    const cand = focusables[i];
    if (cand === currentEl) continue;

    if (direction === 'up' || direction === 'down') {
      if (currentRow && cand.closest('[data-gamepad-row]') === currentRow) {
        continue;
      }
      const candRow = cand.closest('[data-gamepad-row="carousel"]');
      if (candRow && cand.getAttribute('data-gamepad-visible-in-row') === 'false') {
        continue;
      }
    }

    const rect = cand.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = cx - curCx;
    const dy = cy - curCy;

    if (direction === 'right' && dx <= 6) continue;
    if (direction === 'left' && dx >= -6) continue;
    if (direction === 'down' && dy <= 6) continue;
    if (direction === 'up' && dy >= -6) continue;

    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    let score = Infinity;

    if (direction === 'left' || direction === 'right') {
      const verticalOverlap =
        Math.min(curRect.bottom, rect.bottom) - Math.max(curRect.top, rect.top);
      const maxRowDiff = Math.max(curRect.height, rect.height) * 0.65;
      if (verticalOverlap <= 0 && absDy > maxRowDiff) {
        continue;
      }
      score = absDx + absDy * 0.5;
    } else {
      const horizontalOverlap =
        Math.min(curRect.right, rect.right) - Math.max(curRect.left, rect.left);
      const alignPenalty = horizontalOverlap > 0 ? absDx * 0.25 : absDx * 0.85;
      score = absDy * 2.2 + alignPenalty;
    }

    if (score < bestScore) {
      bestScore = score;
      bestCandidate = cand;
    }
  }

  return bestCandidate;
}

function triggerElementAction(el) {
  if (!el) return;

  if (el.tagName === 'SELECT') {
    const options = Array.from(el.options);
    if (options.length > 1) {
      const nextIdx = (el.selectedIndex + 1) % options.length;
      const nativeSelectValueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLSelectElement.prototype,
        'value'
      )?.set;
      if (nativeSelectValueSetter) {
        nativeSelectValueSetter.call(el, options[nextIdx].value);
      } else {
        el.selectedIndex = nextIdx;
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return;
  }

  el.click();
}

function scrollActivePage(direction) {
  const scopeRoot = getActiveScopeRoot();
  const delta = (direction === 'down' ? 1 : -1) * Math.round(window.innerHeight * 0.72);

  const customScroller =
    scopeRoot?.querySelector('[data-gamepad-scroll-container="true"]') ||
    (scopeRoot &&
    scopeRoot !== document.body &&
    scopeRoot.scrollHeight > scopeRoot.clientHeight + 20
      ? scopeRoot
      : null);

  if (customScroller) {
    customScroller.scrollBy({ top: delta, behavior: 'smooth' });
  } else {
    window.scrollBy({ top: delta, behavior: 'smooth' });
  }

  setTimeout(() => {
    const focusables = getFocusableElements(scopeRoot).filter((el) => !el.closest('header'));
    const viewportCenterY = window.innerHeight / 2;
    let closest = null;
    let minDist = Infinity;

    for (let i = 0; i < focusables.length; i++) {
      const el = focusables[i];
      const r = el.getBoundingClientRect();
      if (r.bottom < 80 || r.top > window.innerHeight - 40) continue;
      const dist = Math.abs(r.top + r.height / 2 - viewportCenterY);
      if (dist < minDist) {
        minDist = dist;
        closest = el;
      }
    }

    if (closest) {
      focusElementSmooth(closest, false);
    }
  }, 200);
}

export default function useGamepadNavigation({
  enabled = true,
  onBack,
  onOpenSearch,
  onCycleTab,
} = {}) {
  const callbacksRef = useRef({ onBack, onOpenSearch, onCycleTab });
  useEffect(() => {
    callbacksRef.current = { onBack, onOpenSearch, onCycleTab };
  }, [onBack, onOpenSearch, onCycleTab]);

  const stateRef = useRef({
    prevButtons: {},
    activeDir: null,
    lastDirMoveTime: 0,
    nextDirTime: 0,
    lastTriggerTime: 0,
  });

  const moveFocus = useCallback((direction) => {
    const scopeRoot = getActiveScopeRoot();
    const focusables = getFocusableElements(scopeRoot);
    if (!focusables.length) return;

    const activeEl = document.activeElement;
    const currentEl =
      lastMarkedFocusEl && focusables.includes(lastMarkedFocusEl)
        ? lastMarkedFocusEl
        : activeEl && focusables.includes(activeEl)
        ? activeEl
        : null;
    const nextEl = findNextInDirection(currentEl, direction, focusables);
    if (nextEl) {
      focusElementSmooth(nextEl, true);
    }
  }, []);

  // Limpa qualquer seleção visual de controle assim que o usuário interagir com o mouse
  useEffect(() => {
    let lastMouseX = null;
    let lastMouseY = null;

    const handleMouseMove = (e) => {
      if (lastMouseX === null || lastMouseY === null) {
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        return;
      }
      if (Math.abs(e.clientX - lastMouseX) > 4 || Math.abs(e.clientY - lastMouseY) > 4) {
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        if (lastMarkedFocusEl) {
          clearGamepadFocus();
        }
      }
    };

    const handleMouseDown = () => {
      if (lastMarkedFocusEl) {
        clearGamepadFocus();
      }
    };

    const handleMouseUp = (e) => {
      if (lastMarkedFocusEl) {
        clearGamepadFocus();
      }
      if (e.target instanceof HTMLElement) {
        const btn = e.target.closest('button');
        if (btn && document.activeElement === btn) {
          btn.blur();
        }
      }
    };

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('mousedown', handleMouseDown, { passive: true });
    window.addEventListener('mouseup', handleMouseUp, { passive: true });
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  useEffect(() => {
    const onConnected = (e) => {
      console.info(
        `[Gamepad] Controle conectado: ${e.gamepad?.id || 'XInput'} (índice ${e.gamepad?.index})`
      );
    };

    const onDisconnected = (e) => {
      console.info(`[Gamepad] Controle desconectado: ${e.gamepad?.id || 'XInput'}`);
      clearGamepadFocus();
    };

    window.addEventListener('gamepadconnected', onConnected);
    window.addEventListener('gamepaddisconnected', onDisconnected);
    return () => {
      window.removeEventListener('gamepadconnected', onConnected);
      window.removeEventListener('gamepaddisconnected', onDisconnected);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;

    let rafId = null;

    const pollGamepads = (now) => {
      rafId = requestAnimationFrame(pollGamepads);

      if (window.__LYPEFLIX_MPV_ACTIVE__) {
        return;
      }

      const gamepads = navigator.getGamepads ? navigator.getGamepads() : [];
      let gp = null;
      for (let i = 0; i < gamepads.length; i++) {
        if (gamepads[i] && gamepads[i].connected) {
          gp = gamepads[i];
          break;
        }
      }

      if (!gp) return;

      const st = stateRef.current;
      const isPressed = (idx) => Boolean(gp.buttons[idx] && gp.buttons[idx].pressed);
      const justPressed = (idx) => isPressed(idx) && !st.prevButtons[idx];

      // Leitura direcional: D-Pad (12..15) + Analógico Esquerdo (axes 0 e 1 com deadzone)
      const axisX = gp.axes && gp.axes.length > 0 ? gp.axes[0] : 0;
      const axisY = gp.axes && gp.axes.length > 1 ? gp.axes[1] : 0;

      let dir = null;
      if (isPressed(12) || axisY < -ANALOG_DEADZONE) {
        dir = 'up';
      } else if (isPressed(13) || axisY > ANALOG_DEADZONE) {
        dir = 'down';
      } else if (isPressed(14) || axisX < -ANALOG_DEADZONE) {
        dir = 'left';
      } else if (isPressed(15) || axisX > ANALOG_DEADZONE) {
        dir = 'right';
      }

      // Limitador estrito de repetição (cooldown de 175ms entre pulsos direcionais)
      if (dir) {
        if (st.activeDir !== dir) {
          if (now - st.lastDirMoveTime >= DIRECTION_COOLDOWN_MS) {
            st.activeDir = dir;
            st.lastDirMoveTime = now;
            st.nextDirTime = now + INITIAL_REPEAT_DELAY_MS;
            moveFocus(dir);
          }
        } else if (now >= st.nextDirTime && now - st.lastDirMoveTime >= REPEAT_INTERVAL_MS) {
          st.lastDirMoveTime = now;
          st.nextDirTime = now + REPEAT_INTERVAL_MS;
          moveFocus(dir);
        }
      } else {
        st.activeDir = null;
      }

      // Botão A (Button 0): Selecionar / Disparar click() no elemento focado
      if (justPressed(0)) {
        const scopeRoot = getActiveScopeRoot();
        const focusables = getFocusableElements(scopeRoot);
        if (lastMarkedFocusEl && focusables.includes(lastMarkedFocusEl)) {
          triggerElementAction(lastMarkedFocusEl);
        } else {
          focusFirstAvailable();
        }
      }

      // Botão B (Button 1): Voltar / Fechar modal / Voltar para a Home
      if (justPressed(1)) {
        if (callbacksRef.current.onBack) {
          callbacksRef.current.onBack();
        }
      }

      // Botão Y (Button 3): Atalho rápido para abrir a tela de Pesquisa
      if (justPressed(3)) {
        if (callbacksRef.current.onOpenSearch) {
          callbacksRef.current.onOpenSearch();
        }
      }

      // LB / RB (Buttons 4 e 5): Alternar entre as abas do menu superior (Início <-> Filmes <-> Séries)
      if (justPressed(4)) {
        if (callbacksRef.current.onCycleTab) {
          callbacksRef.current.onCycleTab(-1);
        }
      }
      if (justPressed(5)) {
        if (callbacksRef.current.onCycleTab) {
          callbacksRef.current.onCycleTab(1);
        }
      }

      // Triggers LT / RT (Buttons 6 e 7): Rolagem de página rápida no catálogo ou lista
      const ltValue = gp.buttons[6] ? gp.buttons[6].value : 0;
      const rtValue = gp.buttons[7] ? gp.buttons[7].value : 0;
      const ltActive = isPressed(6) || ltValue > 0.5;
      const rtActive = isPressed(7) || rtValue > 0.5;

      if ((ltActive || rtActive) && now - st.lastTriggerTime >= TRIGGER_COOLDOWN_MS) {
        st.lastTriggerTime = now;
        scrollActivePage(rtActive ? 'down' : 'up');
      }

      const nextButtons = {};
      for (let i = 0; i < gp.buttons.length; i++) {
        nextButtons[i] = Boolean(gp.buttons[i]?.pressed);
      }
      st.prevButtons = nextButtons;
    };

    rafId = requestAnimationFrame(pollGamepads);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [enabled, moveFocus]);
}
