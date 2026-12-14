(() => {
  'use strict';

  const boardPanel = document.querySelector('#chfs-paste-board');
  const parts = Object.fromEntries(
    Array.from(boardPanel.querySelectorAll('[data-part]'), element => [element.dataset.part, element])
  );
  const entryPattern = /^pb_(\d{13})_([a-f\d]{16})_(t|f)_(.+)$/su;
  let destination = '';
  let pendingFiles = [];
  let accessVersion = 0;
  let sending = false;
  let previews;

  function selectedPath() {
    const segments = location.hash.slice(1).split('/').filter(Boolean).map(decodeURIComponent);
    if (segments.some(segment => segment === '.' || segment === '..' || segment.includes('/'))) {
      throw new Error('无法识别当前目录，请返回文件列表重新选择。');
    }
    // Opening the generated directory in CHFS still refers to the same board.
    if (segments.at(-1) === 'paste_board') segments.pop();
    return {
      label: '/' + segments.join('/'),
      encoded: '/' + segments.map(encodeURIComponent).join('/')
    };
  }

  function responseError(response) {
    if (response.status === 401 || response.status === 403) {
      return new Error('当前账号权限不足，请检查登录状态和目录权限。');
    }
    if (response.status === 413) return new Error('文件超出服务允许的上传大小。');
    return new Error('CHFS 请求失败（' + response.status + '）。');
  }

  async function directory(path, allowMissing = false) {
    const response = await fetch('/chfs/files?filepath=' + path, { cache: 'no-store' });
    if (allowMissing && response.status === 400) return null;
    if (!response.ok) throw responseError(response);
    return response.json();
  }

  function status(message) {
    parts.status.textContent = message;
  }

  function renderPending() {
    parts.pending.replaceChildren(...pendingFiles.map(file => {
      const item = document.createElement('li');
      item.textContent = file.name;
      return item;
    }));
    parts.pending.hidden = pendingFiles.length === 0;
  }

  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const selection = document.getSelection();
    const source = document.createElement('textarea');
    const previousFocus = document.activeElement;
    source.value = text;
    source.style.cssText = 'position:fixed;left:-10000px;';
    boardPanel.append(source);
    source.select();
    try {
      if (!document.execCommand('copy')) throw new Error('复制失败');
    } finally {
      source.remove();
      selection?.removeAllRanges();
      previousFocus?.focus();
    }
  }

  function renderHistory(files, boardPath) {
    previews = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        previews.unobserve(target);
        target.loadText();
      }
    }, { root: parts.history });

    const entries = files.flatMap(file => {
      const match = file.dir ? null : entryPattern.exec(file.name);
      if (!match || !file.mask.includes('R')) return [];
      return [{ file, kind: match[3], name: match[4] }];
    }).sort((a, b) =>
      a.file.modified.localeCompare(b.file.modified) || a.file.name.localeCompare(b.file.name)
    );

    parts.history.hidden = entries.length === 0;
    let lastMinute = '';
    for (const { file, kind, name } of entries) {
      const minute = file.modified.slice(0, 16);
      if (minute !== lastMinute) {
        const time = document.createElement('time');
        time.dateTime = file.modified.replace(' ', 'T');
        time.textContent = minute;
        parts.thread.append(time);
        lastMinute = minute;
      }
      const article = document.createElement('article');
      const url = '/chfs/shared' + boardPath + '/' + encodeURIComponent(file.name);
      if (kind === 't') {
        const body = document.createElement('pre');
        body.className = 'paste-bubble';
        body.textContent = '正在读取文本…';
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'paste-copy';
        copy.textContent = '复制';
        copy.setAttribute('aria-label', '复制文本');
        copy.disabled = true;
        body.loadText = async () => {
          try {
            const response = await fetch(url, { cache: 'no-store' });
            if (!response.ok) throw responseError(response);
            const text = await response.text();
            if (!body.isConnected) return;
            const history = parts.history;
            const atBottom = history.scrollHeight - history.clientHeight - history.scrollTop < 36;
            body.textContent = text;
            if (atBottom) history.scrollTop = history.scrollHeight;
            copy.disabled = false;
            copy.addEventListener('click', async () => {
              try {
                await copyText(text);
                status('已复制。');
              } catch {
                status('复制失败，可以选中文本后手动复制。');
              }
            });
          } catch (error) {
            body.textContent = error.message;
          }
        };
        article.append(body, copy);
        previews.observe(body);
      } else {
        const download = document.createElement('a');
        download.className = 'paste-bubble paste-attachment';
        download.href = url;
        download.download = name;
        download.setAttribute('aria-label', '下载 ' + name);
        const icon = document.createElement('span');
        icon.className = 'paste-attachment-icon glyphicon glyphicon-file';
        icon.setAttribute('aria-hidden', 'true');
        const title = document.createElement('span');
        title.className = 'paste-attachment-name';
        title.textContent = name;
        download.append(icon, title);
        article.append(download);
      }
      parts.thread.append(article);
    }
    parts.history.scrollTop = parts.history.scrollHeight;
    return entries.length;
  }

  function clearHistory() {
    previews?.disconnect();
    parts.thread.replaceChildren();
    parts.history.hidden = true;
  }

  async function refresh() {
    const version = ++accessVersion;
    parts.composer.hidden = true;
    clearHistory();
    status('正在读取目录…');
    try {
      const selected = selectedPath();
      const boardPath = selected.encoded.replace(/\/$/, '') + '/paste_board';
      parts.path.textContent = selected.label;
      parts.path.title = selected.label;
      if (destination !== boardPath) {
        pendingFiles = [];
        parts.text.value = '';
        renderPending();
        destination = boardPath;
      }
      const parent = await directory(selected.encoded);
      if (version !== accessVersion) return;
      if (parent.virtualRoot) {
        status('请先打开一个共享文件夹。');
        return;
      }
      const board = await directory(boardPath, true);
      if (version !== accessVersion) return;
      const mask = (board || parent).currentMask;
      parts.composer.hidden = !mask.includes('W');
      if (!mask.includes('R')) {
        status('当前账号没有读取粘贴历史的权限。');
        return;
      }
      const count = board ? renderHistory(board.files, boardPath) : 0;
      status(count ? '' : '还没有粘贴记录。');
    } catch (error) {
      if (version === accessVersion) status(error.message);
    }
  }

  async function ensureBoard(path) {
    if (await directory(path, true)) return;
    const form = new FormData();
    form.append('filepath', path);
    const response = await fetch('/chfs/newdir', { method: 'POST', body: form });
    // Another sender may have created the directory while this request ran.
    if (!response.ok && !(await directory(path, true))) throw responseError(response);
  }

  function storedName(kind, name) {
    const random = Array.from(crypto.getRandomValues(new Uint8Array(8)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const stored = 'pb_' + Date.now() + '_' + random + '_' + kind + '_' + name;
    if (new TextEncoder().encode(stored).length > 255) {
      throw new Error('文件名过长，请缩短后再发送。');
    }
    return stored;
  }

  async function upload(path, content, kind, name) {
    const form = new FormData();
    form.append('folder', path);
    form.append('file', content, storedName(kind, name));
    const response = await fetch('/chfs/upload', { method: 'POST', body: form });
    if (response.status !== 201) throw responseError(response);
  }

  async function send() {
    if (sending || parts.composer.hidden) return;
    const text = parts.text.value;
    const files = pendingFiles.slice();
    if (!text.trim() && !files.length) return;

    const path = destination;
    const focusedText = document.activeElement === parts.text;
    sending = true;
    parts.send.disabled = parts.text.disabled = parts.files.disabled = true;
    status('正在发送…');
    const failures = [];
    let textSent = false;
    const completed = new Set();
    try {
      await ensureBoard(path);
      if (text.trim()) {
        try {
          await upload(path, new Blob([text], { type: 'text/plain;charset=utf-8' }), 't', '文本.txt');
          textSent = true;
        } catch (error) {
          failures.push('文本：' + error.message);
        }
      }
      for (const file of files) {
        try {
          await upload(path, file, 'f', file.name);
          completed.add(file);
        } catch (error) {
          failures.push(file.name + '：' + error.message);
        }
      }
    } catch (error) {
      failures.push(error.message);
    } finally {
      sending = false;
      parts.send.disabled = parts.text.disabled = parts.files.disabled = false;
      if (destination === path) {
        if (textSent) parts.text.value = '';
        pendingFiles = pendingFiles.filter(file => !completed.has(file));
        renderPending();
        await refresh();
        if (destination === path && failures.length) status(failures.join(' '));
        if (destination === path && focusedText && document.activeElement === document.body) {
          parts.text.focus({ preventScroll: true });
        }
      }
    }
  }

  function rowName(row) {
    return row.cells[0]?.querySelector('.iconFilenameContainer a')?.textContent;
  }

  function mountFileSearch(toolbar, files, tableBody) {
    const searchControl = document.querySelector('#searchCtrl');
    const search = searchControl?.querySelector('#searchText');
    if (!search || !tableBody) return;

    searchControl.classList.remove('col-lg-3', 'col-md-3', 'col-sm-8', 'col-xs-10');
    search.type = 'search';
    search.setAttribute('aria-label', '搜索文件名');
    search.removeAttribute('set-lan');
    for (const [id, label] of [
      ['searchMenuBtn', '切换搜索范围'],
      ['btnSearch', '执行全站文件名搜索'],
    ]) {
      const button = searchControl.querySelector('#' + id);
      if (!button) continue;
      button.setAttribute('role', 'button');
      button.setAttribute('aria-label', label);
      button.tabIndex = 0;
      button.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        button.click();
      });
    }
    toolbar.prepend(searchControl);

    const result = document.createElement('p');
    result.dataset.fileSearchStatus = '';
    result.setAttribute('role', 'status');
    result.hidden = true;
    files.insertBefore(result, toolbar.nextSibling);

    const isGlobal = () => Number(window.searchMode) === 2;
    const fold = text => text.normalize('NFC').toLocaleLowerCase();

    function filterByName() {
      const keyword = isGlobal() ? '' : fold(search.value.trim());
      let filesInDirectory = 0;
      let matches = 0;
      for (const row of tableBody.rows) {
        const name = rowName(row);
        if (name === undefined) continue;
        filesInDirectory++;
        const matchesName = !keyword || fold(name).includes(keyword);
        row.hidden = !matchesName;
        if (matchesName) matches++;
      }
      result.hidden = !keyword || filesInDirectory === 0;
      result.textContent = matches ? '找到 ' + matches + ' 项' : '没有匹配的文件或文件夹。';
    }

    function updatePlaceholder() {
      search.placeholder = isGlobal() ? '全站搜索文件名' : '搜索当前目录文件名';
    }

    search.addEventListener('input', filterByName);
    search.addEventListener('compositionend', filterByName);
    search.addEventListener('keydown', event => {
      if (isGlobal() || event.key !== 'Escape' || !search.value) return;
      event.preventDefault();
      search.value = '';
      filterByName();
    });
    // Use the native keyboard handler for its existing whole-server search only.
    search.addEventListener('keyup', event => {
      if (!isGlobal() || event.isComposing) event.stopImmediatePropagation();
    }, true);

    let lastGlobalMode = isGlobal();
    searchControl.addEventListener('click', event => {
      if (!event.target.closest('.dropdown-menu a') || lastGlobalMode === isGlobal()) return;
      lastGlobalMode = isGlobal();
      if (!lastGlobalMode) {
        const keyword = search.value;
        window.list();
        search.value = keyword;
      }
      updatePlaceholder();
      filterByName();
    });
    new MutationObserver(filterByName).observe(tableBody, { childList: true });
    updatePlaceholder();
  }

  function mountFileSorting(toolbar, table) {
    const control = document.querySelector('#chfs-file-sort');
    const select = control?.querySelector('select');
    const tableBody = table.tBodies[0];
    const nativeTable = window.jQuery?.(table);
    if (!select || !tableBody || !nativeTable?.tablesortby) return;

    const columns = ['name', 'size', 'time'];
    const typePreference = 'chfsDirectoryTypeSort';
    const collator = new Intl.Collator(document.documentElement.lang || undefined,
      { sensitivity: 'base', numeric: true });
    const headers = Array.from(table.tHead.rows[0].cells);
    const nativeMarker = () => headers.find(header =>
      header.classList.contains('sort_asc') || header.classList.contains('sort_desc')
    );

    function sortByType() {
      const rows = Array.from(tableBody.rows);
      if (rows.length < 2 || rows.some(row => !row.cells[0]?.hasAttribute('data-sort'))) return;
      const entries = rows.map(row => {
        const folder = row.cells[1].dataset.sort === '-1';
        const name = rowName(row) ?? row.cells[0].textContent;
        const dot = name.lastIndexOf('.');
        return { row, folder, name, extension: !folder && dot > 0 ? name.slice(dot + 1) : '' };
      });
      const direction = select.value === 'type-desc' ? -1 : 1;
      entries.sort((a, b) => {
        if (a.folder !== b.folder) return a.folder ? -1 : 1;
        if (Boolean(a.extension) !== Boolean(b.extension)) return a.extension ? -1 : 1;
        return direction * collator.compare(a.extension, b.extension) || collator.compare(a.name, b.name);
      });
      if (entries.every((entry, index) => entry.row === rows[index])) return;
      // Preserve the native rows and their events without observing our own moves.
      rowsObserver.disconnect();
      tableBody.append(...entries.map(entry => entry.row));
      rowsObserver.observe(tableBody, { childList: true });
    }

    function selectNativeOrder() {
      const marker = nativeMarker();
      if (!marker || !columns[marker.cellIndex]) return;
      localStorage.removeItem(typePreference);
      select.value = columns[marker.cellIndex] + (marker.classList.contains('sort_desc') ? '-desc' : '-asc');
    }

    function applyTypeOrder() {
      localStorage.setItem(typePreference, select.value);
      for (const header of headers) header.classList.remove('sort_asc', 'sort_desc');
      nativeTable.settablesortmarkers();
      sortByType();
    }

    const rowsObserver = new MutationObserver(() => {
      if (select.value.startsWith('type-')) sortByType();
    });
    rowsObserver.observe(tableBody, { childList: true });
    toolbar.append(control);
    control.hidden = false;

    const savedType = localStorage.getItem(typePreference);
    if (savedType === 'type-asc' || savedType === 'type-desc') {
      select.value = savedType;
      applyTypeOrder();
    } else {
      selectNativeOrder();
    }
    // Clicking a native column header also changes the selection in the menu.
    table.tHead.addEventListener('click', selectNativeOrder);
    select.addEventListener('change', () => {
      const [field, direction] = select.value.split('-');
      if (field === 'type') {
        applyTypeOrder();
        return;
      }
      const index = columns.indexOf(field);
      nativeTable.tablesortby(index, direction === 'desc');
      localStorage.setItem('sortColumn', String(index + 1));
      localStorage.setItem('sortDirectionClass', 'sort_' + direction);
      localStorage.removeItem(typePreference);
    });
  }

  function mount() {
    const breadcrumb = document.querySelector('#maincontainer #breadcrumb');
    const table = document.querySelector('#maincontainer #table');
    const fileList = table?.closest('.table-responsive');
    if (!breadcrumb || !fileList || breadcrumb.parentElement !== fileList.parentElement) return;

    const layout = document.createElement('div');
    layout.id = 'chfs-paste-layout';
    const files = document.createElement('div');
    files.id = 'chfs-paste-files';
    const toolbar = document.createElement('div');
    toolbar.id = 'chfs-file-toolbar';
    breadcrumb.before(layout);
    files.append(breadcrumb, toolbar, fileList);
    layout.append(boardPanel, files);
    layout.closest('#maincontainer').classList.add('chfs-paste-shell');
    boardPanel.hidden = false;
    mountFileSorting(toolbar, table);
    mountFileSearch(toolbar, files, table.tBodies[0]);

    const userButton = document.querySelector('#userBtn');
    if (userButton) new MutationObserver(refresh).observe(userButton, { childList: true, subtree: true });
    parts.refresh.addEventListener('click', refresh);
    window.addEventListener('hashchange', refresh);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refresh();
    });
    refresh();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
  parts.composer.addEventListener('submit', event => {
    event.preventDefault();
    send();
  });
  parts.files.addEventListener('change', () => {
    pendingFiles.push(...parts.files.files);
    parts.files.value = '';
    renderPending();
  });
  parts.text.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    send();
  });
  parts.text.addEventListener('paste', event => {
    const files = Array.from(event.clipboardData.files);
    if (files.length) {
      event.preventDefault();
      const hasDraft = Boolean(parts.text.value || pendingFiles.length);
      pendingFiles.push(...files);
      renderPending();
      if (!hasDraft) send();
    } else if (!parts.text.value) {
      const text = event.clipboardData.getData('text/plain');
      if (!text.trim()) return;
      event.preventDefault();
      parts.text.value = text;
      send();
    }
  });
})();
