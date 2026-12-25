/**
 * The challenge view: one message, one prediction, one real reply.
 * It drives the same session as the wire view (window.protocolLab, from labs.js), so every
 * message it sends is also in the Explore transcript.
 */
(() => {
  const { KINDS, SETS, classify, answers, buildMessage, challengeById } = window.LabChallenges;
  const lab = window.protocolLab;
  const $ = (id) => document.getElementById(id);
  const labelOf = (kind) => (KINDS.find((k) => k.id === kind) || {}).label;
  /** Lower-case the first letter only: "isError" and "JSON-RPC" must keep their spelling. */
  const midSentence = (text) => text.charAt(0).toLowerCase() + text.slice(1);

  const game = { set: null, index: 0, results: [], busy: false, run: 0 };

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function button(text, className, onClick) {
    const element = node('button', className, text);
    element.type = 'button';
    element.addEventListener('click', onClick);
    return element;
  }

  // ---------------------------------------------------------------- views

  function setView(view) {
    const exploring = view === 'explore';
    $('explore-view').hidden = !exploring;
    $('challenge-view').hidden = exploring;
    document.body.classList.toggle('exploring', exploring);
    $('tab-challenge').setAttribute('aria-pressed', String(!exploring));
    $('tab-explore').setAttribute('aria-pressed', String(exploring));
  }

  $('tab-challenge').addEventListener('click', () => setView('challenge'));
  $('tab-explore').addEventListener('click', () => setView('explore'));

  // ---------------------------------------------------------------- picking a server

  function renderPicker() {
    const card = $('challenge-card');
    card.replaceChildren(
      node('h1', 'ch-title', 'What will the server answer?'),
      node('p', 'ch-lead', 'You see a message, you predict the reply, then a real MCP server answers.'),
    );
    const list = node('div', 'ch-servers');
    for (const set of SETS) {
      const choice = button('', 'ch-server', () => start(set));
      choice.dataset.lab = set.labId;
      choice.append(node('strong', '', set.name), node('span', '', set.about), node('span', 'ch-count', `${set.challenges.length} messages`));
      list.append(choice);
    }
    card.append(list);
  }

  async function start(set, index = 0) {
    Object.assign(game, { set, index, results: [], busy: true });
    const run = ++game.run;
    $('challenge-card').replaceChildren(node('p', 'ch-lead', `Starting the ${set.name} server…`));
    await lab.selectLab(set.labId);
    const ready = await lab.ready();
    if (run !== game.run) return;
    game.busy = false;
    if (ready) return renderQuestion();
    $('challenge-card').replaceChildren(
      node('h1', 'ch-title', `The ${set.name} server did not start`),
      node('p', 'ch-lead', lab.hint()),
      button('Choose another server', 'btn btn-primary', renderPicker),
    );
  }

  // ---------------------------------------------------------------- one question

  function progress() {
    const row = node('div', 'ch-progress');
    row.append(node('span', '', `${game.index + 1} of ${game.set.challenges.length}`));
    const dots = node('span', 'ch-dots');
    dots.setAttribute('aria-hidden', 'true');
    game.set.challenges.forEach((_, i) => {
      const result = game.results[i];
      dots.append(node('i', result ? (result.right ? 'right' : result.right === false ? 'wrong' : 'skipped') : i === game.index ? 'now' : ''));
    });
    row.append(dots, button('Change server', 'ch-link', () => { game.run++; renderPicker(); }));
    return row;
  }

  function renderQuestion() {
    const challenge = game.set.challenges[game.index];
    const preview = challenge.method + (challenge.params ? '\n' + JSON.stringify(challenge.params, null, 2) : '');
    const options = node('div', 'ch-options');
    options.setAttribute('role', 'group');
    options.setAttribute('aria-labelledby', 'ch-ask');
    for (const kind of KINDS) {
      const option = button(kind.label, 'ch-option', () => answer(kind.id));
      option.dataset.kind = kind.id;
      options.append(option);
    }
    const ask = node('h2', 'ch-ask', 'What comes back?');
    ask.id = 'ch-ask';
    const story = node('h1', 'ch-title', challenge.story);
    story.tabIndex = -1;
    const outcome = node('div', 'ch-outcome');
    outcome.id = 'ch-outcome';
    outcome.setAttribute('aria-live', 'polite');
    $('challenge-card').replaceChildren(progress(), story, node('pre', 'ch-message', preview), ask, options, outcome);
    if (game.index > 0) story.focus({ preventScroll: true });
  }

  /** Send the message and wait for the server's own answer to it. */
  function exchange(challenge) {
    const message = buildMessage(challenge, lab.nextId());
    return new Promise((resolve) => {
      const finish = (outcome) => {
        clearTimeout(timer);
        window.removeEventListener('lab:entry', onEntry);
        resolve(outcome);
      };
      // Silence IS the answer to a notification, so it only needs a moment; a request gets longer.
      const timer = setTimeout(
        () => finish(challenge.notification ? { kind: 'none' } : { kind: null, note: 'The server did not answer within 10 seconds.' }),
        challenge.notification ? 1200 : 10000,
      );
      const onEntry = ({ detail: entry }) => {
        if (entry.direction === 'up' && entry.message && answers(entry.message, message)) {
          const kind = classify(entry.message);
          if (kind === 'asks' && entry.message.method) {
            // Legacy elicitation: the tool call hangs until someone answers, so decline politely.
            lab.send({ jsonrpc: '2.0', id: entry.message.id, result: { action: 'decline' } }, true);
            return finish({ kind, reply: entry.message });
          }
          return finish({ kind, reply: entry.message });
        }
        if (entry.status >= 400 && entry.replyTo === message.id) finish({ kind: null, note: entry.text });
      };
      window.addEventListener('lab:entry', onEntry);
      lab.send(message, true).then((sent) => {
        if (sent === false) finish({ kind: null, note: lab.hint() });
      });
    });
  }

  async function answer(guess) {
    if (game.busy) return;
    game.busy = true;
    const run = game.run;
    const challenge = game.set.challenges[game.index];
    const options = [...document.querySelectorAll('.ch-option')];
    // Keyboard users lose their place when the options lock; mouse and touch users do not.
    const byKeyboard = Boolean(document.activeElement && document.activeElement.matches('.ch-option:focus-visible'));
    options.forEach((option) => { option.disabled = true; });
    options.find((option) => option.dataset.kind === guess).classList.add('picked');
    $('ch-outcome').replaceChildren(node('p', 'ch-lead', 'Sent. Waiting for the server…'));

    const outcome = await exchange(challenge);
    if (run !== game.run) return;
    lab.hideHelpers();
    const right = outcome.kind ? outcome.kind === guess : null;
    game.results[game.index] = { challenge, guess, actual: outcome.kind, right };
    options.forEach((option) => {
      if (option.dataset.kind === outcome.kind) option.classList.add('actual');
    });
    document.querySelector('.ch-progress').replaceWith(progress());
    renderOutcome(challenge, outcome, right, byKeyboard);
    game.busy = false;
  }

  function renderOutcome(challenge, outcome, right, byKeyboard) {
    const parts = [];
    if (right === null) {
      parts.push(node('h2', 'ch-verdict', 'No verdict on this one'), node('p', '', `${outcome.note} It does not count towards your score.`));
    } else {
      parts.push(node('h2', `ch-verdict ${right ? 'right' : 'wrong'}`, right ? 'Yes, you called it' : `Not this time: ${midSentence(labelOf(outcome.kind))}`));
      parts.push(node('p', '', outcome.kind === challenge.expected
        ? challenge.why
        : 'The server answered differently from what this lab describes, so trust the reply below over the notes.'));
    }
    if (outcome.reply) {
      const details = node('details', 'ch-reply');
      details.append(node('summary', '', 'See the real reply'), node('pre', 'ch-message', JSON.stringify(outcome.reply, null, 2)));
      parts.push(details);
    }
    const last = game.index === game.set.challenges.length - 1;
    const next = button(last ? 'See my score' : 'Next message', 'btn btn-primary ch-next', () => {
      if (last) return renderSummary();
      game.index++;
      renderQuestion();
    });
    parts.push(next);
    $('ch-outcome').replaceChildren(...parts);
    if (byKeyboard) next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
  }

  // ---------------------------------------------------------------- the end

  function renderSummary() {
    const scored = game.results.filter((result) => result.right !== null);
    const right = scored.filter((result) => result.right).length;
    const missed = scored.filter((result) => !result.right);
    const card = $('challenge-card');
    card.replaceChildren(node('h1', 'ch-title', `You predicted ${right} of ${scored.length}`));
    if (missed.length === 0) card.append(node('p', 'ch-lead', scored.length ? 'Every reply was what you expected.' : 'The server gave no usable replies this time.'));
    else {
      card.append(node('h2', 'ch-ask', 'Worth another look'));
      const list = node('ul', 'ch-missed');
      for (const { challenge, guess, actual } of missed) {
        const item = node('li');
        item.append(node('strong', '', challenge.story), node('span', '', `You said “${labelOf(guess)}”. It was “${labelOf(actual)}”.`));
        list.append(item);
      }
      card.append(list);
    }
    const actions = node('div', 'ch-actions');
    const other = SETS.find((set) => set !== game.set);
    actions.append(
      button(`Try the ${other.name} server`, 'btn btn-primary', () => start(other)),
      button('Play again', 'btn', () => start(game.set)),
    );
    card.append(actions);
  }

  setView('challenge');
  // labs.html?challenge=<id> comes from the exam review: open that one message straight away.
  const linked = challengeById(new URLSearchParams(location.search).get('challenge'));
  if (linked) start(linked.set, linked.index);
  else renderPicker();
})();
