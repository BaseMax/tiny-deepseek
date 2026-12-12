'use strict';

(() => {
  const byId = (id) => document.getElementById(id);
  const view = {
    chip: byId('chip'),
    chipLabel: byId('chip-label'),
    welcome: byId('welcome'),
    thread: byId('thread'),
    form: byId('composer'),
    prompt: byId('prompt'),
    send: byId('send'),
    halt: byId('halt'),
    fresh: byId('fresh'),
    optionsToggle: byId('options-toggle'),
    options: byId('options'),
    limit: byId('limit'),
    persona: byId('persona'),
  };

  const STORE = 'tiny-deepseek.conversation';
  let turns = [];
  let abort = null;
  let composing = false;
  let health = { state: 'checking', label: 'Checking the engine' };
  let healthTimer = 0;

  const escapeHtml = (text) => text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  const emphasise = (html) => html
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/\*(?=[^\s*])([^*]*?[^\s*])??\*/g, (whole) => '<em>' + whole.slice(1, -1) + '</em>')
    .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>');

  const renderInline = (source) => {
    const kept = [];
    const keep = (html) => '\u0000' + (kept.push(html) - 1) + '\u0000';
    let text = source.replace(/\u0000/g, '');

    text = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (whole, ticks, body) =>
      keep('<code>' + escapeHtml(body.replace(/^ (.*) $/, '$1')) + '</code>'));

    text = escapeHtml(text);

    text = text.replace(/\[([^\]\n]+)\]\((https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)\)/gi, (whole, label, url) =>
      keep('<a href="' + url + '" target="_blank" rel="noopener noreferrer nofollow">' + emphasise(label) + '</a>'));

    const restore = (html) => html.replace(/\u0000(\d+)\u0000/g, (whole, index) => restore(kept[Number(index)]));
    return restore(emphasise(text));
  };

  const matchFence = (line) => /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/.exec(line);
  const matchHeading = (line) => /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
  const isRule = (line) => /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
  const isQuote = (line) => /^ {0,3}>/.test(line);
  const indentOf = (line) => line.length - line.trimStart().length;

  const matchItem = (line) => {
    const found = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
    if (!found || isRule(line)) return null;
    const ordered = /\d/.test(found[2]);
    return { indent: found[1].length, ordered, start: ordered ? parseInt(found[2], 10) : 1, text: found[3] };
  };

  const interrupts = (line) => {
    const item = matchItem(line);
    return Boolean(matchFence(line) || matchHeading(line) || isRule(line) || isQuote(line) ||
      (item && (!item.ordered || item.start === 1)));
  };

  const codeBlock = (language, body) =>
    '<div class="code"><div class="code-head"><span>' + escapeHtml(language || 'code') +
    '</span><button type="button" class="copy">Copy</button></div><pre><code>' +
    escapeHtml(body) + '</code></pre></div>';

  const renderList = (lines, from) => {
    const first = matchItem(lines[from]);
    const items = [];
    let index = from;

    while (index < lines.length) {
      const line = lines[index];
      const item = matchItem(line);
      const nested = indentOf(line) >= first.indent + 2;

      if (line.trim() === '') {
        let ahead = index + 1;
        while (ahead < lines.length && lines[ahead].trim() === '') ahead += 1;
        if (ahead >= lines.length) break;
        const next = matchItem(lines[ahead]);
        const sibling = next && next.indent <= first.indent + 1 && next.ordered === first.ordered;
        if (!sibling && indentOf(lines[ahead]) < first.indent + 2) break;
        items[items.length - 1].rest.push('');
      } else if (item && !nested) {
        if (item.ordered !== first.ordered) break;
        items.push({ text: item.text, rest: [] });
      } else if (nested) {
        items[items.length - 1].rest.push(line);
      } else if (!interrupts(line) && lines[index - 1].trim() !== '') {
        items[items.length - 1].rest.push(line);
      } else {
        break;
      }
      index += 1;
    }

    const body = items.map(({ text, rest }) => {
      const filled = rest.filter((line) => line.trim() !== '');
      const margin = filled.length ? Math.min(...filled.map(indentOf)) : 0;
      const inner = renderMarkdown([text, ...rest.map((line) => line.slice(margin))].join('\n'));
      return '<li>' + inner.replace(/^<p>([\s\S]*?)<\/p>/, '$1') + '</li>';
    }).join('');

    const tag = first.ordered ? 'ol' : 'ul';
    const start = first.ordered && first.start !== 1 ? ' start="' + first.start + '"' : '';
    return { html: '<' + tag + start + '>' + body + '</' + tag + '>', next: index };
  };

  function renderMarkdown(source) {
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let index = 0;

    while (index < lines.length) {
      const line = lines[index];
      const fence = matchFence(line);
      const heading = matchHeading(line);

      if (line.trim() === '') {
        index += 1;
      } else if (fence) {
        const marker = fence[1];
        const indent = indentOf(line);
        const body = [];
        index += 1;
        while (index < lines.length) {
          const closing = lines[index].trim();
          if (closing.length >= marker.length && closing === marker[0].repeat(closing.length)) break;
          body.push(lines[index].slice(Math.min(indent, indentOf(lines[index]))));
          index += 1;
        }
        index += 1;
        out.push(codeBlock(fence[2], body.join('\n')));
      } else if (heading) {
        const level = Math.min(heading[1].length + 2, 6);
        out.push('<h' + level + '>' + renderInline(heading[2]) + '</h' + level + '>');
        index += 1;
      } else if (isRule(line)) {
        out.push('<hr>');
        index += 1;
      } else if (isQuote(line)) {
        const quoted = [];
        while (index < lines.length && isQuote(lines[index])) {
          quoted.push(lines[index].replace(/^ {0,3}> ?/, ''));
          index += 1;
        }
        out.push('<blockquote>' + renderMarkdown(quoted.join('\n')) + '</blockquote>');
      } else if (matchItem(line)) {
        const list = renderList(lines, index);
        out.push(list.html);
        index = list.next;
      } else {
        const paragraph = [line];
        index += 1;
        while (index < lines.length && lines[index].trim() !== '' && !interrupts(lines[index])) {
          paragraph.push(lines[index]);
          index += 1;
        }
        out.push('<p>' + renderInline(paragraph.join('\n')).replace(/\n/g, '<br>') + '</p>');
      }
    }
    return out.join('');
  }

  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const clock = (ms) => {
    const total = Math.floor(ms / 1000);
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  };

  const nearBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
  const toBottom = () => window.scrollTo({ top: document.documentElement.scrollHeight });

  const paintChip = () => {
    const shown = abort ? { state: 'busy', label: 'Writing an answer' } : health;
    if (view.chip.dataset.state !== shown.state) view.chip.dataset.state = shown.state;
    if (view.chipLabel.textContent !== shown.label) view.chipLabel.textContent = shown.label;
  };

  const checkHealth = async () => {
    clearTimeout(healthTimer);
    try {
      const reply = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (reply.ok) health = { state: 'ready', label: 'Ready for questions' };
      else if (reply.status === 503) health = { state: 'loading', label: 'Loading the model' };
      else if (reply.status === 502 || reply.status === 504) health = { state: 'offline', label: 'Engine not running yet' };
      else if (reply.status === 401) health = { state: 'offline', label: 'Please reload and sign in' };
      else health = { state: 'offline', label: 'Engine error ' + reply.status };
    } catch (error) {
      health = error.name === 'TimeoutError'
        ? { state: 'loading', label: 'Engine is slow to reply' }
        : { state: 'offline', label: 'Engine unreachable' };
    }
    paintChip();
    healthTimer = setTimeout(checkHealth, health.state === 'ready' ? 20000 : 5000);
  };

  const save = () => {
    try {
      localStorage.setItem(STORE, JSON.stringify(turns));
    } catch (error) {
      console.warn(error);
    }
  };

  const load = () => {
    try {
      const stored = JSON.parse(localStorage.getItem(STORE) || '[]');
      return Array.isArray(stored) ? stored.filter((turn) => turn && typeof turn.question === 'string') : [];
    } catch (error) {
      return [];
    }
  };

  const addTurn = (question) => {
    const item = element('li', 'turn');
    const asked = element('p', 'question');
    asked.append(element('span', 'visually-hidden', 'You asked: '), question);
    const answer = element('article', 'answer');
    answer.setAttribute('aria-label', 'Answer');
    const waiting = element('div', 'waiting');
    const thought = element('details', 'thought');
    const thoughtText = element('div');
    thought.append(element('summary', '', 'Model reasoning'), thoughtText);
    thought.hidden = true;
    const prose = element('div', 'prose');
    waiting.hidden = true;
    answer.append(waiting, thought, prose);
    item.append(asked, answer);
    view.thread.append(item);
    view.welcome.hidden = true;
    return { answer, waiting, thought, thoughtText, prose };
  };

  const addStats = (parts, stats) => {
    if (!stats) return;
    const list = element('ul', 'stats');
    list.setAttribute('aria-label', 'Answer statistics');
    const entries = [stats.tokens + (stats.tokens === 1 ? ' token' : ' tokens'), stats.seconds.toFixed(1) + ' seconds'];
    if (stats.rate) entries.push(stats.rate.toFixed(2) + ' tok/s');
    if (stats.first) entries.push('first token after ' + stats.first.toFixed(1) + ' s');
    if (stats.note) entries.push(stats.note);
    entries.forEach((entry) => list.append(element('li', '', entry)));
    parts.answer.append(list);
  };

  const addProblem = (parts, message) => {
    const line = element('p', 'problem', message);
    line.setAttribute('role', 'alert');
    parts.answer.append(line);
  };

  const conversation = () => {
    const messages = [];
    const persona = view.persona.value.trim();
    if (persona) messages.push({ role: 'system', content: persona });
    turns.forEach((turn) => {
      if (!turn.reply) return;
      messages.push({ role: 'user', content: turn.question }, { role: 'assistant', content: turn.reply });
    });
    return messages;
  };

  async function* readEvents(body) {
    const reader = body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? '\n\n' : value;
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop();
      for (const event of events) {
        const data = event.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n');
        if (data) yield data;
      }
      if (done) return;
    }
  }

  const failureText = async (reply) => {
    try {
      const payload = await reply.json();
      const message = payload.error?.message || payload.message;
      if (message) return 'The engine said: ' + message;
    } catch (error) {
      console.warn(error);
    }
    return 'The request failed with status ' + reply.status + '.';
  };

  const setBusy = (busy) => {
    view.halt.hidden = !busy;
    view.send.hidden = busy;
    view.fresh.disabled = busy;
    view.thread.setAttribute('aria-busy', String(busy));
    paintChip();
  };

  const ask = async (question) => {
    const parts = addTurn(question);
    const messages = [...conversation(), { role: 'user', content: question }];
    const limit = Math.min(8192, Math.max(16, parseInt(view.limit.value, 10) || 512));
    const started = performance.now();
    let firstAt = 0;
    let lastAt = 0;
    let chunks = 0;
    let usage = null;
    let reply = '';
    let reasoning = '';
    let finish = '';
    let problem = '';
    let finished = false;
    let frame = 0;

    const headline = element('strong');
    const reassurance = element('span', '', 'This model runs on the CPU at about one token per second, so the first words can take a while. Nothing is stuck.');
    headline.setAttribute('aria-hidden', 'true');
    parts.waiting.append(headline, reassurance);
    parts.waiting.hidden = false;
    const tick = () => {
      headline.textContent = 'Reading your question… ' + clock(performance.now() - started);
    };
    tick();
    const ticker = setInterval(tick, 500);

    const paint = () => {
      frame = 0;
      const follow = nearBottom();
      parts.prose.innerHTML = renderMarkdown(reply);
      parts.thought.hidden = !reasoning;
      parts.thoughtText.textContent = reasoning;
      if (follow) toBottom();
    };

    abort = new AbortController();
    setBusy(true);
    toBottom();

    try {
      const response = await fetch('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        signal: abort.signal,
        body: JSON.stringify({
          model: 'deepseek-v4-flash',
          messages,
          max_tokens: limit,
          stream: true,
          stream_options: { include_usage: true },
        }),
      });
      if (!response.ok || !response.body) throw new Error(await failureText(response));

      for await (const data of readEvents(response.body)) {
        if (data === '[DONE]') {
          finished = true;
          break;
        }
        const payload = JSON.parse(data);
        if (payload.error) throw new Error('The engine said: ' + (payload.error.message || 'unknown error'));
        if (payload.usage) usage = payload.usage;
        const choice = payload.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finish = choice.finish_reason;
        const text = choice.delta?.content || '';
        const inner = choice.delta?.reasoning_content || '';
        if (!text && !inner) continue;
        lastAt = performance.now();
        if (!firstAt) {
          firstAt = lastAt;
          clearInterval(ticker);
          parts.waiting.hidden = true;
        }
        chunks += 1;
        reply += text;
        reasoning += inner;
        if (!frame) frame = requestAnimationFrame(paint);
      }
      if (!finished && !finish) problem = 'The connection closed before the answer was complete.';
    } catch (error) {
      if (error.name !== 'AbortError') {
        problem = error instanceof TypeError ? 'Could not reach the engine. Check that it is running.' : error.message;
      }
    }

    const stopped = abort.signal.aborted;
    clearInterval(ticker);
    cancelAnimationFrame(frame);
    parts.waiting.hidden = true;
    paint();
    abort = null;

    const tokens = usage?.completion_tokens ?? chunks;
    const stats = tokens ? {
      tokens,
      seconds: (performance.now() - started) / 1000,
      first: (firstAt - started) / 1000,
      rate: chunks > 1 && lastAt - firstAt > 0 ? (tokens - 1) / ((lastAt - firstAt) / 1000) : 0,
      note: stopped ? 'stopped by you' : finish === 'length' ? 'length limit reached' : '',
    } : null;

    const follow = nearBottom();
    if (!reply && !problem) {
      parts.prose.textContent = stopped ? 'Stopped before any answer arrived.' : 'The model returned no visible answer.';
    }
    addStats(parts, stats);
    if (problem) addProblem(parts, problem);
    turns.push({ question, reply, reasoning, stats, problem });
    save();
    setBusy(false);
    if (follow) toBottom();
    checkHealth();
  };

  const restoreTurns = () => {
    turns = load();
    turns.forEach((turn) => {
      const parts = addTurn(turn.question);
      parts.prose.innerHTML = renderMarkdown(String(turn.reply || ''));
      parts.thought.hidden = !turn.reasoning;
      parts.thoughtText.textContent = turn.reasoning || '';
      addStats(parts, turn.stats);
      if (turn.problem) addProblem(parts, turn.problem);
    });
  };

  const fitPrompt = () => {
    view.prompt.style.height = 'auto';
    view.prompt.style.height = view.prompt.scrollHeight + 2 + 'px';
  };

  const submit = () => {
    const question = view.prompt.value.trim();
    if (!question || abort) return;
    view.prompt.value = '';
    fitPrompt();
    ask(question);
  };

  const copyText = async (text) => {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const holder = element('textarea', 'visually-hidden');
    holder.value = text;
    document.body.append(holder);
    holder.select();
    const copied = document.execCommand('copy');
    holder.remove();
    if (!copied) throw new Error('copy refused');
  };

  view.form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });

  view.prompt.addEventListener('compositionstart', () => {
    composing = true;
  });
  view.prompt.addEventListener('compositionend', () => {
    composing = false;
  });
  view.prompt.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (composing || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    submit();
  });
  view.prompt.addEventListener('input', fitPrompt);

  view.halt.addEventListener('click', () => {
    abort?.abort();
    view.prompt.focus();
  });

  view.fresh.addEventListener('click', () => {
    if (abort) return;
    turns = [];
    save();
    view.thread.replaceChildren();
    view.welcome.hidden = false;
    view.prompt.value = '';
    fitPrompt();
    window.scrollTo({ top: 0 });
    view.prompt.focus();
  });

  view.optionsToggle.addEventListener('click', () => {
    view.options.hidden = !view.options.hidden;
    view.optionsToggle.setAttribute('aria-expanded', String(!view.options.hidden));
  });

  view.welcome.addEventListener('click', (event) => {
    const starter = event.target.closest('.starter');
    if (!starter) return;
    view.prompt.value = starter.textContent;
    fitPrompt();
    view.prompt.focus();
  });

  view.thread.addEventListener('click', async (event) => {
    const button = event.target.closest('.copy');
    if (!button) return;
    try {
      await copyText(button.closest('.code').querySelector('code').textContent);
      button.textContent = 'Copied';
    } catch (error) {
      button.textContent = 'Copy failed';
    }
    setTimeout(() => {
      button.textContent = 'Copy';
    }, 1600);
  });

  restoreTurns();
  checkHealth();
})();
