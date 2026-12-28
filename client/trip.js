'use strict';

// Only a planner frame has a trip scope. Ownership and membership come from
// the server, never from an editable form or a cached permission.
let tripId = null;
let tripOwner = null;
let contextUser = null;
let settingsMode = null;
let settingsCatalog = null;
let settingsVersion = 0;
let availableTrips = null;

function scopedPath(path) {
  if (!tripId) return path;
  return path + (path.includes('?') ? '&' : '?') + 'tripId=' + encodeURIComponent(tripId)
    + (tripOwner ? '&ownerId=' + encodeURIComponent(tripOwner) : '');
}

function renderTripLink(field, caption, selected) {
  const current = editing?.tripId;
  const showOptions = () => {
    if (!availableTrips.length && !current) {
      field.replaceChildren(caption, el('span', t('trip.noTrips'), 'trek-input trek-muted'));
      return;
    }
    const select = el('select', null, 'trek-select');
    select.id = caption.htmlFor;
    select.name = 'linkTripId';
    select.disabled = busy;
    select.append(new Option(t('trip.unlinked'), ''));
    // A trip may have been deleted or the owner may have left it. Keep the
    // original link selected until the owner explicitly chooses a new value.
    if (current && !availableTrips.some(trip => trip.id === current)) {
      select.append(new Option(t('trip.currentUnavailable'), current));
    }
    for (const trip of availableTrips) {
      const dates = [trip.start, trip.end].filter(Boolean).join(' – ');
      select.append(new Option([trip.title, dates || t('trip.undated')].join(' · '), trip.id));
    }
    select.value = selected ?? current ?? '';
    field.replaceChildren(caption, select);
  };
  const fetchTrips = async () => {
    field.replaceChildren(caption, el('span', t('trip.loading'), 'trek-input trek-muted'));
    try {
      const result = await invoke('/trips');
      if (!field.isConnected || !$('editor').open) return;
      availableTrips = result.trips;
      showOptions();
    } catch {
      if (!field.isConnected || !$('editor').open) return;
      field.replaceChildren(caption, button(t('trip.retryList'), fetchTrips));
    }
  };
  field.setAttribute('aria-live', 'polite');
  if (availableTrips) showOptions();
  else fetchTrips();
}

async function confirmTripLink({ title, missing, grants }) {
  const documents = missing.map(([type]) => t('types.' + type)).join(language === 'zh-CN' ? '、' : ', ');
  const readers = grants.filter(([, role]) => role === 'read').length;
  const message = [
    t('trip.linkTarget', { title: title.slice(0, 100) }),
    documents && t('trip.addDocuments', { documents }),
    grants.length ? t('trip.linkAudience', { readers, managers: grants.length - readers }) : t('trip.linkPrivate'),
  ].filter(Boolean).join(' ');
  return trek.confirm({
    title: t('trip.link'), message, confirmLabel: t('trip.linkSave'), cancelLabel: t('editor.cancel'), danger: false,
  });
}

function canEdit() {
  return !tripId || (['owner', 'manage'].includes(data?.trip?.role) && ['stays', 'permitStays'].includes(kind));
}

function hasTravelDocument() {
  return kind === 'permitStays' ? data.permits.length > 0 : data.passports.length > 0;
}

function tripDefaults() {
  const { start, end } = data.trip;
  const single = list => list.length === 1 ? list[0].id : '';
  return kind === 'permitStays'
    ? { entryDate: start, exitDate: end, permitId: single(data.permits) }
    : { crossingDate: start, returnDate: end, passportId: single(data.passports) };
}

function clearTripView() {
  data = null;
  editing = null;
  $('fields').replaceChildren();
  $('trip-owner').replaceChildren();
  for (const tab of $('tabs').children) tab.textContent = t('types.' + tab.dataset.kind);
  $('editor').close();
  $('trip-settings').close();
  $('trip-bar').hidden = true;
  $('overview').replaceChildren();
  $('record-results').replaceChildren();
  $('reveal').checked = false;
  $('add').hidden = !!tripId;
  resetCrossingSearch();
  $('crossing-filter').hidden = true;
}

function setTripHeading() {
  $('overview').hidden = !!tripId;
  $('tab-applications').hidden = !!tripId;
  document.querySelector('main').classList.toggle('trip-page', !!tripId);
  if (!tripId) return;
  document.title = t('trip.title');
  document.querySelector('h1').textContent = document.title;
  document.querySelector('.heading .eyebrow').textContent = t('trip.eyebrow');
  const trip = data?.trip;
  document.querySelector('.heading .trek-muted').textContent = [trip?.title, [trip?.start, trip?.end].filter(Boolean).join(' – ')].filter(Boolean).join(' · ');
}

function renderTrip() {
  setTripHeading();
  const trip = data.trip;
  const own = trip.role === 'owner';
  $('trip-bar').hidden = false;
  $('choose-documents').hidden = $('share').hidden = !own;
  const select = $('trip-owner');
  select.replaceChildren(...trip.owners.map(person => new Option(person.id === trip.actor ? t('trip.mine') : person.name, person.id)));
  select.value = String(trip.owner);
  select.parentElement.hidden = trip.owners.length < 2;
  select.disabled = loading;
  $('reveal').parentElement.hidden = trip.role === 'read';
  $('add').hidden = !canEdit() || !hasTravelDocument();
  for (const tab of $('tabs').children) {
    tab.textContent = t('types.' + tab.dataset.kind) + ' · ' + data[tab.dataset.kind].length;
  }
}

function tripEmpty() {
  const empty = el('div', null, 'empty');
  const isCrossing = ['stays', 'permitStays'].includes(kind);
  const needsDoc = !isCrossing || !hasTravelDocument();
  empty.append(el('h3', t('empty.' + kind)));
  if (data.trip.role === 'owner' && needsDoc) {
    empty.append(el('p', t('trip.selectHint'), 'trek-muted'), button(t('trip.choose'), () => openSettings('documents')));
  } else if (canEdit() && !needsDoc) {
    empty.append(el('p', t('trip.datesHint'), 'trek-muted'), button(t('actions.add'), () => openEditor(), 'primary'));
  } else empty.append(el('p', t('trip.noShared'), 'trek-muted'));
  return empty;
}

function settingChanges() {
  return [...$('settings-list').querySelectorAll('select')]
    .filter(select => select.value !== select.dataset.original)
    .map(select => ({ memberId: Number(select.name), role: select.value || null }));
}

function updateSettingsButton() {
  const changed = settingsMode === 'share' ? settingChanges().length > 0 :
    [...$('settings-list').querySelectorAll('input')].some(input => input.checked !== input.defaultChecked);
  $('settings-save').disabled = busy || !changed;
}

function renderSettings() {
  const list = $('settings-list');
  const previous = new FormData($('settings-form'));
  const rendered = !!list.querySelector('input,select');
  const sharing = settingsMode === 'share';
  $('settings-personal').hidden = sharing || !settingsCatalog;
  $('settings-trip').textContent = data.trip.title;
  $('settings-title').textContent = t(sharing ? 'trip.share' : 'trip.choose');
  $('settings-info').textContent = t(sharing ? 'trip.sharingInfo' : 'trip.selectionInfo');
  list.replaceChildren();
  if (sharing) {
    for (const person of data.trip.recipients) {
      const row = el('label', null, 'choice member');
      const select = el('select', null, 'trek-select');
      select.dataset.trekNative = '';
      select.name = String(person.id);
      select.dataset.original = person.role ?? '';
      for (const role of ['', 'read', 'manage']) select.append(new Option(t('trip.' + (role || 'none')), role));
      select.value = previous.get(select.name) ?? select.dataset.original;
      const picker = el('span', null, 'trip-picker');
      picker.append(select);
      row.append(el('span', person.name), picker);
      list.append(row);
    }
    if (!list.childElementCount) list.append(el('p', t('trip.noMembers'), 'empty trek-muted'));
  } else if (settingsCatalog) {
    for (const type of ['passports', 'visas', 'permits']) {
      const records = settingsCatalog[type];
      if (!records.length) continue;
      const group = el('fieldset');
      group.append(el('legend', t('types.' + type)));
      const selected = new Set(rendered ? previous.getAll(type) : data[type].map(doc => doc.id));
      for (const doc of records) {
        const row = el('label', null, 'choice');
        const input = el('input');
        input.type = 'checkbox';
        input.name = type;
        input.value = doc.id;
        input.defaultChecked = data[type].some(item => item.id === doc.id);
        input.checked = selected.has(doc.id);
        const label = el('span');
        const name = type === 'visas' ? doc.destination + ' · ' + doc.type : [doc.holder, doc.country].filter(Boolean).join(' · ');
        label.append(el('strong', name), el('small', [masked(doc.number), doc.validUntil || doc.expiresOn,
          doc.status === 'archived' ? t('status.archived') : ''].filter(Boolean).join(' · '), 'trek-muted'));
        row.append(input, label);
        group.append(row);
      }
      list.append(group);
    }
    if (!list.childElementCount) list.append(el('p', t('trip.noCatalog'), 'empty trek-muted'));
  } else if ($('settings-retry').hidden) list.append(el('p', t('page.loading'), 'empty trek-muted'));
  updateSettingsButton();
}

async function openSettings(mode) {
  if (busy || loading || data?.trip?.role !== 'owner') return;
  const version = ++settingsVersion;
  settingsMode = mode;
  settingsCatalog = null;
  $('settings-list').replaceChildren();
  $('settings-retry').hidden = true;
  errorAt('settings-error');
  renderSettings();
  if (!$('trip-settings').open) $('trip-settings').showModal();
  if (mode === 'share') return;
  try {
    const catalog = await invoke('/records?today=' + localDate());
    if (version !== settingsVersion || !$('trip-settings').open) return;
    settingsCatalog = catalog;
    renderSettings();
  } catch (error) {
    if (version !== settingsVersion) return;
    $('settings-list').replaceChildren();
    errorAt('settings-error', error.message);
    $('settings-retry').hidden = false;
  }
}

function setSettingsBusy(saving) {
  busy = saving;
  for (const field of $('settings-form').elements) field.disabled = saving;
  $('settings-save').textContent = t(saving ? 'editor.saving' : 'trip.save');
  updateSettingsButton();
}

function initTripControls() {
  function refreshIfIdle() {
    if (tripId && !busy && !loading && !$('editor').open && !$('trip-settings').open) load();
  }
  trek.onEvent((event, id) => {
    if (String(id) === tripId && ['member:added', 'member:removed', 'member:updated'].includes(event)) refreshIfIdle();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshIfIdle();
  });
  $('trip-owner').addEventListener('change', () => {
    if (busy || loading) return;
    tripOwner = Number($('trip-owner').value);
    clearTripView();
    load();
  });
  $('choose-documents').addEventListener('click', () => openSettings('documents'));
  $('share').addEventListener('click', () => openSettings('share'));
  $('settings-personal').addEventListener('click', () => trek.navigate('/plugins/visa-manager'));
  $('settings-retry').addEventListener('click', () => openSettings('documents'));
  $('settings-list').addEventListener('change', updateSettingsButton);
  for (const key of ['settings-close', 'settings-cancel']) $(key).addEventListener('click', () => $('trip-settings').close());
  $('trip-settings').addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('trip-settings').addEventListener('close', () => {
    settingsVersion++;
    settingsCatalog = null;
    $('settings-list').replaceChildren();
  });
  $('settings-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || $('settings-save').disabled || data?.trip?.role !== 'owner') return;
    const values = new FormData(event.currentTarget);
    const body = settingsMode === 'share' ? { changes: settingChanges() }
      : Object.fromEntries(['passports', 'visas', 'permits'].map(type => [type, values.getAll(type)]));
    setSettingsBusy(true);
    errorAt('settings-error');
    try {
      await invoke(scopedPath('/trip/' + settingsMode), { method: 'POST', body });
      $('trip-settings').close();
      trek.notify('success', t('trip.saved'));
      await load();
    } catch (error) {
      errorAt('settings-error', error.message);
    } finally {
      setSettingsBusy(false);
    }
  });
}
