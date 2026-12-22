'use strict';

const billSummaryFields = [
  ['subtotal', 'Printed subtotal'], ['cgst', 'CGST'], ['sgst', 'SGST'], ['igst', 'IGST'],
  ['other_tax', 'Other tax'], ['service_charge', 'Service charge'], ['packaging_charge', 'Packaging'],
  ['delivery_charge', 'Delivery'], ['other_charge', 'Other charge'], ['discount', 'Discount'],
  ['rounding', 'Round-off'], ['payable', 'Final payable on bill'],
];
const billSteps = ['Scan', 'Review items', 'Assign items', 'Confirm'];
const maxBillItems = 100;
const billImageTypes = ['image/jpeg', 'image/png', 'image/webp'];

function billInput(label, name, value, attributes = '') {
  return `<label class="field">${label}<input name="${name}" value="${escape(value)}" ${attributes}></label>`;
}

function billPaise(value, label, { required = false, signed = false } = {}) {
  const text = value.trim();
  if (!text && !required) return null;
  const negative = signed && text.startsWith('-');
  const amount = parseMoney(negative ? text.slice(1) : text);
  if (!Number.isInteger(amount) || amount > 2_147_483_647) {
    throw new Error(`Enter a valid ${label} with up to two decimal places.`);
  }
  return negative ? -amount : amount;
}

function billQuantity(value, label) {
  const match = /^(\d{1,7})(?:\.(\d{0,3}))?$/.exec(value.trim());
  const quantity = match ? Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0')) : 0;
  if (!quantity || quantity > 1_000_000_000) throw new Error(`Enter a positive ${label} with up to three decimal places.`);
  return quantity;
}

function billAmountInput(value) {
  return value == null ? '' : String(value / 100);
}

function makeBillDraft(receipt = {}) {
  const rows = receipt.items?.length ? receipt.items : [{}];
  return {
    items: rows.map(makeBillItem),
    summary: Object.fromEntries(billSummaryFields.map(([key]) => [key, billAmountInput(receipt.summary?.[key])])),
    gstMode: receipt.gst_mode ?? '',
  };
}

function makeBillItem(line = {}) {
  return {
    name: line.name ?? '',
    quantity: line.quantity == null ? '' : String(line.quantity / 1000),
    unit_price: billAmountInput(line.unit_price),
    amount: billAmountInput(line.listed_amount),
    tax: billAmountInput(line.tax),
    extracted: line,
    mode: 'equal',
    equal: {},
    quantityShares: {},
  };
}

function readBillDraft(draft) {
  return {
    gst_mode: draft.gstMode,
    items: draft.items.map((item, index) => ({
      name: item.name.trim(),
      quantity: billQuantity(item.quantity, `quantity for item ${index + 1}`),
      unit_price: billPaise(item.unit_price, `unit price for item ${index + 1}`),
      amount: billPaise(item.amount, `listed amount for item ${index + 1}`, { required: true }),
      tax: billPaise(item.tax, `GST amount for item ${index + 1}`),
    })),
    summary: Object.fromEntries(billSummaryFields.map(([key, label]) => [
      key, billPaise(draft.summary[key], label.toLowerCase(), { signed: key === 'rounding', required: key === 'payable' }),
    ])),
  };
}

function drawBillImage(source, turn = 0) {
  const width = source.videoWidth || source.naturalWidth;
  const height = source.videoHeight || source.naturalHeight;
  if (!width || !height) throw new Error('Wait for the camera preview or choose another image.');
  const scale = Math.min(1, 3072 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  const sideways = Math.abs(turn) % 180 === 90;
  canvas.width = Math.max(1, Math.round((sideways ? height : width) * scale));
  canvas.height = Math.max(1, Math.round((sideways ? width : height) * scale));
  const context = canvas.getContext('2d', { alpha: false });
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(turn * Math.PI / 180);
  context.drawImage(source, -width * scale / 2, -height * scale / 2, width * scale, height * scale);
  return canvas;
}

function billImageWarning(image) {
  if (Math.min(image.width, image.height) < 320) {
    return 'This photo is small. A closer photo may make the print easier to read.';
  }
  const sample = document.createElement('canvas');
  sample.width = 120;
  sample.height = 120;
  const context = sample.getContext('2d');
  context.drawImage(image, 0, 0, 120, 120);
  const { data } = context.getImageData(0, 0, 120, 120);
  let light = 0;
  let edges = 0;
  let previous = 0;
  for (let i = 0; i < data.length; i += 4) {
    const pixel = (data[i] + 2 * data[i + 1] + data[i + 2]) / 4;
    light += pixel;
    if (i % 480) edges += Math.abs(pixel - previous);
    previous = pixel;
  }
  if (light / 14_400 < 58) return 'The photo looks dark. Try placing the receipt under even light.';
  if (edges / 14_400 < 2) return 'The print may be faint or out of focus. Check that you can read it in the preview.';
  return '';
}

async function billImageElement(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

function wizardCapture({ imageUrl, warning, streaming, hasDraft, scanPause }) {
  return `<form class="form-stack">
    <div class="bill-preview">
      ${streaming ? '<video autoplay playsinline muted aria-label="Receipt camera preview"></video>' :
        imageUrl ? `<img src="${escape(imageUrl)}" alt="Receipt image preview">` :
          `<div class="bill-preview-empty">${icon('activity')}<p>Place the whole receipt in the frame with the print facing up.</p></div>`}
    </div>
    ${warning && !streaming ? `<p class="bill-warning" role="status">${escape(warning)}</p>` : ''}
    <div class="bill-tools">
      <button class="btn secondary" type="button" data-bill-action="${streaming ? 'capture' : 'camera'}">${streaming ? 'Take photo' : imageUrl ? 'Retake photo' : 'Use camera'}</button>
      ${streaming ? '<button class="btn secondary" type="button" data-bill-action="stop-camera">Stop camera</button>' : ''}
      <label class="btn secondary bill-upload">${imageUrl ? 'Replace image' : 'Upload image'}<input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" aria-label="${imageUrl ? 'Replace image' : 'Upload image'}" data-bill-file></label>
      ${imageUrl && !streaming ? '<button class="btn secondary" type="button" data-bill-action="rotate">Rotate photo</button>' : ''}
    </div>
    <p class="hint">JPG, PNG or WebP. Splitym sends the photo to Google Gemini to read the receipt. Cover personal details before scanning.</p>
    <p class="bill-warning" data-bill-scan-pause role="status" ${scanPause ? '' : 'hidden'}>${escape(scanPause)}</p>
    <p class="error" role="alert" hidden></p>
    <div class="dialog-actions bill-actions">
      <button class="text-btn" type="button" data-bill-action="manual">Manual Expense</button>
      <button class="btn secondary" type="button" data-bill-action="${hasDraft ? 'resume' : 'enter'}">${hasDraft ? 'Return to items' : 'Enter items yourself'}</button>
      <button class="btn primary" type="submit" ${imageUrl && !streaming && !scanPause ? '' : 'disabled'}>Scan Bill</button>
    </div>
  </form>`;
}

function wizardReview(draft, currencyUnknown, details) {
  return `<form class="form-stack" novalidate>
    <p class="hint">Check the names, quantities and prices against the receipt. Fill in missing values and add any missing items.</p>
    ${currencyUnknown ? '<p class="bill-warning">Confirm that the receipt uses Indian rupees before continuing.</p>' : ''}
    <div class="form-row bill-meta">
      ${billInput('Expense title', 'reason', details.reason, 'maxlength="100"')}
      ${billInput('Bill date and time', 'occurred_at', details.occurred_at, 'type="datetime-local"')}
    </div>
    <label class="field">How is GST shown?
      <select name="gstMode">
        <option value="" ${!draft.gstMode ? 'selected' : ''}>Choose GST treatment</option>
        <option value="added" ${draft.gstMode === 'added' ? 'selected' : ''}>Added to listed prices, or no GST</option>
        <option value="included" ${draft.gstMode === 'included' ? 'selected' : ''}>Included in listed prices</option>
      </select>
    </label>
    <div class="bill-review-list">${draft.items.map((item, index) => wizardReviewRow(item, index)).join('')}</div>
    <div class="bill-tools"><button type="button" class="btn secondary" data-bill-action="add" ${draft.items.length >= maxBillItems ? 'disabled' : ''}>${icon('plus')} Add item</button></div>
    <fieldset class="bill-card"><legend>Bill summary</legend>
      <p class="hint">Enter the printed subtotal if it uses the listed item prices. Enter the full GST totals here and fill in item GST where the receipt shows it. Use round-off only when printed on the bill.</p>
      <div class="bill-summary-fields">${billSummaryFields.map(([key, label]) =>
        billInput(`${label} (₹)`, key, draft.summary[key], key === 'rounding' ? 'maxlength="13"' : 'inputmode="decimal" maxlength="12"')).join('')}</div>
      <p class="bill-live" data-bill-totals aria-live="polite"></p>
    </fieldset>
    <p class="error" role="alert" hidden></p>
    <div class="dialog-actions">
      <button class="btn secondary" type="button" data-bill-action="back">Back to photo</button>
      <button class="btn primary" type="submit">Confirm Items &amp; Continue</button>
    </div>
  </form>`;
}

function wizardReviewRow(item, index) {
  const evidence = [
    ['Base', item.extracted.base_amount], ['Final line amount', item.extracted.final_amount],
  ].filter(([, value]) => value != null).map(([label, value]) => `${label} ${money(value)}`).join(' · ');
  return `<fieldset class="bill-card" data-bill-row="${index}">
    <legend>Item ${index + 1}</legend>
    <div class="bill-row-head">${billInput('Item name', 'name', item.name, 'maxlength="160" placeholder="Missing name"')}
      <button class="text-btn danger" type="button" data-bill-action="remove" aria-label="Remove item ${index + 1}">Remove</button></div>
    <div class="bill-item-fields">
      ${billInput('Quantity', 'quantity', item.quantity, 'inputmode="decimal" maxlength="11" placeholder="Missing"')}
      ${billInput('Unit price (₹)', 'unit_price', item.unit_price, 'inputmode="decimal" maxlength="12"')}
      ${billInput('Listed amount (₹)', 'amount', item.amount, 'inputmode="decimal" maxlength="12" placeholder="Missing"')}
      ${billInput('Item GST (₹)', 'tax', item.tax, 'inputmode="decimal" maxlength="12"')}
    </div>
    <p class="hint" data-bill-row-total></p>
    ${evidence ? `<p class="hint">Scanned figures · ${evidence}</p>` : ''}
  </fieldset>`;
}

function wizardAssign(draft, review, members) {
  return `<form class="form-stack" novalidate>
    <p class="hint">Select who shared each item, or assign the exact quantity each person had.</p>
    ${draft.items.map((item, index) => `
      <fieldset class="bill-card" data-bill-row="${index}">
        <legend>${escape(item.name)}</legend>
        <div class="bill-assignment-head"><p><strong>${money(review.items[index].total)}</strong> <span class="hint">· Qty ${review.items[index].quantity / 1000}</span></p>
          <label class="field"><span class="bill-visually-hidden">How to split ${escape(item.name)}</span>
            <select name="assignmentMode">
              <option value="equal" ${item.mode === 'equal' ? 'selected' : ''}>Equal among selected</option>
              <option value="quantity" ${item.mode === 'quantity' ? 'selected' : ''}>By quantity</option>
            </select>
          </label>
        </div>
        <div class="bill-members ${item.mode === 'quantity' ? 'bill-quantities' : ''}">
          ${members.map(member => {
            const name = escape(member.name);
            return item.mode === 'quantity' ?
              `<label class="bill-member">${avatar(member)}<span>${name}</span>
                <input aria-label="Quantity for ${name}" inputmode="decimal" maxlength="11" placeholder="0" name="quantityShare" data-person="${member.id}" value="${escape(item.quantityShares[member.id])}"></label>` :
              `<label class="bill-member"><input type="checkbox" name="equalShare" data-person="${member.id}" ${item.equal[member.id] ? 'checked' : ''}>${avatar(member)}<span>${name}</span></label>`;
          }).join('')}
        </div>
        ${item.mode === 'equal' ? '<button class="text-btn" type="button" data-bill-action="everyone">Select everyone</button>' : ''}
        <p class="hint bill-assignment-status" data-bill-assignment-status aria-live="polite"></p>
      </fieldset>`).join('')}
    <p class="error" role="alert" hidden></p>
    <div class="dialog-actions">
      <button class="btn secondary" type="button" data-bill-action="back">Back to items</button>
      <button class="btn primary" type="submit">Review shares</button>
    </div>
  </form>`;
}

function wizardConfirm(details, preview, members) {
  const headings = [['base', 'Items'], ['gst', 'GST'], ['charges', 'Charges'], ['discount', 'Discount'], ['rounding', 'Round-off'], ['total', 'Final share']];
  const visible = headings.filter(([key]) => ['base', 'total'].includes(key) || Object.values(preview.members).some(share => share[key]));
  return `<form class="form-stack">
    <div class="bill-confirm-total"><span>Total payable</span><strong>${money(preview.total)}</strong></div>
    <div class="bill-share-table" tabindex="0" role="region" aria-label="Member shares">
      <table><thead><tr><th scope="col">Member</th>${visible.map(([, label]) => `<th scope="col">${label}</th>`).join('')}</tr></thead>
        <tbody>${members.filter(member => preview.members[member.id]).map(member => {
          const share = preview.members[member.id];
          return `<tr><th scope="row">${escape(member.name)}</th>${visible.map(([key]) =>
            `<td>${money(key === 'discount' ? -share[key] : share[key], key === 'rounding')}</td>`).join('')}</tr>`;
        }).join('')}</tbody>
      </table>
    </div>
    ${billInput('Expense title', 'reason', details.reason, 'maxlength="100" required')}
    <div class="form-row"><label class="field">Paid by<select name="payer" required>${members.map(member =>
      `<option value="${member.id}" ${String(member.id) === details.payer ? 'selected' : ''}>${escape(member.name)}</option>`).join('')}</select></label>
      ${methodField(details.method)}</div>
    ${billInput('Date and time', 'occurred_at', details.occurred_at, 'type="datetime-local" required')}
    <p class="hint">Confirming posts the expense and updates the group’s balances.</p>
    <p class="error" role="alert" hidden></p>
    <div class="dialog-actions">
      <button class="btn secondary" type="button" data-bill-action="back">Back to assignments</button>
      <button class="btn primary" type="submit">Confirm &amp; Save Expense</button>
    </div>
  </form>`;
}

function createBillWizard({ member, members, scanPauseMessage, pauseScanning, exit, saved }) {
  let step = 0;
  let imageBlob, imageUrl, warning, draft, bill, review, assignments, preview;
  let stream, cameraVersion = 0, imageVersion = 0;
  let currencyUnknown = false;
  let disposed = false;
  let pending, controller;
  const request_key = requestKey();
  const details = { reason: 'Bill Split', payer: String(member), method: 'online', occurred_at: localInputDate() };
  const activeMembers = () => members().filter(isActiveMember);

  function beforeUnload(event) {
    event.preventDefault();
    event.returnValue = true;
  }

  function stopCamera() {
    cameraVersion++;
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
  }

  function dispose() {
    disposed = true;
    stopCamera();
    controller?.abort();
    window.removeEventListener('beforeunload', beforeUnload);
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    delete dialog.dataset.bill;
  }

  function requestClose(manual = false) {
    if (pending === 'save') return;
    if ((draft || imageBlob || stream || pending) && !window.confirm('Discard this bill and its assignments?')) return;
    exit(manual);
  }

  function showError(error) {
    let message = error.message;
    if (error instanceof TypeError) message = 'The connection failed. Check your network and try again.';
    if (error instanceof SyntaxError) message = 'Splitym received an unreadable response. Try again in a moment.';
    errorMessage(new Error(message));
  }

  function syncScanPause() {
    if (disposed || step !== 0) return;
    const message = dialog.querySelector('[data-bill-scan-pause]');
    if (!message) return;
    const pause = scanPauseMessage();
    message.textContent = pause;
    message.hidden = !pause;
    dialog.querySelector('[data-bill-screen] [type="submit"]').disabled = Boolean(pause || pending || stream || !imageBlob);
  }

  function openStep(next, focusSelector = '[data-bill-progress]') {
    if (disposed) return;
    if (next !== 0) {
      stopCamera();
      imageVersion++;
    }
    step = next;
    const people = activeMembers();
    const screen = [
      () => wizardCapture({ imageUrl, warning, streaming: Boolean(stream), hasDraft: Boolean(draft),
        scanPause: scanPauseMessage() }),
      () => wizardReview(draft, currencyUnknown, details),
      () => wizardAssign(draft, review, people),
      () => wizardConfirm(details, preview, people),
    ][step]();
    dialog.dataset.bill = '';
    openDialog('Split by Bill', `
      <ol class="bill-progress" data-bill-progress tabindex="-1" aria-label="Bill split steps">
        ${billSteps.map((label, index) => `<li ${index === step ? 'aria-current="step"' : ''}>${label}</li>`).join('')}
      </ol>
      <div data-bill-screen>${screen}</div>`);
    const screenNode = dialog.querySelector('[data-bill-screen]');
    screenNode.addEventListener('click', action);
    screenNode.addEventListener('input', update);
    screenNode.addEventListener('change', change);
    screenNode.addEventListener('submit', submit);
    if (stream && step === 0) screenNode.querySelector('video').srcObject = stream;
    if (step === 1) updateReview();
    if (step === 2) updateAssignments();
    dialog.querySelector(focusSelector)?.focus({ preventScroll: true });
  }

  async function camera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera access needs HTTPS or localhost. Upload a photo to continue.');
    }
    const version = ++cameraVersion;
    let next;
    try {
      next = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
    } catch (error) {
      if (disposed || step !== 0 || version !== cameraVersion) return;
      throw new Error(error.name === 'NotAllowedError' ?
        'Camera permission was denied. Allow it in your browser or upload an image.' :
        'No camera could be opened. Close other camera apps or upload an image.');
    }
    if (disposed || step !== 0 || version !== cameraVersion) {
      next.getTracks().forEach(track => track.stop());
      return;
    }
    stream = next;
    openStep(0, '[data-bill-action="capture"]');
  }

  async function selectImage(source, rotation = 0, version = ++imageVersion) {
    const canvas = drawBillImage(source, rotation);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.91));
    if (disposed || step !== 0 || version !== imageVersion) return;
    if (!blob) throw new Error('The photo could not be prepared. Try another image.');
    const nextWarning = billImageWarning(canvas);
    stopCamera();
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageBlob = blob;
    imageUrl = URL.createObjectURL(blob);
    warning = nextWarning;
    window.addEventListener('beforeunload', beforeUnload);
    openStep(0, '[type="submit"]');
  }

  async function change(event) {
    const target = event.target;
    if (target.matches('[data-bill-file]')) {
      const file = target.files[0];
      if (!file || pending) return;
      target.value = '';
      const version = ++imageVersion;
      if ((!billImageTypes.includes(file.type) && (file.type || !/\.(jpe?g|png|webp)$/i.test(file.name))) ||
          file.size > 20 * 1024 * 1024) {
        showError(new Error('Choose a JPG, PNG or WebP image under 20 MB.'));
        return;
      }
      const url = URL.createObjectURL(file);
      try {
        const source = await billImageElement(url);
        if (!disposed && step === 0 && version === imageVersion && !pending) await selectImage(source, 0, version);
      } catch {
        if (!disposed && step === 0 && version === imageVersion) showError(new Error('The image could not be opened. Try another JPG, PNG or WebP.'));
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    if (target.name === 'assignmentMode') {
      const index = target.closest('[data-bill-row]').dataset.billRow;
      draft.items[index].mode = target.value;
      renderAssignments(`[data-bill-row="${index}"] select`);
    }
  }

  function renderAssignments(focus) {
    const scroll = dialog.scrollTop;
    openStep(2, focus);
    dialog.scrollTop = scroll;
  }

  async function action(event) {
    const button = event.target.closest('[data-bill-action]');
    if (!button || pending) return;
    const name = button.dataset.billAction;
    const index = button.closest('[data-bill-row]')?.dataset.billRow;
    try {
      if (name === 'manual') requestClose(true);
      if (name === 'camera') await camera();
      if (name === 'stop-camera') {
        stopCamera();
        openStep(0);
      }
      if (name === 'capture') await selectImage(dialog.querySelector('video'));
      if (name === 'rotate') {
        const version = ++imageVersion;
        const source = await billImageElement(imageUrl);
        if (!disposed && step === 0 && version === imageVersion && !pending) await selectImage(source, 90, version);
      }
      if (name === 'enter' || name === 'resume') {
        if (!draft) {
          draft = makeBillDraft();
          draft.gstMode = 'added';
          window.addEventListener('beforeunload', beforeUnload);
        }
        openStep(1);
      }
      if (name === 'back') openStep(step - 1);
      if (name === 'add' || name === 'remove') {
        const scroll = dialog.scrollTop;
        if (name === 'add') draft.items.push(makeBillItem({ quantity: 1000 }));
        else draft.items.splice(Number(index), 1);
        openStep(1, name === 'add' ? `[data-bill-row="${draft.items.length - 1}"] [name="name"]` : '[data-bill-action="add"]');
        if (name === 'add') document.activeElement.scrollIntoView({ block: 'nearest' });
        else dialog.scrollTop = scroll;
      }
      if (name === 'everyone') {
        draft.items[index].equal = Object.fromEntries(activeMembers().map(person => [person.id, 1]));
        renderAssignments(`[data-bill-row="${index}"] [data-bill-action="everyone"]`);
      }
    } catch (error) {
      if (!disposed) showError(error);
    }
  }

  function update(event) {
    const input = event.target;
    const { name, value } = input;
    const fieldset = input.closest('[data-bill-row]');
    const item = draft?.items[fieldset?.dataset.billRow];
    if (step === 1) {
      if (item && ['name', 'quantity', 'unit_price', 'amount', 'tax'].includes(name)) {
        item[name] = value;
        if (name === 'quantity' || name === 'unit_price') {
          try {
            const unit = billPaise(item.unit_price, 'unit price', { required: true });
            const quantity = billQuantity(item.quantity, 'quantity');
            const extended = (BigInt(unit) * BigInt(quantity) + 500n) / 1000n;
            item.amount = billAmountInput(Number(extended));
            fieldset.querySelector('[name="amount"]').value = item.amount;
          } catch {
            // Let the user finish typing before recalculating this row.
          }
        }
      } else if (name === 'gstMode') draft.gstMode = value;
      else if (Object.hasOwn(draft.summary, name)) draft.summary[name] = value;
      else if (name === 'reason' || name === 'occurred_at') details[name] = value;
      updateReview();
    } else if (step === 2 && item) {
      if (name === 'equalShare') item.equal[input.dataset.person] = input.checked ? 1 : 0;
      if (name === 'quantityShare') item.quantityShares[input.dataset.person] = value;
      updateAssignments();
    } else if (step === 3 && Object.hasOwn(details, name)) {
      details[name] = value;
    }
  }

  function updateReview() {
    const summary = dialog.querySelector('[data-bill-totals]');
    let printable = true;
    let listed = 0;
    let itemTax = 0;
    draft.items.forEach((item, index) => {
      const status = dialog.querySelector(`[data-bill-row="${index}"] [data-bill-row-total]`);
      try {
        const amount = billPaise(item.amount, 'listed amount', { required: true });
        const tax = billPaise(item.tax, 'item GST') ?? 0;
        listed += amount;
        itemTax += tax;
        const included = draft.gstMode === 'included';
        status.textContent = included && tax > amount ? 'Included GST exceeds this item amount.' :
          `Base ${money(included ? amount - tax : amount)} · With entered item GST ${money(included ? amount : amount + tax)}`;
      } catch {
        printable = false;
        status.textContent = 'Check the listed amount and item GST.';
      }
    });
    if (!printable || !draft.items.length || !draft.gstMode) {
      summary.textContent = 'Complete the listed amounts and choose a GST treatment to calculate the total.';
      return;
    }
    try {
      const values = Object.fromEntries(billSummaryFields.map(([key, label]) => [
        key, billPaise(draft.summary[key], label.toLowerCase(), { signed: key === 'rounding' }) ?? 0,
      ]));
      const gst = Math.max(itemTax, values.cgst + values.sgst + values.igst);
      const charges = values.other_tax + values.service_charge + values.packaging_charge + values.delivery_charge + values.other_charge;
      const total = listed + (draft.gstMode === 'included' ? 0 : gst) + charges - values.discount + values.rounding;
      summary.textContent = `Listed subtotal ${money(listed)} · Calculated payable ${money(total)}` +
        (draft.summary.payable.trim() && values.payable !== total ? ` · Difference from receipt ${money(total - values.payable, true)}` : '');
    } catch {
      summary.textContent = 'Check the amounts in the bill summary.';
    }
  }

  function itemPeople(item, index, people) {
    if (item.mode === 'equal') return Object.fromEntries(people.filter(person => item.equal[person.id]).map(person => [person.id, 1]));
    return Object.fromEntries(people.flatMap(person => {
      const value = item.quantityShares[person.id]?.trim();
      if (!value || /^0+(?:\.0*)?$/.test(value)) return [];
      return [[person.id, billQuantity(value, `assigned quantity for item ${index + 1}`)]];
    }));
  }

  function updateAssignments() {
    const people = activeMembers();
    draft.items.forEach((item, index) => {
      const node = dialog.querySelector(`[data-bill-row="${index}"] [data-bill-assignment-status]`);
      try {
        const assigned = Object.values(itemPeople(item, index, people));
        node.textContent = !assigned.length ? 'Unassigned' : item.mode === 'equal' ?
          `${assigned.length} selected` :
          `${assigned.reduce((sum, count) => sum + count, 0) / 1000} of ${review.items[index].quantity / 1000} assigned`;
      } catch (error) {
        node.textContent = error.message;
      }
    });
  }

  async function run(form, name, task) {
    pending = name;
    controller = new AbortController();
    const fields = [...form.querySelectorAll('button, select, input')].filter(control => !control.disabled);
    fields.forEach(control => { control.disabled = true; });
    form.setAttribute('aria-busy', 'true');
    const alert = form.querySelector('.error');
    alert.hidden = true;
    const submitButton = form.querySelector('[type="submit"]');
    const label = submitButton.textContent;
    submitButton.textContent = { scan: 'Reading bill…', review: 'Checking bill…', preview: 'Calculating shares…', save: 'Saving expense…' }[name];
    try {
      await task(controller.signal);
    } catch (error) {
      if (!disposed) showError(error);
    } finally {
      pending = null;
      controller = null;
      fields.forEach(control => { control.disabled = false; });
      form.removeAttribute('aria-busy');
      submitButton.textContent = label;
      syncScanPause();
    }
  }

  function submit(event) {
    event.preventDefault();
    if (pending) return;
    const form = event.target;
    if (step === 0 && imageBlob && !stream && !scanPauseMessage()) {
      if (draft && !window.confirm('Scanning this image will replace the current bill items and assignments. Continue?')) return;
      stopCamera();
      run(form, 'scan', async signal => {
        const status = document.createElement('p');
        status.className = 'bill-status';
        status.setAttribute('role', 'status');
        status.textContent = 'Reading your bill and identifying items and taxes…';
        form.querySelector('.error').before(status);
        try {
          const response = await fetch('/api/bills/scan', {
            method: 'POST', headers: { 'Content-Type': imageBlob.type, 'X-Splitym-Member': String(member) },
            body: imageBlob, signal,
          });
          const receipt = await response.json();
          if (response.status === 429 && Number.isSafeInteger(receipt.bill_scan_retry_at)) {
            if (!disposed) pauseScanning(receipt.bill_scan_retry_at);
            return;
          }
          if (!response.ok) throw new Error(receipt.error || 'The bill could not be scanned. Try again.');
          if (disposed) return;
          draft = makeBillDraft(receipt);
          currencyUnknown = receipt.currency == null;
          details.reason = receipt.merchant?.trim().slice(0, 100) || 'Bill Split';
          details.occurred_at = localInputDate();
          if (receipt.date) details.occurred_at = `${receipt.date}T${details.occurred_at.split('T')[1]}`;
          openStep(1);
        } finally {
          status.remove();
        }
      });
    }
    if (step === 1) run(form, 'review', async signal => {
      bill = readBillDraft(draft);
      review = await api('/bills/review', { bill }, { signal });
      openStep(2);
    });
    if (step === 2) run(form, 'preview', async signal => {
      const people = activeMembers();
      assignments = draft.items.map((item, index) => ({ mode: item.mode, people: itemPeople(item, index, people) }));
      preview = await api('/bills/preview', { bill, assignments }, { signal });
      openStep(3);
    });
    if (step === 3) {
      const fields = new FormData(form);
      run(form, 'save', async signal => {
        const result = await api('/expenses/bill', {
          bill, assignments, request_key, payer: Number(fields.get('payer')), reason: fields.get('reason'),
          method: fields.get('method'), occurred_at: new Date(fields.get('occurred_at')).toISOString(),
        }, { signal });
        if (!disposed) await saved(result);
      });
    }
  }

  return { open: () => openStep(0), dispose, requestClose, syncScanPause, get saving() { return pending === 'save'; } };
}
