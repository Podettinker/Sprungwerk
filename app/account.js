'use strict';

window.sprungwerkAccountReady = (async function installAccount() {
  const params = new URLSearchParams(location.search);
  if (!['http:', 'https:'].includes(location.protocol) || !window.supabase) return;
  const pendingInvite = 'sprungwerk-auth-invite';
  if (params.has('account')) {
    try {
      const invite = JSON.parse(localStorage.getItem(pendingInvite));
      localStorage.removeItem(pendingInvite);
      if (!params.has('room') && /^[A-F0-9]{6}$/i.test(invite?.code) && Date.now() < invite.expires) {
        const url = new URL(location.href);
        url.searchParams.set('room', invite.code);
        history.replaceState(history.state, '', url);
        params.set('room', invite.code);
      }
    } catch {
      // The callback still works if browser storage is unavailable.
    }
  }
  const invited = params.has('room');
  const get = id => document.getElementById(id);
  const dialog = get('account-dialog');
  const login = get('account-login');
  const signedIn = get('account-signed-in');
  const profile = get('account-profile');
  const settings = get('account-settings');
  const statistics = get('account-statistics');
  const backToProfile = get('account-back-to-profile');
  const registration = get('account-register');
  const choices = get('account-choices');
  const loginChoice = get('account-show-login');
  const registerChoice = get('account-show-register');
  let registering = false;
  const status = get('account-status');
  const name = get('account-name');
  const password = get('account-password');
  const trigger = get('account-toggle');
  const menu = get('account-menu');
  const menuStatus = get('account-menu-status');
  let accountView = 'profile';
  const callback = params.has('account');
  const recovery = params.get('account') === 'recovery';
  const callbackError = params.has('error') || new URLSearchParams(location.hash.slice(1)).has('error');
  let client;
  let user = null;

  function renderAccountMode() {
    choices.hidden = Boolean(user);
    signedIn.hidden = !user;
    profile.hidden = accountView !== 'profile';
    settings.hidden = accountView !== 'settings';
    statistics.hidden = accountView !== 'statistics';
    login.hidden = Boolean(user) || registering;
    registration.hidden = Boolean(user) || !registering;
    loginChoice.setAttribute('aria-pressed', String(!registering));
    registerChoice.setAttribute('aria-pressed', String(registering));
    get('account-title').textContent = user ? {profile: 'Your profile', settings: 'Settings', statistics: 'Player statistics'}[accountView]
      : registering ? 'Create account' : 'Log in';
  }

  let eloRequest = 0;
  let loadedAccount = null;
  async function loadElo(token, accountId) {
    const attempt = ++eloRequest;
    const ratings = get('account-ratings');
    const stats = get('account-player-stats');
    try {
      const response = await fetch('/api/account-rating', {
        headers: {Authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(6000)
      });
      const {elos, playerId} = await response.json();
      if (attempt !== eloRequest || user?.id !== accountId) return;
      if (!response.ok || !elos) throw new Error();
      renderSizeRatings(ratings, elos);
      stats.hidden = !playerId;
      stats.onclick = () => showStatistics(playerId, stats);
    } catch {
      if (attempt === eloRequest && user?.id === accountId) ratings.textContent = 'Ratings unavailable.';
    }
  }

  window.addEventListener('sprungwerk-elo', () => {
    if (user && sessionToken) void loadElo(sessionToken, user.id);
  });

  function moveHints(fallback) {
    if (!user) return null;
    const saved = user.user_metadata?.move_hints;
    if (typeof saved === 'boolean') return saved;
    if (typeof fallback === 'boolean') return fallback;
    try {
      return JSON.parse(localStorage.getItem('sprungwerk.moveHints')) !== false;
    } catch {
      return true;
    }
  }

  function showUser(next, token) {
    user = next || null;
    sessionToken = token || null;
    get('account-move-hints').checked = moveHints() ?? true;
    window.dispatchEvent(new Event('sprungwerk-user-change'));
    if (dialog.open && user && accountView === 'profile') void loadAchievements();
    else achievementRequest++;
    if (loadedAccount !== (user?.id ?? null)) {
      loadedAccount = user?.id ?? null;
      eloRequest++;
      get('account-ratings').replaceChildren();
      get('account-player-stats').hidden = true;
      if (user && token) void loadElo(token, user.id);
    }
    const displayName = typeof user?.user_metadata?.display_name === 'string' ? user.user_metadata.display_name : '';
    if (user) registering = false;
    renderAccountMode();
    if (user) {
      password.value = '';
      get('account-identity').textContent = user.email || '';
      if (document.activeElement !== name) name.value = displayName;
    }
    trigger.textContent = user ? (displayName || 'My account') : 'Log in';
    if (user) {
      trigger.setAttribute('aria-controls', menu.id);
      trigger.setAttribute('aria-expanded', String(!menu.hidden));
    } else {
      closeMenu(menu.contains(document.activeElement));
      trigger.removeAttribute('aria-controls');
      trigger.removeAttribute('aria-expanded');
    }
    if (invited) {
      get('invite-identity').textContent = user ? 'Signed in as ' + (displayName || 'Player') : 'You can log in before joining.';
      get('invite-account').hidden = Boolean(user);
    }
  }

  async function submit(button, run, success, feedback = status) {
    if (button.disabled) return;
    button.disabled = true;
    feedback.textContent = '';
    try {
      const result = await run();
      const {error} = result;
      if (error) {
        feedback.textContent = error.code === 'over_email_send_rate_limit'
          ? 'The email sending limit has been reached. Try again later.'
          : error.status === 429 ? 'Too many requests. Try again later.'
          : 'That did not work. ' + error.message;
        return null;
      }
      feedback.textContent = typeof success === 'function' ? success(result.data) : success;
      return result;
    } catch {
      feedback.textContent = 'Connection failed. Try again.';
    } finally {
      button.disabled = false;
    }
  }

  let achievementRequest = 0;
  let sessionToken = null;

  async function loadAchievements() {
    const attempt = ++achievementRequest;
    if (typeof medalTotals === 'undefined') {
      await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, {once: true}));
      if (attempt !== achievementRequest) return;
    }
    let records = {};
    try {
      records = JSON.parse(localStorage.getItem('sprungwerk.mobileEditionRecords')) || {};
    } catch {
      // The profile remains available without local records.
    }
    const totals = medalTotals(records);
    for (const [index, color] of ['gold', 'silver', 'bronze'].entries()) {
      get('profile-' + color).textContent = totals[index];
    }
    const first = get('profile-first');
    first.textContent = '—';
    const maps = get('profile-map-list');
    maps.hidden = true;
    maps.onclick = null;
    if (!user || !sessionToken) return;
    try {
      const response = await fetch('/api/account-achievements', {
        headers: {Authorization: 'Bearer ' + sessionToken}, signal: AbortSignal.timeout(6000)
      });
      const {firstPlaces, playerId} = await response.json();
      if (!response.ok || !Number.isInteger(firstPlaces)) throw new Error();
      if (attempt === achievementRequest) {
        first.textContent = firstPlaces;
        if (firstPlaces > 0 && playerId) {
          maps.hidden = false;
          maps.onclick = () => showStatistics(playerId, maps);
        }
      }
    } catch {
      if (attempt === achievementRequest) first.textContent = 'Unavailable';
    }
  }

  function closeMenu(restoreFocus = false) {
    menu.hidden = true;
    if (user) trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus();
  }

  function openAccount(view = 'profile') {
    accountView = view;
    status.textContent = '';
    renderAccountMode();
    if (!dialog.open) dialog.showModal();
    if (user && view === 'profile') {
      void loadAchievements();
      if (sessionToken) void loadElo(sessionToken, user.id);
    }
  }

  function showStatistics(playerId, source) {
    statistics.append(get('player-profile-content'));
    openAccount('statistics');
    dialog.scrollTop = 0;
    backToProfile.focus();
    backToProfile.onclick = () => {
      accountView = 'profile';
      renderAccountMode();
      source.focus();
    };
    void renderPlayerProfile(playerId, {token: sessionToken, showMaps: source.id === 'profile-map-list'});
  }

  function finishLogin() {
    if (dialog.open) dialog.close();

  }

  function redirectUrl(action = '1') {
    const redirect = new URL('/', location.origin);
    redirect.searchParams.set('account', action);
    try {
      const code = params.get('room');
      if (/^[A-F0-9]{6}$/i.test(code)) {
        localStorage.setItem(pendingInvite, JSON.stringify({code, expires: Date.now() + 30 * 60_000}));
      } else {
        localStorage.removeItem(pendingInvite);
      }
    } catch {
      // Sign-in remains available without the invitation callback.
    }
    return redirect.href;
  }

  function chooseMode(next) {
    registering = next;
    status.textContent = '';
    renderAccountMode();
    get(next ? 'register-email' : 'account-email').focus();
  }

  try {
    const response = await fetch('/api/auth-config', {cache: 'no-store', signal: AbortSignal.timeout(6000)});
    if (!response.ok) return;
    const config = await response.json();
    client = window.supabase.createClient(config.url, config.publishableKey, {
      auth: {flowType: 'pkce', persistSession: true, autoRefreshToken: true}
    });
  } catch {
    return;
  }

  window.sprungwerkAccount = {
    async accessToken() {
      const {data} = await client.auth.getSession();
      return data.session?.access_token ?? null;
    },
    open: openAccount,
    moveHints,
    playerId: () => user?.id ?? null
  };
  window.dispatchEvent(new Event('sprungwerk-account-ready'));
  trigger.hidden = invited;
  trigger.addEventListener('click', () => {
    if (!user) {
      openAccount();
      return;
    }
    if (!menu.hidden) {
      closeMenu();
      return;
    }
    menuStatus.textContent = '';
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
  });
  document.addEventListener('click', event => {
    if (!menu.hidden && !trigger.parentElement.contains(event.target)) closeMenu();
  });
  trigger.parentElement.addEventListener('focusout', event => {
    if (!menu.hidden && event.relatedTarget && !trigger.parentElement.contains(event.relatedTarget)) closeMenu();
  });
  trigger.parentElement.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      closeMenu(true);
    }
  });
  get('account-view-profile').addEventListener('click', () => {
    closeMenu(true);
    openAccount('profile');
  });
  get('account-view-settings').addEventListener('click', () => {
    closeMenu(true);
    openAccount('settings');
  });
  if (invited) {
    const button = get('invite-account');
    button.disabled = false;
    button.addEventListener('click', () => window.sprungwerkAccount.open());
  }
  renderAccountMode();
  client.auth.onAuthStateChange((_event, session) => showUser(session?.user, session?.access_token));
  loginChoice.addEventListener('click', () => chooseMode(false));
  registerChoice.addEventListener('click', () => chooseMode(true));
  registration.addEventListener('submit', async event => {
    event.preventDefault();
    const email = get('register-email').value.trim();
    const signupPassword = get('register-password');
    const result = await submit(event.submitter, () => client.auth.signUp({
      email, password: signupPassword.value, options: {emailRedirectTo: redirectUrl()}
    }), data => data.session ? 'Your account is ready.' : 'Check your inbox and confirm your email address.');
    if (result) {
      signupPassword.value = '';
      get('account-email').value = email;
      if (result.data.session) finishLogin();
      else {
        registering = false;
        renderAccountMode();
      }
    }
  });
  login.addEventListener('submit', event => {
    event.preventDefault();
    const email = get('account-email').value.trim();
    if (event.submitter?.value === 'reset') {
      submit(event.submitter, () => client.auth.resetPasswordForEmail(email, {redirectTo: redirectUrl('recovery')}),
        'If an account exists for this address, you will receive a reset link.');
      return;
    }
    if (event.submitter?.value !== 'email') {
      if (!password.value) {
        status.textContent = 'Enter your password or request a login link.';
        password.focus();
        return;
      }
      submit(event.submitter || login.querySelector('button'), () => client.auth.signInWithPassword({
        email, password: password.value
      }), 'You are logged in.').then(result => {if (result?.data?.session) finishLogin();});
      return;
    }
    submit(event.submitter, () => client.auth.signInWithOtp({
      email,
      options: {emailRedirectTo: redirectUrl(), shouldCreateUser: false}
    }), 'Login link requested. Check your inbox.');
  });
  get('account-name-form').addEventListener('submit', event => {
    event.preventDefault();
    const displayName = name.value.trim();
    if (displayName.length < 2 || displayName.length > 24) {
      status.textContent = 'Your display name must be 2 to 24 characters.';
      return;
    }
    submit(event.submitter, () => client.auth.updateUser({data: {display_name: displayName}}), 'Display name saved.');
  });
  get('account-email-form').addEventListener('submit', event => {
    event.preventDefault();
    const field = get('profile-email');
    const email = field.value.trim();
    if (email.toLowerCase() === user?.email?.toLowerCase()) {
      status.textContent = 'You are already using this email address.';
      return;
    }
    submit(event.submitter, () => client.auth.updateUser({email}, {emailRedirectTo: redirectUrl()}),
      'Follow the links in your emails to confirm the change.').then(result => {if (result) field.value = '';});
  });
  get('account-password-form').addEventListener('submit', event => {
    event.preventDefault();
    const field = get('profile-password');
    submit(event.submitter, () => client.auth.updateUser({password: field.value}), 'Password changed.')
      .then(result => {if (result) field.value = '';});
  });
  get('account-preferences').addEventListener('submit', event => {
    event.preventDefault();
    const enabled = get('account-move-hints').checked;
    submit(event.submitter, () => client.auth.updateUser({data: {move_hints: enabled}}), 'Preference saved.');
  });
  get('account-play').addEventListener('click', () => dialog.close());
  get('account-logout').addEventListener('click', async event => {
    const result = await submit(event.currentTarget, () => client.auth.signOut({scope: 'local'}), '', menuStatus);
    if (result && !menu.hidden) closeMenu(true);
  });

  if (callback) {
    openAccount(recovery ? 'settings' : 'profile');
    status.textContent = 'Checking login…';
    const {data, error} = await client.auth.getSession();
    status.textContent = error || callbackError || !data.session
      ? 'Could not use the login link. Request a new one in this browser.'
      : recovery ? 'Set a new password.' : 'You are logged in.';
    if (!error && !callbackError && data.session) {
      if (recovery) {
        showUser(data.session.user, data.session.access_token);
        get('account-security').open = true;
        get('profile-password').focus();
      } else {
        finishLogin();
      }
    }
    const clean = new URL(location.href);
    for (const key of ['account', 'code', 'error', 'error_code', 'error_description']) clean.searchParams.delete(key);
    clean.hash = '';
    history.replaceState(history.state, '', clean);
  }
})();
