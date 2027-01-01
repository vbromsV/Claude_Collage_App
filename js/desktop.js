// PC extras: keyboard shortcuts, right-click menu and drag and drop from the file manager.
// All actions come from app.js through the `api` object.
import * as folders from './folders.js';

export function initDesktop(api) {
  const { state } = api;
  const sel = () => api.selectedSlotIndex();

  /* ---------------- keyboard ---------------- */
  const NOT_TEXT = ['checkbox', 'button', 'range', 'color', 'file'];
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    const mod = e.ctrlKey || e.metaKey;
    const tag = (e.target && e.target.tagName) || '';
    const typing = tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable ||
      (tag === 'INPUT' && !NOT_TEXT.includes(e.target.type));
    const onButton = tag === 'BUTTON' || (tag === 'INPUT' && NOT_TEXT.includes(e.target.type));
    const key = e.key;

    if (key === 'Escape') {
      if (closeMenu()) { e.preventDefault(); return; }
      if (api.isModalOpen()) { api.closeDialog(); e.preventDefault(); return; }
      if (typing) { e.target.blur(); return; }
      if (state.sel.type === 'text') { api.selectSlot(api.lastSlot()); e.preventDefault(); }
      return;
    }
    if (api.isModalOpen()) {
      if (mod && key === 'Enter') { // finish a text without reaching for the mouse
        const ok = document.querySelector('#modalActions .btn.primary');
        if (ok) { e.preventDefault(); ok.click(); }
      }
      return;
    }

    if (mod && !e.altKey) {
      const k = key.toLowerCase();
      if (k === 's') { e.preventDefault(); api.save(e.shiftKey ? 'saveas' : 'quick'); }
      else if (k === 'o') { e.preventDefault(); api.openAddPicker(); }
      else if (typing) return; // the field's own undo and copy
      else if (k === 'z') { e.preventDefault(); if (e.shiftKey) api.redo(); else api.undo(); }
      else if (k === 'y') { e.preventDefault(); api.redo(); }
      else if (k === 'c' && !String(window.getSelection())) { e.preventDefault(); api.copyCollage(); }
      return;
    }
    if (typing || e.altKey) return;

    const slotIdx = sel();
    switch (key) {
      case '1': case '2': case '3':
        if (Number(key) <= state.slots.length) { e.preventDefault(); api.selectSlot(Number(key) - 1); }
        return;
      case 'f': case 'F': e.preventDefault(); api.flipSlot(slotIdx); return;
      case 'r': case 'R':
        e.preventDefault();
        if (e.shiftKey) api.randomizeAll(); else api.randomizeSelected(slotIdx);
        return;
      case 'p': case 'P': e.preventDefault(); api.togglePlayback(); return;
      case 'b': case 'B': e.preventDefault(); api.backShuffle(); return;
      case 'l': case 'L':
        if (state.slots[slotIdx].collection.length) { e.preventDefault(); api.toggleLock(slotIdx); }
        return;
      case ' ':
        if (onButton) return;
        e.preventDefault();
        api.randomizeAll();
        return;
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
        if (tag === 'INPUT') return; // sliders use the arrows themselves
        e.preventDefault();
        const step = e.shiftKey ? 5 : 1;
        api.nudgeSelected(key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0,
          key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0);
        return;
      }
      case '+': case '=': e.preventDefault(); api.resizeSelected(e.shiftKey ? 1.25 : 1.1); return;
      case '-': case '_': e.preventDefault(); api.resizeSelected(e.shiftKey ? 0.8 : 1 / 1.1); return;
      case 'q': case 'Q': e.preventDefault(); api.rotateSlotBy(slotIdx, e.shiftKey ? -1 : -5); return;
      case 'e': case 'E':
        e.preventDefault(); api.rotateSlotBy(slotIdx, e.shiftKey ? 1 : 5); return;
      case '0': e.preventDefault(); api.resetSlot(slotIdx); return;
      case 't': case 'T': e.preventDefault(); api.addText(); return;
      case 'Delete': case 'Backspace':
        if (state.sel.type === 'text') { e.preventDefault(); api.removeSelectedText(); }
        return;
      case 'Enter':
        if (onButton) return;
        if (state.sel.type === 'text') { e.preventDefault(); api.editSelectedText(); }
        return;
      default:
    }
  });

  document.addEventListener('paste', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (api.isModalOpen() || tag === 'TEXTAREA' || (tag === 'INPUT' && !NOT_TEXT.includes(e.target.type))) return;
    const files = e.clipboardData ? [...e.clipboardData.files] : [];
    if (!files.length) return;
    e.preventDefault();
    api.pasteImages(files);
  });

  /* ---------------- right-click menu ---------------- */
  let menu = null;
  function closeMenu() {
    if (!menu) return false;
    menu.remove();
    menu = null;
    return true;
  }
  function openMenu(x, y, items) {
    closeMenu();
    menu = document.createElement('div');
    menu.className = 'ctx-menu';
    menu.setAttribute('role', 'menu');
    items.forEach((it) => {
      if (it === '-') {
        const hr = document.createElement('div');
        hr.className = 'ctx-sep';
        menu.appendChild(hr);
        return;
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.textContent = it.label;
      if (it.hint) { const s = document.createElement('span'); s.textContent = it.hint; b.appendChild(s); }
      if (it.danger) b.classList.add('danger');
      b.disabled = !!it.disabled;
      b.addEventListener('click', () => { closeMenu(); it.run(); });
      menu.appendChild(b);
    });
    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + 'px';
    const first = menu.querySelector('button:not(:disabled)');
    if (first) first.focus({ preventScroll: true });
  }
  api.stage.addEventListener('contextmenu', (e) => {
    if (!window.matchMedia('(pointer: fine)').matches) return;
    e.preventDefault();
    const hit = api.hitAt(e.clientX, e.clientY);
    if (hit.type === 'text') {
      api.selectText(hit.id);
      openMenu(e.clientX, e.clientY, [
        { label: 'Edit text', hint: 'Enter', run: () => api.editText(hit.id) },
        { label: 'Duplicate', run: () => api.duplicateText(hit.id) },
        '-',
        { label: 'Delete', hint: 'Del', danger: true, run: () => api.removeSelectedText() },
      ]);
    } else if (hit.type === 'slot') {
      const i = hit.index;
      api.selectSlot(i);
      const s = state.slots[i];
      const items = [
        { label: s.img ? 'Change image…' : 'Add image…', run: () => api.openChangePicker(i) },
      ];
      if (s.img) {
        items.push({ label: 'Flip', hint: 'F', run: () => api.flipSlot(i) });
        items.push({ label: 'Reset position and zoom', hint: '0', run: () => api.resetSlot(i) });
      }
      if (s.collection.length) {
        items.push({ label: 'Randomize this slot', hint: 'R', run: () => api.randomizeSelected(i) });
        items.push({ label: s.locked ? 'Unlock' : 'Lock (skip in Randomize all)', hint: 'L', run: () => api.toggleLock(i) });
      }
      if (state.back.length) items.push({ label: 'Back to previous shuffle', hint: 'B', run: () => api.backShuffle() });
      items.push({ label: 'Add text', hint: 'T', run: () => api.addText() });
      if (state.slots.some((sl) => sl.img)) items.push({ label: 'Copy collage', hint: 'Ctrl+C', run: () => api.copyCollage() });
      if (s.img) { items.push('-'); items.push({ label: 'Remove image', danger: true, run: () => api.removeSlotImage(i) }); }
      openMenu(e.clientX, e.clientY, items);
    }
  });
  document.addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);
  window.addEventListener('blur', closeMenu);
  window.addEventListener('resize', closeMenu);
  document.addEventListener('wheel', () => closeMenu(), { passive: true });

  /* ---------------- drag and drop from the file manager ---------------- */
  // Stop the browser from opening a dropped file in place of the app.
  window.addEventListener('dragover', (e) => { if (folders.dropHasFiles(e.dataTransfer)) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (folders.dropHasFiles(e.dataTransfer)) e.preventDefault(); });

  const stage = api.stage;
  stage.addEventListener('dragover', (e) => {
    if (!folders.dropHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    api.setDropSlot(api.slotAt(e.clientX, e.clientY)); // the slot, also when a text lies on top
  });
  stage.addEventListener('dragleave', () => api.setDropSlot(-1));
  stage.addEventListener('drop', async (e) => {
    if (!folders.dropHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    const slot = api.slotAt(e.clientX, e.clientY);
    const captured = folders.captureDrop(e.dataTransfer); // must happen right now
    api.setDropSlot(-1);
    let files = captured.files;
    if (captured.entries.some((en) => en.isDirectory)) files = await folders.filesFromCapturedDrop(captured, { recursive: false });
    await api.dropImages(slot, files);
  });

  // Collection cards in the side panel
  const list = document.getElementById('collectionList');
  list.addEventListener('dragover', (e) => {
    if (!folders.dropHasFiles(e.dataTransfer)) return;
    const card = e.target.closest('.coll');
    if (!card) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    list.querySelectorAll('.coll.drop').forEach((c) => { if (c !== card) c.classList.remove('drop'); });
    card.classList.add('drop');
  });
  list.addEventListener('dragleave', (e) => {
    const card = e.target.closest('.coll');
    if (card && !card.contains(e.relatedTarget)) card.classList.remove('drop');
  });
  list.addEventListener('drop', async (e) => {
    const card = e.target.closest('.coll');
    list.querySelectorAll('.coll.drop').forEach((c) => c.classList.remove('drop'));
    if (!card || !folders.dropHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    const index = Number(card.dataset.slot);
    const captured = folders.captureDrop(e.dataTransfer); // must happen right now
    const hasDir = captured.entries.some((en) => en.isDirectory);
    if (hasDir) {
      const recursive = api.includeSubfolders();
      const dirs = folders.folderSupported ? await folders.droppedDirectoryHandles(captured) : [];
      if (dirs.length) { await api.linkFolder(index, dirs[0]); return; }
      const files = await folders.filesFromCapturedDrop(captured, { recursive });
      await api.importCollection(index, files, false);
      return;
    }
    await api.importCollection(index, captured.files, true);
  });
}
