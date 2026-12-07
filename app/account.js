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
  const profile = get('account-profile');
  const registration = get('account-register');
  const choices = get('account-choices');
  const loginChoice = get('account-show-login');
  const registerChoice = get('account-show-register');
  let registering = false;
  const status = get('account-status');
  const name = get('account-name');
  const password = get('account-password');
  const triggers = [get('account-toggle')];
  const callback = params.has('account');
  const recovery = params.get('account') === 'recovery';
  const callbackError = params.has('error') || new URLSearchParams(location.hash.slice(1)).has('error');
  let client;
  let user = null;

  function renderAccountMode() {
    choices.hidden = Boolean(user);
    profile.hidden = !user;
    login.hidden = Boolean(user) || registering;
    registration.hidden = Boolean(user) || !registering;
    loginChoice.setAttribute('aria-pressed', String(!registering));
    registerChoice.setAttribute('aria-pressed', String(registering));
    get('account-title').textContent = user ? 'Dein Konto' : registering ? 'Konto erstellen' : 'Einloggen';
  }

  let eloRequest = 0;
  let loadedAccount = null;
  function paintElo(elo) {
    for (const id of ['account-elo', 'account-profile-elo']) {
      const field = get(id);
      field.hidden = !Number.isInteger(elo);
      field.textContent = Number.isInteger(elo) ? elo + ' Elo' : '';
    }
  }

  async function loadElo(token, accountId) {
    const attempt = ++eloRequest;
    try {
      const response = await fetch('/api/account-rating', {
        headers: {Authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(6000)
      });
      const {elo} = await response.json();
      if (attempt === eloRequest && user?.id === accountId) paintElo(elo);
    } catch {
      if (attempt === eloRequest && user?.id === accountId) paintElo(null);
    }
  }

  window.addEventListener('sprungwerk-elo', event => {
    if (!user || !Number.isInteger(event.detail)) return;
    eloRequest++;
    paintElo(event.detail);
  });

  function showUser(next, token) {
    user = next || null;
    if (loadedAccount !== (user?.id ?? null)) {
      loadedAccount = user?.id ?? null;
      eloRequest++;
      paintElo(null);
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
    for (const trigger of triggers) trigger.textContent = user ? (displayName || 'Mein Konto') : 'Einloggen';
    if (invited) {
      get('invite-identity').textContent = user ? 'Angemeldet als ' + (displayName || 'Spieler') : 'Du kannst dich vor dem Beitritt einloggen.';
      get('invite-account').textContent = user ? 'Mein Konto' : 'Einloggen';
    }
  }

  async function submit(button, run, success) {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = '';
    try {
      const result = await run();
      const {error} = result;
      if (error) {
        status.textContent = error.code === 'over_email_send_rate_limit'
          ? 'Das E-Mail-Versandlimit ist erreicht. Bitte versuche es später erneut.'
          : error.status === 429 ? 'Zu viele Anfragen. Bitte versuche es später erneut.'
          : 'Das hat nicht geklappt. ' + error.message;
        return null;
      }
      status.textContent = typeof success === 'function' ? success(result.data) : success;
      return result;
    } catch {
      status.textContent = 'Die Verbindung ist fehlgeschlagen. Bitte versuche es erneut.';
    } finally {
      button.disabled = false;
    }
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
    open() { if (!dialog.open) dialog.showModal(); }
  };
  window.dispatchEvent(new Event('sprungwerk-account-ready'));
  for (const trigger of triggers) {
    trigger.hidden = invited;
    trigger.addEventListener('click', () => {
      if (!dialog.open) dialog.showModal();
    });
  }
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
    }), data => data.session ? 'Dein Konto ist bereit.' : 'Schau in deinen Posteingang und bestätige deine E-Mail-Adresse.');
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
        'Falls ein Konto zu dieser Adresse existiert, erhältst du einen Link zum Zurücksetzen.');
      return;
    }
    if (event.submitter?.value !== 'email') {
      if (!password.value) {
        status.textContent = 'Gib dein Passwort ein oder fordere einen Anmeldelink an.';
        password.focus();
        return;
      }
      submit(event.submitter || login.querySelector('button'), () => client.auth.signInWithPassword({
        email, password: password.value
      }), 'Du bist angemeldet.').then(result => {if (result?.data?.session) finishLogin();});
      return;
    }
    submit(event.submitter, () => client.auth.signInWithOtp({
      email,
      options: {emailRedirectTo: redirectUrl(), shouldCreateUser: false}
    }), 'Anmeldelink angefordert. Schau in deinen Posteingang.');
  });
  get('account-name-form').addEventListener('submit', event => {
    event.preventDefault();
    const displayName = name.value.trim();
    if (displayName.length < 2 || displayName.length > 24) {
      status.textContent = 'Der Anzeigename muss 2 bis 24 Zeichen lang sein.';
      return;
    }
    submit(event.submitter, () => client.auth.updateUser({data: {display_name: displayName}}), 'Anzeigename gespeichert.');
  });
  get('account-email-form').addEventListener('submit', event => {
    event.preventDefault();
    const field = get('profile-email');
    const email = field.value.trim();
    if (email.toLowerCase() === user?.email?.toLowerCase()) {
      status.textContent = 'Das ist bereits deine aktuelle E-Mail-Adresse.';
      return;
    }
    submit(event.submitter, () => client.auth.updateUser({email}, {emailRedirectTo: redirectUrl()}),
      'Bestätige die Änderung über die Links in deinen E-Mails.').then(result => {if (result) field.value = '';});
  });
  get('account-password-form').addEventListener('submit', event => {
    event.preventDefault();
    const field = get('profile-password');
    submit(event.submitter, () => client.auth.updateUser({password: field.value}), 'Passwort geändert.')
      .then(result => {if (result) field.value = '';});
  });
  get('account-play').addEventListener('click', () => dialog.close());
  get('account-logout').addEventListener('click', event => {
    submit(event.currentTarget, () => client.auth.signOut({scope: 'local'}), 'Du bist abgemeldet.');
  });

  if (callback) {
    dialog.showModal();
    status.textContent = 'Anmeldung wird geprüft …';
    const {data, error} = await client.auth.getSession();
    status.textContent = error || callbackError || !data.session
      ? 'Der Anmeldelink konnte nicht verwendet werden. Fordere in diesem Browser einen neuen an.'
      : recovery ? 'Lege jetzt ein neues Passwort fest.' : 'Du bist angemeldet.';
    if (!error && !callbackError && data.session) {
      if (recovery) {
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
