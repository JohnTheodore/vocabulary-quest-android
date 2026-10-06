(function() {
  if (window.__ebvSpellingKeyboardInstalled) return;
  window.__ebvSpellingKeyboardInstalled = true;

  const states = new WeakMap();
  const pageId = String(Date.now()) + '-' + String(Math.random());
  let nextRequestId = 0;
  let pending = null;
  let paused = false;
  let checking = false;
  let recoveryGeneration = 0;

  function activeInput() {
    if (paused || document.visibilityState === 'hidden') return null;
    const input = document.querySelector('.exercise-phase:not(.exercise-cooldown) .card .spell-hidden-input[aria-label="Type spelling"]');
    if (!input || !input.isConnected || input.disabled || !(input.offsetWidth || input.offsetHeight)) return null;
    return input;
  }

  function canFocus(input) {
    const active = document.activeElement;
    return !active || active === document.body || active === document.documentElement || active === input;
  }

  function cancelPending() {
    if (pending) clearTimeout(pending.timeout);
    pending = null;
  }

  function focusInput(input) {
    if (document.activeElement === input) return;
    try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
  }

  function checkAndShowKeyboard() {
    if (checking) return;
    checking = true;
    try {
      const input = activeInput();
      if (pending && pending.input !== input) cancelPending();
      if (!input || !canFocus(input)) return;
      let state = states.get(input);
      if (!state) {
        state = { attempts: 0, waitingForRecovery: false, imeHandled: false, nativeHandled: false, episode: recoveryGeneration };
        states.set(input, state);
      }
      // A recovery while the card was hidden/locked applies when it becomes active.
      if (state.episode !== recoveryGeneration && !pending) {
        clearTimeout(state.retryTimer);
        state.episode = recoveryGeneration;
        state.waitingForRecovery = false;
        state.nativeHandled = false;
        state.attempts = 0;
      }
      // DOM focus is independent of an earlier IME result or retry budget.
      focusInput(input);
      if (pending || state.waitingForRecovery || state.nativeHandled) return;
      if (!window.AndroidKeyboard || !window.AndroidKeyboard.showSpellingKeyboard) return;

      const id = pageId + '-' + String(++nextRequestId);
      const requestIme = !state.imeHandled && state.attempts < 2;
      if (requestIme) state.attempts++;
      pending = { id, input, state, requestIme, generation: recoveryGeneration };
      // A lost acknowledgement must not hold this card (or a later one) forever.
      pending.timeout = setTimeout(function() {
        if (!pending || pending.id !== id) return;
        const recoveryArrived = pending.generation !== recoveryGeneration;
        cancelPending();
        state.waitingForRecovery = true;
        if (recoveryArrived) recover();
      }, 2000);
      window.AndroidKeyboard.showSpellingKeyboard(id, requestIme);
    } finally {
      checking = false;
    }
  }

  // Native checks ownership before touching WebView focus or opening the IME.
  window.__ebvSpellingKeyboardRequestCurrent = function(id) {
    return Boolean(pending && pending.id === id && activeInput() === pending.input &&
      document.activeElement === pending.input);
  };

  window.__ebvSpellingKeyboardResult = function(id, result) {
    if (!pending || pending.id !== id) return;
    const { input, state, requestIme, generation } = pending;
    cancelPending();
    if (activeInput() !== input) {
      checkAndShowKeyboard();
      return;
    }
    if (result === 'deferred') {
      if (requestIme) state.attempts--;
      state.waitingForRecovery = true;
      // Window readiness may arrive before this deferred acknowledgement.
      if (generation !== recoveryGeneration) recover();
      return;
    }
    if (result === 'rejected') {
      state.waitingForRecovery = true;
      return;
    }
    state.episode = recoveryGeneration;
    state.nativeHandled = true;
    if (result === 'shown' || result === 'hardware-ready') state.imeHandled = true;
    if (canFocus(input)) focusInput(input);
    if (result === 'not-shown' && state.attempts < 2) {
      state.retryTimer = setTimeout(function() {
        if (activeInput() !== input || states.get(input) !== state || state.imeHandled) return;
        state.nativeHandled = false;
        checkAndShowKeyboard();
      }, 350);
    }
  };

  function recover() {
    recoveryGeneration++;
    checkAndShowKeyboard();
  }

  new MutationObserver(checkAndShowKeyboard).observe(document, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'disabled']
  });
  window.addEventListener('focusin', checkAndShowKeyboard);
  window.addEventListener('pageshow', recover);
  window.addEventListener('focus', recover);
  document.addEventListener('visibilitychange', function() {
    if (document.visibilityState === 'hidden') cancelPending();
    else recover();
  });
  window.addEventListener('ebv-native-lifecycle', function(e) {
    const type = e.detail && e.detail.type;
    if (type === 'activity-on-pause' || type === 'webview-on-pause') {
      paused = true;
      cancelPending();
    } else if (type === 'activity-on-resume' || type === 'webview-on-resume' ||
      type === 'window-focus-gained' || type === 'keyboard-configuration-changed') {
      if (type !== 'keyboard-configuration-changed') paused = false;
      recover();
    } else if (type === 'window-focus-lost') {
      cancelPending();
    }
  });
  checkAndShowKeyboard();
})();
