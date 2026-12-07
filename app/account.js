'use strict';

(async function installAccount() {
  const params = new URLSearchParams(location.search);
  if (!['http:', 'https:'].includes(location.protocol) || params.has('room') || !window.supabase) return;
  const get = id => document.getElementById(id);
  const dialog = get('account-dialog');
  const login = get('account-login');
  const profile = get('account-profile');
  const status = get('account-status');
  const name = get('account-name');
  const triggers = [get('account-toggle'), get('mode-account')];
  const callback = params.has('account');
  const callbackError = params.has('error') || new URLSearchParams(location.hash.slice(1)).has('error');
  let client;
  let user = null;

  function showUser(next) {
    user = next || null;
    const displayName = typeof user?.user_metadata?.display_name === 'string' ? user.user_metadata.display_name : '';
    login.hidden = Boolean(user);
    profile.hidden = !user;
    if (user) {
      get('account-identity').textContent = user.email || '';
      if (document.activeElement !== name) name.value = displayName;
    }
    for (const trigger of triggers) trigger.textContent = user ? (displayName || 'Mein Konto') : 'Anmelden';
  }

  async function submit(button, run, success) {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = '';
    try {
      const {error} = await run();
      if (error) {
        status.textContent = error.status === 429
          ? 'Zu viele Anfragen. Bitte versuche es später erneut.'
          : 'Das hat nicht geklappt. ' + error.message;
        return;
      }
      status.textContent = success;
    } catch {
      status.textContent = 'Die Verbindung ist fehlgeschlagen. Bitte versuche es erneut.';
    } finally {
      button.disabled = false;
    }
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
    trigger.hidden = false;
    trigger.addEventListener('click', () => {
      if (!dialog.open) dialog.showModal();
    });
  }
  client.auth.onAuthStateChange((_event, session) => showUser(session?.user));
  login.addEventListener('submit', event => {
    event.preventDefault();
    const redirect = new URL('/', location.origin);
    redirect.searchParams.set('account', '1');
    submit(event.submitter, () => client.auth.signInWithOtp({
      email: get('account-email').value.trim(),
      options: {emailRedirectTo: redirect.href}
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
  get('account-logout').addEventListener('click', event => {
    submit(event.currentTarget, () => client.auth.signOut({scope: 'local'}), 'Du bist abgemeldet.');
  });

  if (callback) {
    dialog.showModal();
    status.textContent = 'Anmeldung wird geprüft …';
    const {data, error} = await client.auth.getSession();
    status.textContent = error || callbackError || !data.session
      ? 'Der Anmeldelink konnte nicht verwendet werden. Fordere in diesem Browser einen neuen an.'
      : 'Du bist angemeldet.';
    const clean = new URL(location.href);
    for (const key of ['account', 'code', 'error', 'error_code', 'error_description']) clean.searchParams.delete(key);
    clean.hash = '';
    history.replaceState(history.state, '', clean);
  }
})();
