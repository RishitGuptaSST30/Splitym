'use strict';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const toast = document.querySelector('#toast');
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const shortDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });
const fullDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const brand = '<div class="brand"><img class="brand-mark" src="/favicon.ico" width="35" height="35" alt="">Splitym</div>';
const icons = {
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  overview: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.3"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.3"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.3"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.3"/>',
  activity: '<path d="M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21zM8.5 8h7M8.5 12h7"/>',
  people: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 5a3 3 0 0 1 0 6m1 3a4 4 0 0 1 4 4v2"/>',
  invite: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M19 7v6m-3-3h6"/>',
  home: '<path d="m3 10 9-7 9 7v10h-6v-6H9v6H3z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  up: '<path d="M6 18 18 6M8 6h10v10"/>',
  down: '<path d="M18 6 6 18M6 8v10h10"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  cash: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
  swap: '<path d="M3 8h17m-4-4 4 4-4 4M21 16H4m4-4-4 4 4 4"/>',
  link: '<path d="m10 13 4-4m-6 5-2 2a3 3 0 0 0 4 4l4-4a3 3 0 0 0 0-4m2-2 2-2a3 3 0 0 0-4-4l-4 4a3 3 0 0 0 0 4"/>',
};
const groupInviteButton = `<button type="button" class="square-btn" data-action="invite" aria-label="Invite members" title="Invite members">${icon('invite')}</button>`;

let state;
let page = 'overview';
let activityFilter = 'all';
let activityPerson = 'all';
let toastTimer;
let activeReminder;
let lastOpener;
let updating = false;
let mutationVersion = 0;

function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}

function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function money(paise, signed = false) {
  const sign = paise < 0 ? '−' : signed && paise > 0 ? '+' : '';
  return sign + rupees.format(Math.abs(paise) / 100);
}

function parseMoney(value) {
  const match = /^(\d{1,9})(?:\.(\d{0,2}))?$/.exec(value.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : NaN;
}

function lookup(id) {
  return state.members.find(member => member.id === id);
}

function displayName(id) {
  return id === state.me ? 'You' : escape(lookup(id).name);
}

function avatar(member) {
  const initials = member.name.split(/\s+/u).slice(0, 2).map(part => [...part][0].toUpperCase()).join('');
  return `<span class="avatar ${escape(member.colour)}" aria-hidden="true">${escape(initials)}</span>`;
}

function localInputDate(value = new Date()) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function requestKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function api(path, body) {
  const options = body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  };
  const response = await fetch(`/api${path}`, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Something went wrong. Try again.');
  return result;
}

function announce(message) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3500);
}

function navButton(label, key) {
  return `<button type="button" data-page="${key}" ${page === key ? 'aria-current="page"' : ''}>${icon(key)} ${label}</button>`;
}

function groupButtonContent(title) {
  const count = state.members.length;
  return `<span class="group-icon">${icon('home')}</span>
    <span><strong>${title}</strong><small>${count} ${count === 1 ? 'member' : 'members'}</small></span>
    ${icon('right')}`;
}

function groupMemberList(me) {
  const members = [me, ...state.members.filter(member => member.id !== state.me)];
  return `<ul class="group-member-list">${members.map(member => `<li>${avatar(member)}
    <span>${escape(member.name)}${member.id === state.me ? ' <small>(You)</small>' : ''}</span></li>`).join('')}</ul>`;
}

function groupMembers(me, title) {
  return `<section class="group-members" id="group-members" popover aria-labelledby="group-members-title" tabindex="-1" autofocus>
    <div class="group-members-head">
      <h2 id="group-members-title">${title} members</h2>
      ${groupInviteButton}
    </div>
    ${groupMemberList(me)}
  </section>`;
}

function render(preserveUpi = false) {
  if (!state?.me) {
    app.innerHTML = `<main class="welcome">
      <section class="welcome-card" aria-labelledby="welcome-title">
        ${brand}
        <h1 id="welcome-title">Split expenses with your hostelmates</h1>
        <p>Start a group for your hostel or use an invite code from a friend.</p>
        <div class="account-actions">
          <button type="button" class="btn primary" data-auth="create">${icon('plus')} Create a group</button>
          <button type="button" class="btn secondary" data-auth="join">${icon('link')} Join with a code</button>
          <button type="button" class="btn secondary" data-auth="login">Sign in</button>
        </div>
      </section>
    </main>`;
    return;
  }
  const upiCard = preserveUpi ? document.querySelector('#upi-card') : null;
  const upiFocus = upiCard?.contains(document.activeElement) ? document.activeElement : null;
  const me = lookup(state.me);
  const title = escape(state.group.name);
  app.innerHTML = `
    <div class="shell">
      <aside class="sidebar">
        ${brand}
        <nav class="nav" aria-label="Main navigation">
          <div class="nav-label">Workspace</div>
          ${navButton('Overview', 'overview')}${navButton('Activity', 'activity')}${navButton('People', 'people')}
        </nav>
        <div class="side-bottom">
          <button class="group-button" type="button" popovertarget="group-members">
            ${groupButtonContent(title)}
          </button>
        </div>
      </aside>
      <div class="workspace">
        <header class="topbar">
          <div class="group-context">
            <img class="brand-mark mobile-brand" src="/favicon.ico" width="35" height="35" alt="Splitym">
            <span class="group-title">${title}</span>
          </div>
          <div class="toolbar">
            <button class="btn primary" type="button" data-action="expense">${icon('plus')} New expense</button>
            <button class="avatar-button" type="button" data-action="account" aria-label="Account and group settings">${avatar(me)}</button>
          </div>
        </header>
        <main class="page" id="main" tabindex="-1">${page === 'people' ? peoplePage() : page === 'activity' ? activityPage() : dashboard(me)}</main>
      </div>
    </div>
    ${groupMembers(me, title)}`;
  if (upiCard) {
    document.querySelector('#upi-card').replaceWith(upiCard);
    upiFocus?.focus({ preventScroll: true });
  }
}

function actionLink(label, target) {
  return `<button class="text-btn" type="button" data-page="${target}">${label} ${icon('right')}</button>`;
}

function upiCopyButton(member) {
  const label = member.id === state.me ? 'Copy your UPI ID' : `Copy UPI ID for ${member.name}`;
  return `<button type="button" class="square-btn" data-upi="copy" data-upi-member="${member.id}"
    aria-label="${escape(label)}" title="${escape(label)}">${icon('copy')}</button>`;
}

function balanceRow(member, { allowSettle = false, showUpi = false } = {}) {
  const value = state.balances[member.id];
  const upi = showUpi && member.upi_id ? `<span class="row-meta row-upi"><span>${escape(member.upi_id)}</span>${upiCopyButton(member)}</span>` : '';
  return `<div class="row">
    ${avatar(member)}<div class="row-main"><span class="row-title">${escape(member.name)}</span>
    <div class="row-details">${upi}<span class="row-meta">${value > 0 ? 'Owes you' : value < 0 ? 'You owe' : 'Settled up'}</span></div></div>
    <span class="row-value ${value > 0 ? 'positive' : value < 0 ? 'negative' : 'neutral'}">${money(value, true)}</span>
    ${allowSettle && value < 0 ? `<button type="button" class="btn secondary settle-action" data-settle="${member.id}" aria-label="Settle up with ${escape(member.name)}">Settle up</button>` : ''}
  </div>`;
}

function entryRow(entry) {
  const settlement = entry.kind === 'settlement';
  const person = displayName(entry.payer);
  const other = settlement ? ` → ${displayName(entry.recipient)}` : ' paid';
  return `<button class="row" type="button" data-entry="${entry.id}">
    <span class="entry-icon ${settlement ? 'mint' : entry.method === 'cash' ? 'rose' : 'lavender'}">${icon(settlement ? 'swap' : entry.method === 'cash' ? 'cash' : 'activity')}</span>
    <span class="row-main"><span class="row-title">${settlement ? 'Settlement ticket' : escape(entry.reason)}</span>
    <span class="row-meta">${person}${other} · ${shortDate.format(new Date(entry.occurred_at))}</span></span>
    ${entry.status === 'draft' ? '<span class="tag">Draft</span>' : ''}
    <span class="row-value">${money(entry.amount)}</span>
  </button>`;
}

function empty(title, copy, button = '') {
  return `<div class="empty"><strong>${title}</strong><p>${copy}</p>${button}</div>`;
}

function upiControls(member, editing = false) {
  const upiId = member.upi_id;
  if (upiId && !editing) {
    return `<div class="upi-row">
      <span class="upi-value">${escape(upiId)}</span>
      ${upiCopyButton(member)}
      <button type="button" class="square-btn" data-upi="edit" aria-label="Edit UPI ID"><span aria-hidden="true">✏️</span></button>
    </div>`;
  }
  return `<form data-form="upi" aria-labelledby="upi-title" novalidate>
    <div class="upi-row">
      <label class="field upi-field"><span class="sr-only">UPI ID</span>
        <input name="upi_id" type="text" value="${escape(upiId)}" placeholder="name@bank" autocomplete="off"
          autocapitalize="none" spellcheck="false" required aria-describedby="upi-hint upi-error">
      </label>
      <button type="submit" class="btn primary">Confirm</button>
      ${upiId ? '<button type="button" class="btn secondary" data-upi="cancel">Cancel</button>' : ''}
    </div>
    <p class="hint" id="upi-hint">Visible to members of this group.</p>
    <p class="error" id="upi-error" role="alert"></p>
  </form>`;
}

function dashboard(me) {
  const values = Object.values(state.balances);
  const owed = values.filter(value => value > 0).reduce((sum, value) => sum + value, 0);
  const owe = -values.filter(value => value < 0).reduce((sum, value) => sum + value, 0);
  const net = owed - owe;
  const others = state.members.filter(member => member.id !== state.me);
  const activity = state.entries.slice(0, 5);
  return `<div class="page-heading">
      <div><h1>Overview</h1><p>Here’s where you stand with your hostelmates, ${escape(me.name.split(/\s+/u)[0])}.</p></div>
      <button type="button" class="btn secondary" data-action="invite">${icon('link')} Invite</button>
    </div>
    <section class="summary" aria-label="Your balances">
      <div class="hero"><span class="hero-label">Net balance</span><strong>${money(net, true)}</strong><p>${net > 0 ? 'You’re owed more than you owe.' : net < 0 ? 'You owe more than you’re owed.' : 'Your credits and debts balance out.'}</p>
        <div class="hero-art" aria-hidden="true"><div class="orbit"></div><div class="orbit second"></div><div class="ticket back"></div><div class="ticket">₹</div><span class="spark">✦</span><span class="spark small">✦</span></div>
      </div>
      <div class="stat"><span class="stat-icon mint">${icon('down')}</span><span>You’re owed</span><strong class="positive">${money(owed)}</strong></div>
      <div class="stat"><span class="stat-icon rose">${icon('up')}</span><span>You owe</span><strong class="negative">${money(owe)}</strong></div>
    </section>
    <section class="panel upi-card" id="upi-card" aria-labelledby="upi-title">
      <h2 id="upi-title">Your UPI ID</h2>
      <div id="upi-controls">${upiControls(me)}</div>
    </section>
    <div class="dashboard-grid">
      <section class="panel"><div class="panel-head"><h2>Recent activity</h2>${actionLink('View activity', 'activity')}</div>
        <div>${activity.map(entryRow).join('') || empty('No expenses yet', 'Add a ticket after you pay for a shared expense.', '<button type="button" class="text-btn" data-action="expense">Add an expense</button>')}</div>
      </section>
      <section class="panel"><div class="panel-head"><h2>Roommate balances</h2>${actionLink('View people', 'people')}</div>
        <div>${others.slice(0, 6).map(member => balanceRow(member, { allowSettle: true, showUpi: true })).join('') || empty('It’s just you so far', 'Share your invite code to add your hostelmates.')}</div>
      </section>
    </div>`;
}

function activityPage() {
  const involves = (entry, id) => entry.payer === id || entry.recipient === id || entry.shares.some(share => share.member === id);
  const entries = state.entries.filter(entry => {
    if (activityPerson !== 'all' && !involves(entry, Number(activityPerson))) return false;
    if (activityFilter === 'draft') return entry.status === 'draft';
    if (activityFilter === 'mine') return involves(entry, state.me);
    return true;
  });
  return `<div class="page-heading"><div><h1>Activity</h1><p>Expenses, drafts and repayments for ${escape(state.group.name)}.</p></div></div>
    <div class="activity-tools"><div class="tabs" aria-label="Filter activity">${[['all', 'All activity'], ['mine', 'Involving me'], ['draft', 'My drafts']].map(([key, label]) => `<button type="button" data-filter="${key}" aria-pressed="${activityFilter === key}">${label}</button>`).join('')}</div>
      <label class="activity-person">Person <select id="activity-person"><option value="all">Everyone</option>${state.members.map(member => `<option value="${member.id}" ${String(member.id) === activityPerson ? 'selected' : ''}>${displayName(member.id)}</option>`).join('')}</select></label>
    </div>
    <section class="panel"><div>${entries.map(entryRow).join('') || empty('Nothing here yet', activityFilter === 'draft' ? 'Tickets waiting for your approval will appear here.' : 'Shared expenses and repayments will appear here.')}</div></section>`;
}

function peoplePage() {
  const others = state.members.filter(member => member.id !== state.me);
  return `<div class="page-heading"><div><h1>People</h1><p>${state.members.length} ${state.members.length === 1 ? 'person' : 'people'} in ${escape(state.group.name)}.</p></div>
    <button class="btn secondary" data-action="invite" type="button">${icon('link')} Invite</button></div>
    <section class="panel"><div class="panel-head"><h2>Your balances</h2></div><div>
    ${others.map(member => balanceRow(member, { allowSettle: true })).join('') || empty('Invite your hostelmates', 'Give them your group code so you can split expenses together.')}
    </div></section>`;
}

function openDialog(title, content) {
  if (!dialog.open) lastOpener = document.activeElement;
  dialog.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${title}</h2>
    <button type="button" class="square-btn" data-action="close" aria-label="Close dialog">${icon('close')}</button></div>
    <div class="dialog-body">${content}</div>`;
  if (!dialog.open) dialog.showModal();
  const focus = dialog.querySelector('[autofocus]') || dialog.querySelector('[data-action="close"]');
  focus.focus({ preventScroll: true });
  dialog.scrollTop = 0;
}

function closeDialog() {
  if (dialog.open) dialog.close();
}

dialog.addEventListener('close', () => {
  if (lastOpener?.isConnected) lastOpener.focus({ preventScroll: true });
});

function methodField(active = 'online') {
  return `<label class="field">Payment method<select name="method"><option value="online" ${active === 'online' ? 'selected' : ''}>Online</option><option value="cash" ${active === 'cash' ? 'selected' : ''}>Cash</option></select></label>`;
}

function expenseForm(entry) {
  const shares = new Map(entry?.shares.map(share => [share.member, share.amount]) ?? [[state.me, 0]]);
  const key = requestKey();
  openDialog(entry ? 'Edit expense ticket' : 'New expense ticket', `
    <p>Record a payment you’ve already made.</p>
    <form class="form-stack" data-form="expense" data-id="${entry?.id ?? ''}" data-key="${key}">
      <div class="form-row">
        <label class="field">Amount (₹)<input name="amount" inputmode="decimal" maxlength="12" placeholder="0.00" value="${entry ? entry.amount / 100 : ''}" required autofocus></label>
        ${methodField(entry?.method)}
      </div>
      <label class="field">Reason<input name="reason" maxlength="100" placeholder="e.g. Dinner at McDonald’s" value="${escape(entry?.reason)}" required></label>
      <div class="form-row">
        <label class="field">Date and time<input name="occurred_at" type="datetime-local" value="${localInputDate(entry?.occurred_at)}" required></label>
        <label class="field">Split<select name="split_mode"><option value="equal">Equal split</option><option value="custom" ${entry?.split_mode === 'custom' ? 'selected' : ''}>Custom amounts</option></select></label>
      </div>
      <fieldset><legend>Paid for</legend>
        <div class="member-select">${state.members.map(member => `<div class="member-option">
          <label><input type="checkbox" name="person" value="${member.id}" ${shares.has(member.id) ? 'checked' : ''}>${displayName(member.id)}</label>
          <input class="share-input" name="share-${member.id}" inputmode="decimal" maxlength="12" aria-label="Share for ${escape(member.name)}" placeholder="₹" value="${entry?.split_mode === 'custom' && shares.has(member.id) ? shares.get(member.id) / 100 : ''}" hidden>
        </div>`).join('')}</div>
      </fieldset>
      <div class="hint" data-split-hint aria-live="polite"></div>
      <div class="error" role="alert" hidden></div>
      <div class="dialog-actions"><button type="button" class="btn secondary" data-action="close">Cancel</button><button class="btn primary" type="submit">Review ticket</button></div>
    </form>`);

  const form = dialog.querySelector('form');
  updateSplitHint(form);
  form.addEventListener('input', event => {
    if (event.target.name === 'split_mode' && form.elements.split_mode.value === 'custom') {
      const selected = [...form.querySelectorAll('[name="person"]:checked')].map(person => Number(person.value)).sort((a, b) => a - b);
      const total = parseMoney(form.elements.amount.value);
      if (selected.length && Number.isFinite(total)) {
        const base = Math.floor(total / selected.length);
        selected.forEach((id, index) => {
          const input = form.elements[`share-${id}`];
          if (!input.value) input.value = (base + Number(index < total % selected.length)) / 100;
        });
      }
    }
    updateSplitHint(form);
  });
}

function updateSplitHint(form) {
  const custom = form.elements.split_mode.value === 'custom';
  const total = parseMoney(form.elements.amount.value) || 0;
  let assigned = 0;
  let count = 0;
  for (const person of form.querySelectorAll('[name="person"]')) {
    const share = form.elements[`share-${person.value}`];
    share.hidden = !custom || !person.checked;
    if (person.checked) {
      count++;
      assigned += parseMoney(share.value) || 0;
    }
  }
  const hint = form.querySelector('[data-split-hint]');
  if (custom) hint.textContent = `${money(assigned)} assigned of ${money(total)}`;
  else if (!count || !total) hint.textContent = 'The bill is split equally among the selected people.';
  else {
    const low = Math.floor(total / count);
    hint.textContent = total % count ? `${money(low)}–${money(low + 1)} each across ${count} ${count === 1 ? 'person' : 'people'}.` : `${money(low)} each across ${count} ${count === 1 ? 'person' : 'people'}.`;
  }
}

function entryDetails(entry) {
  const draft = entry.status === 'draft';
  const settlement = entry.kind === 'settlement';
  const method = entry.method === 'cash' ? 'Cash' : 'Online';
  const line = settlement ? `${displayName(entry.payer)} → ${displayName(entry.recipient)}` : `${displayName(entry.payer)} paid`;
  openDialog(draft ? 'Review expense ticket' : settlement ? 'Settlement ticket' : escape(entry.reason), `
    ${draft ? '<p>Review the split, then approve the ticket to update balances.</p>' : ''}
    <div class="detail-total"><strong>${money(entry.amount)}</strong>
      ${draft ? `<p>${escape(entry.reason)}</p>` : ''}
      <p>${line} · ${method} · ${fullDate.format(new Date(entry.occurred_at))}</p>
    </div>
    <div class="detail-list">${entry.shares.map(share => `<div class="row">${avatar(lookup(share.member))}
      <span class="row-main"><span class="row-title">${displayName(share.member)}</span></span><span class="row-value">${money(share.amount)}</span></div>`).join('')}</div>
    <div class="error" role="alert" hidden></div>
    <div class="dialog-actions">
      ${draft ? `<button type="button" class="text-btn danger" data-discard="${entry.id}">Discard draft</button>
        <button type="button" class="btn secondary" data-edit="${entry.id}">Edit split</button>
        <button type="button" class="btn primary" data-approve="${entry.id}">Approve ticket</button>` : '<button type="button" class="btn secondary" data-action="close">Done</button>'}
    </div>`);
}

function settlementForm(recipient) {
  const max = -state.balances[recipient];
  const person = escape(lookup(recipient).name);
  openDialog(`Settle up with ${person}`, `
    <p>Submit a ticket for a repayment you’ve already made. You can settle up to <strong>${money(max)}</strong>.</p>
    <form class="form-stack" data-form="settle" data-recipient="${recipient}" data-key="${requestKey()}">
      <div class="form-row"><label class="field">Amount settled (₹)<input name="amount" type="number" inputmode="decimal" min="0.01" max="${max / 100}" step="0.01" value="${max / 100}" required autofocus></label>${methodField()}</div>
      <label class="field">Date and time<input name="occurred_at" type="datetime-local" value="${localInputDate()}" required></label>
      <div class="error" role="alert" hidden></div>
      <div class="dialog-actions"><button type="button" class="btn secondary" data-action="close">Cancel</button><button type="submit" class="btn primary">Submit settlement ticket</button></div>
    </form>`);
}

function account() {
  const me = lookup(state.me);
  const title = escape(state.group.name);
  openDialog(`<span class="account-desktop-title">${title}</span><span class="account-mobile-title">Account</span>`, `
    <p>Signed in as ${escape(me.name)}.</p>
    <details class="account-group">
      <summary class="group-button">${groupButtonContent(title)}</summary>
      <div class="group-members-head"><h3>Members</h3>${groupInviteButton}</div>
      ${groupMemberList(me)}
    </details>
    <div class="account-actions">
      <button type="button" class="btn primary" data-action="invite">Invite hostelmates</button>
      <button type="button" class="btn secondary" data-auth="create">Create a group</button>
      <button type="button" class="btn secondary" data-auth="join">Join with a code</button>
      <button type="button" class="btn secondary" data-auth="login">Sign in to a group</button>
      <button type="button" class="btn secondary" data-action="logout">Sign out</button>
    </div><div class="error" role="alert" hidden></div>`);
}

function authForm(mode, code = '') {
  const labels = { create: 'Create a group', join: 'Join a group', login: 'Sign in' };
  openDialog(labels[mode], `
    ${mode === 'create' ? '<p>You’ll get a code to share with your hostelmates.</p>' : ''}
    <form class="form-stack" data-form="auth" data-mode="${mode}">
      ${mode === 'create' ? '<label class="field">Group name<input name="group" maxlength="45" required autofocus></label>' :
        `<label class="field">Group code<input name="code" maxlength="10" value="${escape(code)}" autocapitalize="characters" required autofocus></label>`}
      <label class="field">Your name<input name="name" maxlength="35" required autocomplete="username"></label>
      <label class="field">Password<input type="password" name="password" minlength="8" maxlength="128" required autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}"></label>
      <p class="hint">${mode === 'login' ? 'Use the name and password you registered with.' : 'Use at least 8 characters. Keep your name, password, and group code for signing back in.'}</p>
      <div class="error" role="alert" hidden></div>
      <div class="dialog-actions"><button type="button" class="btn secondary" data-action="${state?.me ? 'account' : 'close'}">Back</button><button type="submit" class="btn primary">${labels[mode]}</button></div>
    </form>`);
}

function invite() {
  if (!state.group.code) return account();
  const url = new URL('/', location.href);
  url.searchParams.set('join', state.group.code);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  openDialog('Invite hostelmates', `
    <p>Friends can pick <strong>Join with a code</strong> in Splitym and enter this code.</p>
    <div class="invite-code">${escape(state.group.code)}</div>
    ${local ? '<p>Open Splitym at a shared network address to invite friends on other devices.</p>' : ''}
    <div class="dialog-actions"><button type="button" class="btn secondary" data-copy="${escape(state.group.code)}">Copy code</button>
    ${local ? '' : `<button type="button" class="btn primary" data-copy="${escape(url.href)}">Copy invite link</button>`}</div>`);
}

function showReminder() {
  const month = state.reminder;
  if (!month || dialog.open || activeReminder === month) return;
  activeReminder = month;
  const members = state.members.filter(member => member.id !== state.me && state.balances[member.id] !== 0);
  openDialog(`${escape(month)} hostel dues 🧾`, `
    <p>Time for a roommate check-in. Repay what you owe and give anyone who owes you a friendly nudge.</p>
    <div class="detail-list">${members.map(member => balanceRow(member)).join('')}</div>
    <div class="dialog-actions"><button class="btn secondary" type="button" data-reminder="close">Got it</button>
    <button class="btn primary" type="button" data-reminder="people">See balances</button></div>`);
  dialog.addEventListener('close', () => { api('/reminder', {}).catch(() => {}); }, { once: true });
}

async function refresh({ force = false, reminder = true } = {}) {
  const version = mutationVersion;
  const next = await api('/state');
  if (version !== mutationVersion || (!force && updating)) return;
  const changed = JSON.stringify(state) !== JSON.stringify(next);
  const preserveUpi = !force && next.me && next.me === state?.me &&
    next.members.find(member => member.id === next.me)?.upi_id === lookup(state.me).upi_id;
  if (!next.me && state?.me) closeDialog();
  state = next;
  if (changed || force) render(preserveUpi);
  if (reminder && state.me) showReminder();
}

function changePage(target) {
  page = target;
  render();
  document.querySelector('#main').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function formatPayment(fields) {
  const amount = parseMoney(fields.get('amount'));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter an amount greater than ₹0 with up to two decimal places.');
  return { amount, method: fields.get('method'), occurred_at: new Date(fields.get('occurred_at')).toISOString() };
}

function errorMessage(error) {
  const container = dialog.open ? dialog.querySelector('.error') : null;
  if (container) {
    container.textContent = error.message;
    container.hidden = false;
  } else announce(error.message);
}

async function mutate(button, action, onError = errorMessage) {
  if (updating) return;
  updating = true;
  mutationVersion++;
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    onError(error);
  } finally {
    updating = false;
    button.disabled = false;
  }
}

function renderUpiControls(editing, focus) {
  const controls = document.querySelector('#upi-controls');
  if (!controls) return;
  controls.innerHTML = upiControls(lookup(state.me), editing);
  if (focus) controls.querySelector(focus).focus({ preventScroll: true });
}

function showUpiError(form, message, invalid = false) {
  form.querySelector('.error').textContent = message;
  if (invalid) form.elements.upi_id.setAttribute('aria-invalid', 'true');
  else form.elements.upi_id.removeAttribute('aria-invalid');
}

async function saveUpi(form, button) {
  if (updating) return;
  const input = form.elements.upi_id;
  const value = input.value.trim();
  if (value.length > 128 || !/^[A-Za-z0-9._-]+@[A-Za-z0-9]+$/.test(value)) {
    const message = value.length > 128 ? 'Enter a UPI ID (up to 128 characters).' : 'Enter a UPI ID in the format name@bank.';
    showUpiError(form, message, true);
    input.focus();
    return;
  }
  showUpiError(form, '');
  input.readOnly = true;
  const cancel = form.querySelector('[data-upi="cancel"]');
  if (cancel) cancel.disabled = true;
  try {
    await mutate(button, async () => {
      const { upi_id } = await api('/upi', { upi_id: value });
      lookup(state.me).upi_id = upi_id;
      renderUpiControls(false, form.contains(document.activeElement) ? '[data-upi="copy"]' : null);
    }, error => showUpiError(form, error.message));
  } finally {
    input.readOnly = false;
    if (cancel) cancel.disabled = false;
  }
}

async function copyUpi(memberId) {
  const upiId = lookup(memberId)?.upi_id;
  if (!upiId) return;
  try {
    await navigator.clipboard.writeText(upiId);
  } catch {
    window.prompt('Copy this UPI ID', upiId);
    return;
  }
  announce('UPI ID copied');
}

document.addEventListener('submit', event => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  const submitter = event.submitter || form.querySelector('[type="submit"]');
  if (form.dataset.form === 'upi') {
    saveUpi(form, submitter);
    return;
  }
  mutate(submitter, async () => {
    const fields = new FormData(form);
    const data = form.dataset;
    if (data.form === 'auth') {
      await api(`/${data.mode}`, Object.fromEntries(fields));
      history.replaceState(null, '', '/');
      page = 'overview';
      activityFilter = 'all';
      activityPerson = 'all';
      activeReminder = null;
      closeDialog();
      await refresh({ force: true, reminder: data.mode !== 'create' });
      if (data.mode === 'create') invite();
      return;
    }
    const payment = { ...formatPayment(fields), request_key: data.key };
    if (data.form === 'settle') {
      const recipient = Number(data.recipient);
      const remainingDebt = Math.max(0, -state.balances[recipient]);
      if (payment.amount > remainingDebt) {
        throw new Error(remainingDebt ? `You can settle up to ${money(remainingDebt)}.` : 'This debt has already been cleared.');
      }
      await api('/settlements', { ...payment, recipient });
      closeDialog();
      await refresh({ force: true });
      announce('Settlement ticket submitted');
      return;
    }
    const mode = fields.get('split_mode');
    const people = fields.getAll('person');
    if (!people.length) throw new Error('Choose at least one person for this expense.');
    const shares = Object.fromEntries(people.map(id => {
      const amount = mode === 'custom' ? parseMoney(fields.get(`share-${id}`)) : 0;
      if (!Number.isFinite(amount)) throw new Error('Enter a valid share for each selected person.');
      return [id, amount];
    }));
    const result = await api('/expenses', { ...payment, id: data.id ? Number(data.id) : null, shares, split_mode: mode, reason: fields.get('reason') });
    await refresh({ force: true });
    entryDetails(state.entries.find(entry => entry.id === result.id));
  });
});

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const data = button.dataset;
  if (data.upi === 'edit') renderUpiControls(true, '[name="upi_id"]');
  if (data.upi === 'cancel' && !updating) renderUpiControls(false, '[data-upi="edit"]');
  if (data.upi === 'copy') copyUpi(Number(data.upiMember));
  if (data.page) changePage(data.page);
  if (data.filter) {
    activityFilter = data.filter;
    render();
    document.querySelector(`[data-filter="${data.filter}"]`).focus();
  }
  if (data.entry) entryDetails(state.entries.find(entry => entry.id === Number(data.entry)));
  if (data.edit) expenseForm(state.entries.find(entry => entry.id === Number(data.edit)));
  if (data.settle) settlementForm(Number(data.settle));
  if (data.auth) authForm(data.auth);
  if (data.action === 'close') closeDialog();
  if (data.action === 'expense') expenseForm();
  if (data.action === 'account') account();
  if (data.action === 'invite') {
    button.closest('#group-members')?.hidePopover();
    invite();
  }
  if (data.action === 'logout') mutate(button, async () => {
    await api('/logout', {});
    closeDialog();
    page = 'overview';
    activityFilter = 'all';
    activityPerson = 'all';
    await initialize();
    announce('Signed out');
  });
  if (data.approve || data.discard) mutate(button, async () => {
    await api(`/expenses/${data.approve || data.discard}/${data.approve ? 'approve' : 'delete'}`, {});
    closeDialog();
    await refresh({ force: true });
    announce(data.approve ? 'Ticket approved. Balances updated.' : 'Draft discarded');
  });
  if (data.reminder) {
    closeDialog();
    if (data.reminder === 'people') changePage('people');
  }
  if (data.copy) {
    if (navigator.clipboard) navigator.clipboard.writeText(data.copy).then(() => {
      button.textContent = 'Copied';
    }).catch(() => window.prompt('Copy this value', data.copy));
    else window.prompt('Copy this value', data.copy);
  }
});

document.addEventListener('input', event => {
  const form = event.target.form;
  if (form?.dataset.form === 'upi') showUpiError(form, '');
});

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || updating) return;
  const cancel = event.target.closest('[data-form="upi"]')?.querySelector('[data-upi="cancel"]');
  if (cancel) {
    event.preventDefault();
    cancel.click();
  }
});

document.addEventListener('change', event => {
  if (event.target.id !== 'activity-person') return;
  activityPerson = event.target.value;
  render();
  document.querySelector('#activity-person').focus();
});

async function initialize() {
  await refresh({ force: true, reminder: false });
  const joined = new URLSearchParams(location.search).get('join');
  if (joined && joined.toUpperCase() !== state.group?.code) authForm('join', joined);
  else if (state.me) showReminder();
}

initialize().catch(error => {
  app.innerHTML = `<p class="loading" role="alert">${escape(error.message)}</p>`;
});

setInterval(() => {
  if (state?.me && !document.hidden && !updating) refresh().catch(() => {});
}, 15_000);
document.addEventListener('visibilitychange', () => {
  if (state?.me && !document.hidden && !updating) refresh().catch(() => {});
});
