/* global document, fetch, location, setTimeout */
const NAMES = { trumf: 'Trumf', oda: 'Oda' };
const PHASES = {
  idle: 'Venter på neste henting.',
  'waiting-app': 'Venter på at appen skal starte.',
  fetching: 'Henter …',
  login: 'Venter på innlogging.',
};
const STATES = {
  pending: 'ikke ferdig',
  done: 'hentet',
  login: 'må logges inn',
  bot: 'viser en robotsjekk. Hentingen er stoppet, og den omgås ikke.',
  blocked: 'blokkerer hentingen. Den er stoppet, og det prøves ikke igjen nå.',
  error: 'feilet',
};

const byId = (id) => document.getElementById(id);
const time = (iso) =>
  new Date(iso).toLocaleString('nb-NO', {
    timeZone: 'Europe/Oslo',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

let view = null;
let connecting = false;

async function showView(open) {
  byId('login').hidden = !open;
  if (!open) {
    view?.disconnect();
    view = null;
  } else if (!view && !connecting) {
    connecting = true;
    const { default: RFB } = await import('/novnc/core/rfb.js');
    view = new RFB(byId('view'), `ws://${location.host}/websockify`);
    view.scaleViewport = true;
    view.addEventListener('disconnect', () => (view = null));
    connecting = false;
  }
}

function render({ phase, next, lastSuccess, lastRun }) {
  byId('phase').textContent = PHASES[phase];
  byId('fetch').disabled = phase !== 'idle' && phase !== 'login';
  const shops = byId('shops');
  shops.replaceChildren(
    element('p', `Sist hentet alt: ${lastSuccess ? time(lastSuccess) : 'aldri'}`),
    element('p', `Neste henting: ${time(next)}`),
  );
  if (lastRun) {
    shops.append(element('h2', `Siste kjøring ${time(lastRun.started)}`));
    if (lastRun.error) {
      shops.append(element('p', lastRun.error, 'problem'));
    }
    for (const [id, shop] of Object.entries(lastRun.shops ?? {})) {
      const problem = shop.state === 'done' || shop.state === 'pending' ? '' : 'problem';
      shops.append(element('p', `${NAMES[id]}: ${STATES[shop.state]}`, problem));
      if (shop.fetched > 0) {
        const added = shop.created.length ? ` (${shop.created.join(', ')})` : '';
        shops.append(
          element(
            'p',
            `${shop.fetched} lest, ${shop.created.length} nye${added}, ${shop.existing} fantes fra før.`,
          ),
        );
      }
      if (shop.note) {
        shops.append(element('p', shop.note));
      }
      shop.errors.forEach((error) => shops.append(element('p', error, 'problem')));
    }
  }
  const needed = Object.entries(lastRun?.shops ?? {})
    .filter(([, shop]) => shop.state === 'login')
    .map(([id]) => NAMES[id]);
  byId('who').textContent =
    `Logg inn hos ${needed.join(' og ')} i vinduet under. Hentingen fortsetter av seg selv. Skjer ingenting, trykk «Hent nå».`;
}

async function poll() {
  try {
    const status = await (await fetch('/status')).json();
    render(status);
    await showView(status.phase === 'login');
  } catch {
    byId('phase').textContent = 'Får ikke kontakt med hentingen.';
    connecting = false;
  }
  setTimeout(poll, 3000);
}

byId('fetch').addEventListener('click', () => {
  byId('fetch').disabled = true;
  void fetch('/hent', { method: 'POST' });
});
void poll();
