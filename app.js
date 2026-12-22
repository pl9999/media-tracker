    /* Never shown inside another site's frame (clickjacking): a framed copy blanks itself. */
    if (window.top !== window.self) {
      document.documentElement.innerHTML = '';
      throw new Error('This page cannot be displayed in a frame.');
    }

    var rawData = { movies: [], tvShows: [], movieRecommendations: [], tvRecommendations: [] };
    /* ================================================================
       Configuration: set GAS_URL to your Apps Script web app URL
       (…/macros/s/…/exec). It is not a secret: every request must also
       carry the access code, which is entered once on each device and
       is never stored in this repository.
       ================================================================ */
    var GAS_URL = 'https://script.google.com/macros/s/AKfycbxpuVLtJwAZWK_DTKceyfHrg79qcb_nhJd2RJ_IBygdXEL0YahAfsdsExINwFmZ3gDLPg/exec';
    var ACCESS_KEY = 'mt_access_code';
    var memoryAccessCode = '';

    function getAccessCode() {
      if (memoryAccessCode) return memoryAccessCode;
      try { return localStorage.getItem(ACCESS_KEY) || ''; } catch (e) { return ''; }
    }
    function isCodeSavedOnDevice() {
      try { var c = getAccessCode(); return !!c && localStorage.getItem(ACCESS_KEY) === c; } catch (e) { return false; }
    }
    /* A newly typed code lives in memory only until the server accepts it (see applyLoadedData). */
    function persistAccessCode() {
      var c = getAccessCode();
      if (!c) return;
      try { localStorage.setItem(ACCESS_KEY, c); } catch (e) {}
    }
    function clearAccessCode() {
      memoryAccessCode = '';
      try { localStorage.removeItem(ACCESS_KEY); } catch (e) {}
    }

    function gasCall(action, args) {
      if (!/^https:\/\/script\.google\.com\//.test(GAS_URL)) {
        var cfg = new Error('GAS_URL is not set. Open app.js and paste your web app URL (https://script.google.com/macros/s/.../exec) at the top.');
        cfg.config = true;
        return Promise.reject(cfg);
      }
      return fetch(GAS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: action, args: args || [], token: getAccessCode() }),
        credentials: 'omit',
        referrerPolicy: 'no-referrer'
      })
        .then(function(res) { return res.json(); })
        .then(function(j) {
          if (j && j.ok) return j.result;
          var err = new Error((j && j.error) || 'Request failed');
          if (j && j.code === 401) err.unauthorized = true;
          throw err;
        });
    }

    /* Small stand-in for GAS.run: GAS.run.withSuccessHandler(fn).withFailureHandler(fn).apiName(args) */
    var GAS = {
      get run() {
        var onOk = function() {};
        var onFail = function(e) { console.error(e); };
        var proxy = new Proxy({}, {
          get: function(_, name) {
            if (name === 'withSuccessHandler') return function(fn) { onOk = fn; return proxy; };
            if (name === 'withFailureHandler') return function(fn) { onFail = fn; return proxy; };
            return function() {
              var args = Array.prototype.slice.call(arguments);
              if (QUEUEABLE[name]) { queueableCall(String(name), args, onOk, onFail); return; }
              gasCall(String(name), args).then(
                function(res) { onOk(res); },
                function(err) {
                  if (err && err.unauthorized) {
                    var had = !!getAccessCode();
                    clearAccessCode();
                    showLogin(had ? 'That access code was not accepted.' : '');
                  }
                  onFail(err);
                }
              );
            };
          }
        });
        return proxy;
      }
    };

    function showLogin(message) {
      var overlay = document.getElementById('loginOverlay');
      overlay.classList.add('show');
      document.getElementById('loginError').textContent = message || '';
      var input = document.getElementById('loginInput');
      input.value = '';
      setTimeout(function() { input.focus(); }, 50);
    }

    function submitLogin() {
      var input = document.getElementById('loginInput');
      var code = input.value.trim();
      if (!code) return;
      memoryAccessCode = code;
      input.value = '';
      document.getElementById('loginOverlay').classList.remove('show');
      startLoad();
    }

    function lockDevice() {
      clearAccessCode();
      clearSnapshot();
      preparedExport = null;                    // the export holds the whole library
      rawData = { movies: [], tvShows: [], movieRecommendations: [], tvRecommendations: [] };
      document.getElementById('mediaGrid').innerHTML = '';
      showLogin('');
    }

    /* ================================================================
       Export all data (Settings): one ZIP with a CSV file per sheet
       ================================================================ */
    /* which version of the spreadsheet script is live: an old deployment is the usual reason a newer feature says "Unknown action" */
    var EXPECTED_BACKEND_VERSION = '3.16';
    var backendVersion = '';
    var serverDataLoaded = false;

    function versionLess(a, b) {
      var x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
      for (var i = 0; i < Math.max(x.length, y.length); i++) {
        var p = x[i] || 0, q = y[i] || 0;
        if (p !== q) return p < q;
      }
      return false;
    }

    /* the one-line note at the bottom of Settings: {text, warn} */
    function backendNote() {
      var fix = ' Paste the latest script and deploy a new version (Deploy > Manage deployments > Edit > New version).';
      if (!serverDataLoaded) return { text: 'Checking the spreadsheet script...', warn: false };
      if (!backendVersion) return { text: 'Spreadsheet script: older than ' + EXPECTED_BACKEND_VERSION + ' (it does not report a version).' + fix, warn: true };
      if (versionLess(backendVersion, EXPECTED_BACKEND_VERSION)) return { text: 'Spreadsheet script ' + backendVersion + ': this app expects ' + EXPECTED_BACKEND_VERSION + ' or newer.' + fix, warn: true };
      return { text: 'Spreadsheet script version ' + backendVersion, warn: false };
    }

    function updateBackendNote() {
      var el = document.getElementById('backendNote');
      if (!el) return;
      var n = backendNote();
      el.textContent = n.text;
      el.className = 'settings-footnote' + (n.warn ? ' warn' : '');
    }

    var preparedExport = null;     // {fileName, bytes, summary}: kept in memory only, cleared by "Lock this device"
    var exportBusy = false;

    /* one CSV cell. Text that a spreadsheet could read as a formula gets a ' in front of it. */
    function csvCell(v) {
      if (v === null || v === undefined) return '';
      if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
      var s = String(v);
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
      if (/[",\r\n]/.test(s) || /^\s|\s$/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
      return s;
    }

    function csvFromRows(rows) {
      if (!rows.length) return '';                      // an empty sheet is an empty file, not a blank line
      return rows.map(function(r) { return r.map(csvCell).join(','); }).join('\r\n') + '\r\n';
    }

    function exportFileName(sheetName) {
      var n = String(sheetName).replace(/[\\/:*?"<>|]+/g, ' - ').replace(/\s+/g, ' ').trim();
      return (n || 'Sheet') + '.csv';
    }

    var crcTable = null;
    function crc32(bytes) {
      if (!crcTable) {
        crcTable = new Uint32Array(256);
        for (var n = 0; n < 256; n++) {
          var c = n;
          for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
          crcTable[n] = c >>> 0;
        }
      }
      var crc = 0xFFFFFFFF;
      for (var i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
      return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    /* a plain (uncompressed) ZIP file made here, so no outside code is needed. files: [{name, data: Uint8Array}] */
    function makeZip(files) {
      var enc = new TextEncoder();
      var now = new Date();
      var dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
      var dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
      var parts = [], central = [], offset = 0;
      files.forEach(function(f) {
        var nameBytes = enc.encode(f.name);
        var crc = crc32(f.data);
        var local = new Uint8Array(30 + nameBytes.length);
        var lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, 0, true);
        lv.setUint16(10, dosTime, true); lv.setUint16(12, dosDate, true); lv.setUint32(14, crc, true);
        lv.setUint32(18, f.data.length, true); lv.setUint32(22, f.data.length, true); lv.setUint16(26, nameBytes.length, true); lv.setUint16(28, 0, true);
        local.set(nameBytes, 30);
        parts.push(local, f.data);
        var cen = new Uint8Array(46 + nameBytes.length);
        var cv = new DataView(cen.buffer);
        cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
        cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true); cv.setUint32(16, crc, true);
        cv.setUint32(20, f.data.length, true); cv.setUint32(24, f.data.length, true); cv.setUint16(28, nameBytes.length, true);
        cv.setUint32(42, offset, true);
        cen.set(nameBytes, 46);
        central.push(cen);
        offset += local.length + f.data.length;
      });
      var centralSize = central.reduce(function(n, c) { return n + c.length; }, 0);
      var end = new Uint8Array(22);
      var ev = new DataView(end.buffer);
      ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
      ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
      var all = parts.concat(central, [end]);
      var total = all.reduce(function(n, p) { return n + p.length; }, 0);
      var out = new Uint8Array(total), pos = 0;
      all.forEach(function(p) { out.set(p, pos); pos += p.length; });
      return out;
    }

    function exportReadme(res, counts) {
      var lines = [
        'MEDIA TRACKER EXPORT',
        'Exported: ' + res.exportedAt + (res.timeZone ? ' (' + res.timeZone + ')' : ''),
        '',
        'FILES (one per sheet, with the same columns as the spreadsheet)'
      ];
      counts.forEach(function(c) { lines.push('- ' + c.file + ' - ' + c.rows + ' row' + (c.rows === 1 ? '' : 's') + ' (including the header row)'); });
      lines.push('',
        'HOW TO OPEN OR IMPORT',
        '- Google Sheets: File > Import > Upload, choose a file, "Insert new sheet(s)", separator "Comma", and tick "Convert text to numbers, dates and formulas".',
        '- Excel: Data > From Text/CSV, file origin "65001: Unicode (UTF-8)", delimiter "Comma".',
        '',
        'NOTES',
        '- Dates are written as yyyy-mm-dd so they import the same way in any language or region. "TBC" and "N/A" are kept as text.',
        '- Links are plain web addresses. To make a link column clickable again in a spreadsheet, use =HYPERLINK(L2,"IMDB link") (change L2 to the first cell).',
        '- Checkboxes are TRUE or FALSE. Rotten Tomatoes is a number (90 means 90%).',
        '- TV shows: each show is a row, followed by its season rows (indented 2 spaces) and its episode rows (indented 4 spaces), as in the spreadsheet.',
        "- Any text that a spreadsheet could read as a formula (starting with = + - or @) has a ' put in front of it.",
        '- Not included: formatting, dropdown lists, row grouping, and the keys and access code (left out on purpose, for security).',
        '- This export contains your full viewing history. Keep it somewhere safe.',
        '');
      return lines.join('\r\n');
    }

    function buildExport(res) {
      var enc = new TextEncoder();
      var bom = new Uint8Array([0xEF, 0xBB, 0xBF]);          // so Excel opens the accents correctly
      var files = [], counts = [], totalRows = 0;
      res.sheets.forEach(function(sh) {
        var body = enc.encode(csvFromRows(sh.rows));
        var data = new Uint8Array(bom.length + body.length);
        data.set(bom, 0); data.set(body, bom.length);
        var file = exportFileName(sh.name);
        files.push({ name: file, data: data });
        counts.push({ file: file, rows: sh.rows.length });
        totalRows += sh.rows.length;
      });
      files.push({ name: 'README.txt', data: enc.encode(exportReadme(res, counts)) });
      var bytes = makeZip(files);
      var d = new Date();
      var stamp = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      var size = bytes.length >= 1048576 ? (bytes.length / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes.length / 1024)) + ' KB';
      return { fileName: 'media-tracker-export-' + stamp + '.zip', bytes: bytes, summary: res.sheets.length + ' files, ' + totalRows.toLocaleString('en-GB') + ' rows (' + size + ')' };
    }

    function exportStatusText() {
      if (exportBusy) return 'Preparing the export...';
      return preparedExport ? 'Ready: ' + preparedExport.summary + '. Tap "Save file".' : '';
    }

    function updateExportUi() {
      var status = document.getElementById('exportStatus');
      var save = document.getElementById('exportSaveBtn');
      var prep = document.getElementById('exportPrepareBtn');
      if (status) status.textContent = exportStatusText();
      if (save) save.style.display = (preparedExport && !exportBusy) ? '' : 'none';
      if (prep) { prep.disabled = exportBusy; prep.textContent = exportBusy ? 'Preparing...' : 'Export'; }
    }

    function prepareExport() {
      if (exportBusy) return;
      if (!navigator.onLine) { showToast('You need to be online to export'); return; }
      exportBusy = true;
      preparedExport = null;
      updateExportUi();
      GAS.run
        .withSuccessHandler(function(res) {
          exportBusy = false;
          if (!res || !res.success || !res.sheets) { updateExportUi(); showToast((res && res.message) || 'Could not export'); return; }
          try { preparedExport = buildExport(res); } catch (e) { preparedExport = null; showToast('Could not build the export file'); }
          updateExportUi();
        })
        .withFailureHandler(function(err) {
          exportBusy = false;
          updateExportUi();
          var msg = (err && err.message) || String(err);
          showToast(/unknown action/i.test(msg)
            ? 'The spreadsheet script is out of date and has no export yet. Paste the latest script and deploy a new version (Deploy > Manage deployments > Edit > New version).'
            : 'Could not export: ' + msg);
        })
        .apiExportAll();
    }

    function downloadBlob(blob, fileName) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function() { URL.revokeObjectURL(url); }, 60000);
    }

    /* its own tap, so the phone's share sheet ("Save to Files") is allowed to open */
    function saveExport() {
      var p = preparedExport;
      if (!p) return;
      var blob = new Blob([p.bytes], { type: 'application/zip' });
      var touch = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
      if (touch && navigator.canShare && navigator.share) {
        var file = null;
        try { file = new File([blob], p.fileName, { type: 'application/zip' }); } catch (e) {}
        if (file && navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: 'Media Tracker export' }).catch(function(err) {
            if (!err || err.name !== 'AbortError') downloadBlob(blob, p.fileName);      // cancelling the share sheet is not an error
          });
          return;
        }
      }
      downloadBlob(blob, p.fileName);
    }

    /* image paths coming back from TMDB are only ever used if they look like /abc123.jpg */
    function tmdbImgPath(p) {
      return (typeof p === 'string' && /^\/[A-Za-z0-9_.-]+$/.test(p)) ? p : '';
    }

    var currentCategory = 'tv';
    var currentViewMode = 'list';
    var activeSubMenu = 'main';
    
    var selectedTvStatuses = {
      'history': false,
      'watch-next': true,
      'dust': false,
      'not-started': false,
      'coming-soon': false,
      'abandoned': false,
      'all-az': false
    };

    var selectedMovieStatuses = {
      'watched': true,
      'watch-next': true,
      'coming-soon': false,
      'abandoned': false
    };

    var selectedMovieSort = 'title-az';
    var selectedGenre = 'all';

    var selectedExplore = { shows: true, movies: true };      // both lists show by default
    var appSettings = { resumeWeeks: 13, minImdbRating: 7.5, comingSoonWeeks: 4 };
    var settingsDirty = false;
    var settingsSaveTimer = null;
    var lastLoadedAt = null;
    var loadProgress = null;

    var activeItemTarget = null;
    var searchDebounce = null;

    var greenCheckSvg = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#34c759" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
    var greyCircleCheckSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#48484a" stroke-width="1.8"><circle cx="12" cy="12" r="9.5"/><polyline points="16 9 10.5 14.5 8 12" stroke="#48484a" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    /* the red X: the same circle-and-cross as the recommendation lists' remove button. Outline = "abandon", tinted = "abandoned". */
    var greyCircleXSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#48484a" stroke-width="1.8"><circle cx="12" cy="12" r="9.5"/><line x1="9" y1="9" x2="15" y2="15" stroke-linecap="round"/><line x1="15" y1="9" x2="9" y2="15" stroke-linecap="round"/></svg>';
    var redXSvg = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ff453a" stroke-width="2.8" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>';

    /* ---- dates for "aired" and "Coming soon" (dd/mm/yyyy strings from the sheet) ---- */
    function startOfToday() { var t = new Date(); t.setHours(0, 0, 0, 0); return t; }
    function daysFromToday(d) { return Math.round((d.getTime() - startOfToday().getTime()) / 864e5); }
    function hasAired(dateStr) { var d = calParse(dateStr); return !!d && daysFromToday(d) <= 0; }          // today or earlier; no date = not known to have aired
    function inComingSoonWindow(dateStr) {
      var d = calParse(dateStr);
      if (!d) return false;
      var days = daysFromToday(d);
      return days >= 1 && days <= (appSettings.comingSoonWeeks || 4) * 7;
    }
    function shortDate(d) {
      function two(n) { return (n < 10 ? '0' : '') + n; }
      return two(d.getDate()) + '/' + two(d.getMonth() + 1) + '/' + two(d.getFullYear() % 100);
    }
    function relativeDays(n) { return n === 1 ? 'Tomorrow' : 'In ' + n + ' days'; }
    function comingSoonText(dateStr, verb) {
      var d = calParse(dateStr);
      return d ? verb + ' ' + shortDate(d) + ' · ' + relativeDays(daysFromToday(d)) : '';
    }

    function isAbandonedStatus(s) { return String(s === undefined || s === null ? '' : s).toUpperCase() === 'ABANDONED'; }
    function isDoneStatus(s) { return calIsTrue(s) || isAbandonedStatus(s); }

    function abandonBtnHtml(act, sheetName, row, title, cls, svg, label) {
      return '<button class="' + cls + '" data-act="' + act + '" data-a="' + escapeHtml(sheetName) + '" data-b="' + (parseInt(row, 10) || 0) +
        '" data-d="' + escapeHtml(title) + '" aria-label="' + escapeHtml(label) + '">' + svg + '</button>';
    }
    function abandonButtonHtml(sheetName, row, title, cls) {
      return abandonBtnHtml('promptAbandon', sheetName, row, title, cls || 'abandon-btn', greyCircleXSvg, 'Abandon ' + title);
    }
    function resumeButtonHtml(sheetName, row, title, cls) {
      return abandonBtnHtml('promptResume', sheetName, row, title, cls || 'abandon-btn is-abandoned', redXSvg, 'Abandoned - tap to resume ' + title);
    }

    /* the buttons at the right of a TV show card: tick (+ red X to abandon in the lists of things still to watch); an abandoned show shows the red X instead of the tick */
    function tvCardButtonsHtml(item, isWatched, isAllAz, listKind) {
      if (listKind === 'coming-soon') return '';              // not out yet: nothing to tick
      if (item.isAbandoned) return resumeButtonHtml('TV shows', item.rowIndex, item.title);
      var tick = '<button class="tick-action-btn" data-act="toggleWatchedDirectly" data-a="TV shows" data-b="' + (parseInt(item.nextEpRowIndex || item.rowIndex, 10) || 0) +
        '" data-c="' + (isWatched ? 'true' : 'false') + '">' + (isWatched ? greenCheckSvg : greyCircleCheckSvg) + '</button>';
      var canAbandon = (listKind === 'watch-next' || listKind === 'dust' || listKind === 'not-started') && item.nextEpRowIndex;
      return (canAbandon ? abandonButtonHtml('TV shows', item.nextEpRowIndex, item.title) : '') + tick;
    }

    function movieCardButtonsHtml(item, isWatched) {
      if (isAbandonedStatus(item.status)) return resumeButtonHtml(item.sheetName || 'Movies', item.rowIndex, item.title);
      var tick = '<button class="tick-action-btn" data-act="toggleWatchedDirectly" data-a="' + escapeHtml(item.sheetName) + '" data-b="' + (parseInt(item.rowIndex, 10) || 0) +
        '" data-c="' + (isWatched ? 'true' : 'false') + '">' + (isWatched ? greenCheckSvg : greyCircleCheckSvg) + '</button>';
      return (isWatched ? '' : abandonButtonHtml(item.sheetName || 'Movies', item.rowIndex, item.title)) + tick;
    }

    function isMobileDevice() {
      return window.innerWidth <= 768;
    }

    window.addEventListener('load', function() { positionNavPill(false); });
    setTimeout(function() { positionNavPill(false); }, 0);

    var lastViewportWidth = window.innerWidth;
    window.addEventListener('resize', function() {
      positionNavPill(false);
      if (currentCategory === 'calendar') {   // width AND height changes re-fit the calendar
        lastViewportWidth = window.innerWidth;
        clearTimeout(calResizeTimer);
        calResizeTimer = setTimeout(renderCurrentCategoryView, 80);
        return;
      }
      if (window.innerWidth === lastViewportWidth) return;
      lastViewportWidth = window.innerWidth;
      renderCurrentCategoryView();
    });

    /* Apps Script gives no byte-level progress, so the bar eases towards ~92%
       while the request is in flight and jumps to 100% when the data arrives. */
    function startProgress(fillEl) {
      var p = 0;
      fillEl.style.width = '0%';
      var timer = setInterval(function() {
        p += (92 - p) * 0.07;
        fillEl.style.width = p.toFixed(1) + '%';
      }, 250);
      return {
        finish: function(cb) {
          clearInterval(timer);
          fillEl.style.width = '100%';
          setTimeout(function() { if (cb) cb(); }, 380);
        },
        cancel: function() { clearInterval(timer); }
      };
    }

    function startLoad() {
      var loader = document.getElementById('loading');
      loader.style.display = 'block';
      loader.style.color = 'var(--text-sub)';
      // rebuilt every time: an earlier error message may have replaced the contents
      var checking = !isCodeSavedOnDevice();   // a freshly typed code is still being verified
      loader.innerHTML = '<div id="loadingText">' + (checking ? 'Checking access code\u2026' : 'Loading library from Google Sheets...') + '</div>' +
        '<div class="progress-track"><div class="progress-fill" id="loadingFill"></div></div>';
      document.getElementById('mediaGrid').style.display = 'none';
      loadProgress = startProgress(document.getElementById('loadingFill'));
      GAS.run
        .withSuccessHandler(onDataLoaded)
        .withFailureHandler(onDataError)
        .getWebAppData();
    }

    function onDataError(err) {
      if (loadProgress) { loadProgress.cancel(); loadProgress = null; }
      if (err && err.unauthorized) {
        // code rejected: the access-code prompt is showing; remove the loader and its progress bar
        document.getElementById('loading').style.display = 'none';
        return;
      }
      if (isNetworkError(err) && loadSnapshot()) {
        showLibrary();
        showToast('Offline \u2013 showing your last saved data');
        return;
      }
      var loader = document.getElementById('loading');
      loader.style.color = '#ff3b30';
      var msg = (err && err.message) || String(err);
      if (!(err && err.config) && (!err || err.name === 'TypeError' || /load failed|failed to fetch|network/i.test(msg))) {
        msg = 'Could not reach the server (' + msg + '). Check your connection. If it keeps happening, check that GAS_URL in app.js is your web app URL and that the web app is deployed with access set to "Anyone".';
      }
      loader.innerHTML = 'Failed to load library.<br><br>' + escapeHtml(msg) +
        '<br><br><button class="action-sheet-btn" style="width:auto; background:var(--accent-red); font-weight:600;" data-act="reloadPage">Try again</button>' +
        '<br><button class="action-sheet-btn" style="width:auto; margin-top:0.5rem;" data-act="changeCode">Enter a different access code</button>';
    }

    function applyLoadedData(data) {
      applyPendingToData(data);   // updates made offline stay visible until they have synced
      applyRecentToData(data);    // ...and so do taps from the last minutes that the server may not have reflected yet
      rawData = data;
      persistAccessCode();
      saveSnapshot();
      lastLoadedAt = new Date();
      lastBackgroundRefresh = Date.now();
      serverDataLoaded = true;
      backendVersion = (data && typeof data.backendVersion === 'string' && /^\d+(\.\d+)*$/.test(data.backendVersion)) ? data.backendVersion : '';
      updateBackendNote();
      if (data.settings && !settingsDirty) {
        appSettings.resumeWeeks = data.settings.resumeWeeks || appSettings.resumeWeeks;
        var mr = clampMinRating(data.settings.minImdbRating);
        if (mr !== null) appSettings.minImdbRating = mr;
        var cs = clampSoonWeeks(data.settings.comingSoonWeeks);
        if (cs !== null) appSettings.comingSoonWeeks = cs;
      }
    }

    function onDataLoaded(data) {
      applyLoadedData(data);
      if (loadProgress) {
        var lp = loadProgress;
        loadProgress = null;
        lp.finish(showLibrary);
      } else {
        showLibrary();
      }
    }

    function showLibrary() {
      flushQueueSoon();
      updateSyncBanner();
      document.getElementById('loading').style.display = 'none';
      document.getElementById('mediaGrid').style.display = 'flex';
      renderCurrentCategoryView();
    }

    function parseTVShowBlocks(tvShows) {
      const blocks = [];
      let currentBlock = null;

      tvShows.forEach((item) => {
        const rawTitle = item.title ? item.title.trim() : '';
        if (!rawTitle) return;

        const isSeasonHeader = /^Season\s+\d+/i.test(rawTitle) || rawTitle.includes('Season');
        const isEpisode = /^S\d+E\d+/i.test(rawTitle);
        const isShowHeader = !isSeasonHeader && !isEpisode;

        if (isShowHeader) {
          currentBlock = { show: item, episodes: [], seasons: [] };
          blocks.push(currentBlock);
        } else if (currentBlock) {
          if (isSeasonHeader) {
            currentBlock.seasons.push(item);
          } else if (isEpisode) {
            const isWatched = item.status === 'TRUE' || item.status === true || String(item.status).toLowerCase() === 'true';
            currentBlock.episodes.push({ item: item, isWatched: isWatched, isAbandoned: isAbandonedStatus(item.status) });
          }
        }
      });

      return blocks;
    }

    function formatSeasonEpTag(epTitleStr) {
      if (!epTitleStr) return 'S01E01';
      var match = epTitleStr.match(/S(\d+)E(\d+)/i);
      if (match) {
        var s = parseInt(match[1], 10);
        var e = parseInt(match[2], 10);
        return 'S' + (s < 10 ? '0' + s : s) + ' E' + (e < 10 ? '0' + e : e);
      }
      return epTitleStr;
    }

    function parseDate(dStr) {
      if (!dStr || dStr === 'TBC' || dStr === 'N/A') return 0;
      var str = String(dStr).trim();
      var p = str.split('/');
      if (p.length === 3) {
        var d = parseInt(p[0], 10);
        var m = parseInt(p[1], 10) - 1;
        var y = parseInt(p[2], 10);
        var dt = new Date(y, m, d);
        return isNaN(dt.getTime()) ? 0 : dt.getTime();
      }
      var pDash = str.split('-');
      if (pDash.length === 3) {
        var dtDash = new Date(parseInt(pDash[0], 10), parseInt(pDash[1], 10) - 1, parseInt(pDash[2], 10));
        return isNaN(dtDash.getTime()) ? 0 : dtDash.getTime();
      }
      var parsed = Date.parse(str);
      return isNaN(parsed) ? 0 : parsed;
    }

    /* Treats TBC / N/A release dates as the newest possible date */
    /* Titles sort without a leading "The", "A" or "An": "The Matrix" files under M, "An Education" under E.
       (Only a whole word counts: "Another Round", "Theory of Everything" and "A.I." are left as they are.) */
    function titleSortKey(title) {
      var s = String(title === null || title === undefined ? '' : title).trim();
      var m = s.match(/^(the|an|a)\s+(\S.*)$/i);
      return m ? m[2] : s;
    }

    function compareTitles(a, b) {
      var opts = { sensitivity: 'base', numeric: true };
      var c = titleSortKey(a).localeCompare(titleSortKey(b), undefined, opts);
      return c !== 0 ? c : String(a).localeCompare(String(b), undefined, opts);   // same name apart from the article: keep a stable order
    }

    function compareReleaseDates(a, b, ascending) {
      var isTbcA = !a.date || a.date === 'TBC' || a.date === 'N/A';
      var isTbcB = !b.date || b.date === 'TBC' || b.date === 'N/A';

      if (isTbcA && isTbcB) {
        return compareTitles(a.title, b.title);
      }
      if (isTbcA) return ascending ? 1 : -1;
      if (isTbcB) return ascending ? -1 : 1;

      var dateA = parseDate(a.date);
      var dateB = parseDate(b.date);

      if (dateA === dateB) {
        return compareTitles(a.title, b.title);
      }
      return ascending ? (dateA - dateB) : (dateB - dateA);
    }

    function getDaysSinceWatched(dateStr) {
      if (!dateStr || dateStr === 'TBC' || dateStr === 'N/A') return 0;
      var watchTime = parseDate(dateStr);
      if (watchTime > 0) {
        return (new Date().getTime() - watchTime) / (1000 * 60 * 60 * 24);
      }
      return 0;
    }

    function positionNavPill(animate) {
      var pill = document.getElementById('nav-pill');
      var active = document.querySelector('.menu-item.active');
      if (!pill || !active) return;
      if (!animate) pill.classList.add('no-anim');
      pill.style.width = active.offsetWidth + 'px';
      pill.style.transform = 'translateX(' + active.offsetLeft + 'px)';
      if (!animate) {
        void pill.offsetWidth;
        pill.classList.remove('no-anim');
      }
    }

    function updateHeaderForCategory() {
      var h = document.getElementById('stickyHeader');
      if (h) h.style.display = (currentCategory === 'settings') ? 'none' : '';
    }

    function switchMainCategory(cat, el) {
      if (cat === currentCategory && el && el.classList.contains('active')) return;
      currentCategory = cat;

      // 1) the selected item's font turns red straight away
      document.querySelectorAll('.menu-item').forEach(m => m.classList.remove('active'));
      if (el) el.classList.add('active');

      // 2) then the black pill glides across to it
      setTimeout(function() { positionNavPill(true); }, 140);

      selectedGenre = 'all';
      updateHeaderForCategory();
      window.scrollTo(0, 0);
      renderCurrentCategoryView();
    }

    function onSearchInput() {
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(renderCurrentCategoryView, 200);
    }

    /* ================================================================
       Spring animation for every menu / sheet / pop-up (open and close)
       This is SwiftUI's  .spring(response: 0.42, dampingFraction: 0.7)  :
         - response        = the time one undamped oscillation takes (it sets the speed)
         - dampingFraction = 0.7 (< 1) = UNDERDAMPED: the motion overshoots a little and settles with a small bounce
       The curve is the damped-oscillator solution, sampled into keyframes for the Web Animations API.
       ================================================================ */
    var SPRING_RESPONSE = 0.42;
    var SPRING_DAMPING = 0.7;
    var SPRING_REST = { x: 0, y: 0, scale: 1, opacity: 1 };
    var SPRING_GONE = { x: 0, y: 0, scale: 1, opacity: 0 };

    /* progress 0 -> 1 (overshooting 1 while underdamped) after t seconds */
    function springValue(t, response, zeta) {
      var wn = 2 * Math.PI / response;
      if (zeta < 1) {
        var wd = wn * Math.sqrt(1 - zeta * zeta);
        return 1 - Math.exp(-zeta * wn * t) * (Math.cos(wd * t) + (zeta * wn / wd) * Math.sin(wd * t));
      }
      return 1 - Math.exp(-wn * t) * (1 + wn * t);   // critically damped: no bounce
    }

    /* seconds until the motion is within 0.2% of its end point */
    function springDuration(response, zeta) {
      var wn = 2 * Math.PI / response;
      var env = zeta < 1 ? Math.sqrt(1 - zeta * zeta) : 1;
      var t = Math.log(500 / env) / (Math.max(zeta, 0.05) * wn);
      return Math.min(1.4, Math.max(0.25, t));
    }

    function springTransform(s) {
      if (s.x === 0 && s.y === 0 && s.scale === 1) return 'none';
      return 'translate3d(' + s.x.toFixed(2) + 'px,' + s.y.toFixed(2) + 'px,0) scale(' + Math.max(0.01, s.scale).toFixed(4) + ')';
    }

    function springFrames(from, to) {
      var dur = springDuration(SPRING_RESPONSE, SPRING_DAMPING);
      var n = Math.max(24, Math.round(dur * 60));
      var frames = [];
      for (var i = 0; i <= n; i++) {
        var p = (i === n) ? 1 : springValue(dur * i / n, SPRING_RESPONSE, SPRING_DAMPING);
        var st = {
          x: from.x + (to.x - from.x) * p,
          y: from.y + (to.y - from.y) * p,
          scale: from.scale + (to.scale - from.scale) * p
        };
        frames.push({
          offset: i / n,
          opacity: Math.min(1, Math.max(0, from.opacity + (to.opacity - from.opacity) * p)),   // opacity never goes past its limits
          transform: springTransform(st)
        });
      }
      return { frames: frames, duration: Math.round(dur * 1000) };
    }

    function prefersReducedMotion() {
      try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
    }

    function springApply(el, s) {
      el.style.opacity = String(s.opacity);
      el.style.transform = springTransform(s);
    }

    /* where an element visually is right now (so an interrupted animation carries on smoothly) */
    function springCurrent(el) {
      var st = { x: 0, y: 0, scale: 1, opacity: 1 };
      try {
        var cs = window.getComputedStyle(el);
        var o = parseFloat(cs.opacity); if (!isNaN(o)) st.opacity = o;
        var m = String(cs.transform).match(/^matrix\(([^)]+)\)$/);
        if (m) { var v = m[1].split(',').map(parseFloat); st.scale = v[0]; st.x = v[4]; st.y = v[5]; }
      } catch (e) {}
      return st;
    }

    /* Animate el from one state to another with the spring. The end state is applied as the real style at once, so
       nothing flashes when the animation ends. Without animation support (or with "reduce motion") it just jumps there. */
    function springAnimate(el, from, to, onDone) {
      if (!el) { if (onDone) onDone(); return; }
      var token = (el.__springToken = (el.__springToken || 0) + 1);
      var running = el.__springAnim || null;
      if (running) { from = springCurrent(el); try { running.cancel(); } catch (e) {} el.__springAnim = null; }

      if (typeof el.animate !== 'function' || prefersReducedMotion()) {
        springApply(el, to);
        if (onDone) onDone();
        return;
      }
      var spec = springFrames(from, to);
      var anim = el.animate(spec.frames, { duration: spec.duration, easing: 'linear', fill: 'both' });
      el.__springAnim = anim;
      springApply(el, to);
      anim.onfinish = function() {
        if (el.__springToken !== token) return;       // a newer animation took over
        el.__springAnim = null;
        try { anim.cancel(); } catch (e) {}
        if (onDone) onDone();
      };
    }

    /* open: the dimmed backdrop fades in while the card springs in */
    function springShow(overlay, card, display, cardFrom, overlayFrom) {
      overlay.style.display = display;
      springAnimate(overlay, overlayFrom || SPRING_GONE, SPRING_REST);
      if (card) springAnimate(card, cardFrom || { x: 0, y: 16, scale: 0.86, opacity: 0 }, SPRING_REST);
    }

    /* close: the card springs away while the backdrop fades; display:none only once it has finished */
    function springHide(overlay, card, cardTo, overlayTo, onDone) {
      overlay.style.pointerEvents = 'none';
      springAnimate(overlay, SPRING_REST, overlayTo || SPRING_GONE, function() {
        overlay.style.display = 'none';
        overlay.style.pointerEvents = '';
        overlay.style.opacity = '';
        overlay.style.transform = '';
        if (card) { card.style.opacity = ''; card.style.transform = ''; }
        if (onDone) onDone();
      });
      if (card) springAnimate(card, SPRING_REST, cardTo || { x: 0, y: 10, scale: 0.9, opacity: 0 });
    }

    var POPOVER_FROM = { x: 0, y: -12, scale: 0.82, opacity: 0 };
    var POPOVER_TO = { x: 0, y: -8, scale: 0.88, opacity: 0 };
    var SHEET_FROM = { x: 0, y: 56, scale: 0.97, opacity: 0 };    // full-screen media info slides up like a sheet

    function openPopoverMenu() {
      var overlay = document.getElementById('popoverOverlay');
      activeSubMenu = 'main';
      renderPopoverContent();
      overlay.classList.add('show');
      springShow(overlay, document.getElementById('dropdownPopover'), 'block', POPOVER_FROM);
    }

    function togglePopoverMenu() {
      var overlay = document.getElementById('popoverOverlay');
      if (overlay.classList.contains('show')) closePopoverMenu(); else openPopoverMenu();
    }

    function closePopoverMenu() {
      var overlay = document.getElementById('popoverOverlay');
      if (!overlay.classList.contains('show')) return;
      overlay.classList.remove('show');
      springHide(overlay, document.getElementById('dropdownPopover'), POPOVER_TO);
    }

    /* choosing a view / filter / sort option: collapse the menu so the refreshed view is visible straight away */
    function closeMenuAfterSelect() { closePopoverMenu(); }

    function toggleTvStatus(key) {
      if (key === 'all-az') {
        var turnOn = !selectedTvStatuses['all-az'];
        for (var k in selectedTvStatuses) {
          selectedTvStatuses[k] = false;
        }
        selectedTvStatuses['all-az'] = turnOn;
      } else {
        selectedTvStatuses['all-az'] = false;
        selectedTvStatuses[key] = !selectedTvStatuses[key];
      }
      renderPopoverContent();
      renderCurrentCategoryView();
    }

    function renderPopoverContent() {
      var pop = document.getElementById('dropdownPopover');
      pop.innerHTML = '';

      if (activeSubMenu === 'genre') {
        var html = '<div style="display:flex; justify-content:space-between; align-items:center; cursor:pointer;" data-act="subMenu" data-a="main">' +
          '<span style="font-weight:600; font-size:0.95rem;">Genre</span>' +
          '<span style="color:var(--text-sub);">∨</span>' +
          '</div>' +
          '<div class="popover-divider"></div>' +
          '<div class="popover-menu-list" style="max-height:260px; overflow-y:auto;">';

        var genresList = getAllGenres();
        html += '<div class="popover-item" data-act="setGenreFilter" data-a="all"><span>' + (selectedGenre === 'all' ? '✓ ' : '') + 'All genres</span></div>';
        
        genresList.forEach(function(g) {
          html += '<div class="popover-item" data-act="setGenreFilter" data-a="' + escapeHtml(g) + '"><span>' + (selectedGenre === g ? '✓ ' : '') + escapeHtml(g) + '</span></div>';
        });

        html += '</div>';
        pop.innerHTML = html;
        return;
      }

      var isMobile = isMobileDevice();
      var showViewSelector = !isMobile || currentCategory !== 'tv';

      var viewRowHtml = '';
      if (showViewSelector) {
        viewRowHtml = '<div class="popover-section-label">View</div>' +
          '<div class="popover-view-row">' +
          '<button class="popover-view-btn ' + (currentViewMode === 'list' ? 'active' : '') + '" data-act="setViewMode" data-a="list">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>' +
          '</button>' +
          '<button class="popover-view-btn ' + (currentViewMode === 'grid' ? 'active' : '') + '" data-act="setViewMode" data-a="grid">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>' +
          '</button>' +
          '</div>';
      }

      if (currentCategory === 'tv') {
        var tvOptions = [
          { key: 'history', label: 'Watched' },
          { key: 'watch-next', label: 'Watch next' },
          { key: 'dust', label: 'Resume watching' },
          { key: 'not-started', label: 'Not started' },
          { key: 'coming-soon', label: 'Coming soon' },
          { key: 'abandoned', label: 'Abandoned' }
        ];

        var statusHtml = '<div class="popover-section-label" style="' + (showViewSelector ? 'margin-top:0.4rem;' : '') + '">Status</div>' +
          '<div class="popover-menu-list">';

        tvOptions.forEach(opt => {
          var sel = !!selectedTvStatuses[opt.key];
          statusHtml += '<div class="popover-item ' + (sel ? 'selected' : '') + '" data-act="toggleTvStatus" data-a="' + escapeHtml(opt.key) + '">' +
            '<span>' + escapeHtml(opt.label) + '</span>' +
            '<div class="check-box-icon">✓</div>' +
            '</div>';
        });

        statusHtml += '</div>';

        var allAzHtml = '<div class="popover-divider"></div>' +
          '<div class="popover-section-label">Show List</div>' +
          '<div class="popover-menu-list">' +
          '<div class="popover-item ' + (selectedTvStatuses['all-az'] ? 'selected' : '') + '" data-act="toggleTvStatus" data-a="all-az">' +
          '<span>All shows (A-Z)</span>' +
          '<div class="check-box-icon">✓</div>' +
          '</div>' +
          '</div>';

        var genreItemHtml = '<div class="popover-divider"></div>' +
          '<div class="popover-item" data-act="subMenu" data-a="genre">' +
          '<span>Genre</span><span style="color:var(--text-sub);">›</span>' +
          '</div>';

        pop.innerHTML = viewRowHtml + statusHtml + allAzHtml + genreItemHtml;

      } else if (currentCategory === 'movies') {
        var sortHtml = '<div class="popover-section-label" style="' + (showViewSelector ? 'margin-top:0.4rem;' : '') + '">Sort by</div>' +
          '<div class="popover-menu-list">' +
          '<div class="popover-item" data-act="setMovieSort" data-a="title-az"><span>' + (selectedMovieSort === 'title-az' ? '✓ ' : '') + 'Title, A-Z</span></div>' +
          '<div class="popover-item" data-act="setMovieSort" data-a="release-desc">' +
          '<div class="popover-item-text"><span>' + (selectedMovieSort === 'release-desc' ? '✓ ' : '') + 'Release date</span><span class="popover-item-subtext">Newest first</span></div>' +
          '</div>' +
          '<div class="popover-item" data-act="setMovieSort" data-a="release-asc">' +
          '<div class="popover-item-text"><span>' + (selectedMovieSort === 'release-asc' ? '✓ ' : '') + 'Release date</span><span class="popover-item-subtext">Oldest first</span></div>' +
          '</div>' +
          '<div class="popover-item" data-act="setMovieSort" data-a="watched-asc">' +
          '<div class="popover-item-text"><span>' + (selectedMovieSort === 'watched-asc' ? '✓ ' : '') + 'Watched date</span><span class="popover-item-subtext">Latest last</span></div>' +
          '</div>' +
          '</div>';

        var movieOptions = [
          { key: 'watched', label: 'Watched' },
          { key: 'watch-next', label: 'Unwatched' },
          { key: 'coming-soon', label: 'Coming soon' },
          { key: 'abandoned', label: 'Abandoned' }
        ];

        var movieStatusHtml = '<div class="popover-section-label" style="margin-top:0.4rem;">Status</div>' +
          '<div class="popover-menu-list">';

        movieOptions.forEach(opt => {
          var sel = !!selectedMovieStatuses[opt.key];
          movieStatusHtml += '<div class="popover-item ' + (sel ? 'selected' : '') + '" data-act="toggleMovieStatus" data-a="' + escapeHtml(opt.key) + '">' +
            '<span>' + escapeHtml(opt.label) + '</span>' +
            '<div class="check-box-icon">✓</div>' +
            '</div>';
        });

        movieStatusHtml += '</div>';

        var genreItemHtml = '<div class="popover-divider"></div>' +
          '<div class="popover-item" data-act="subMenu" data-a="genre">' +
          '<span>Genre</span><span style="color:var(--text-sub);">›</span>' +
          '</div>';

        pop.innerHTML = viewRowHtml + sortHtml + movieStatusHtml + genreItemHtml;
      } else if (currentCategory === 'calendar') {
        pop.innerHTML = calendarPopoverHtml();
      } else {
        var exploreOptions = [
          { key: 'shows', label: 'TV show recommendations' },
          { key: 'movies', label: 'Movie recommendations' }
        ];

        var exploreHtml = '<div class="popover-section-label" style="margin-top:0.4rem;">Recommendations</div>' +
          '<div class="popover-menu-list">';

        exploreOptions.forEach(opt => {
          var sel = !!selectedExplore[opt.key];
          exploreHtml += '<div class="popover-item ' + (sel ? 'selected' : '') + '" data-act="toggleExploreOption" data-a="' + escapeHtml(opt.key) + '">' +
            '<span>' + escapeHtml(opt.label) + '</span>' +
            '<div class="check-box-icon">✓</div>' +
            '</div>';
        });

        exploreHtml += '</div>';

        var exploreGenreHtml = '<div class="popover-divider"></div>' +
          '<div class="popover-item" data-act="subMenu" data-a="genre">' +
          '<span>Genre</span><span style="color:var(--text-sub);">›</span>' +
          '</div>';

        pop.innerHTML = viewRowHtml + exploreHtml + exploreGenreHtml;
      }
    }

    function toggleExploreOption(key) {
      selectedExplore[key] = !selectedExplore[key];
      renderPopoverContent();
      renderCurrentCategoryView();
    }

    function setViewMode(mode) {
      currentViewMode = mode;
      renderPopoverContent();
      renderCurrentCategoryView();
    }

    function toggleMovieStatus(key) {
      selectedMovieStatuses[key] = !selectedMovieStatuses[key];
      renderPopoverContent();
      renderCurrentCategoryView();
    }

    function setMovieSort(sort) {
      selectedMovieSort = sort;
      closePopoverMenu();
      renderCurrentCategoryView();
    }

    function setGenreFilter(g) {
      selectedGenre = g;
      closePopoverMenu();
      renderCurrentCategoryView();
    }

    function getAllGenres() {
      var set = {};
      var all = (currentCategory === 'explore')
        ? (rawData.movieRecommendations || []).concat(rawData.tvRecommendations || [])
        : rawData.movies.concat(rawData.tvShows);
      all.forEach(function(i) {
        if (i.genre && i.genre !== 'N/A') {
          i.genre.split(',').forEach(g => { var trimmed = g.trim(); if (trimmed) set[trimmed] = true; });
        }
      });
      return Object.keys(set).sort();
    }

    function renderCurrentCategoryView() {
      var grid = document.getElementById('mediaGrid');
      grid.innerHTML = '';

      var isMobile = isMobileDevice();
      var activeMode = (isMobile && currentCategory === 'tv') ? 'list' : currentViewMode;

      var search = document.getElementById('searchInput').value.toLowerCase().trim();

      if (currentCategory === 'tv') {
        renderTvShowsView(grid, search, activeMode);
      } else if (currentCategory === 'movies') {
        renderMoviesView(grid, search, activeMode);
      } else if (currentCategory === 'settings') {
        renderSettingsView(grid);
      } else if (currentCategory === 'calendar') {
        renderCalendarView(grid, search);
      } else {
        renderRecommendationsView(grid, search, activeMode);
      }

      var shouldScrollToBottom = (currentCategory === 'tv' && selectedTvStatuses['history']) || 
                                 (currentCategory === 'movies' && selectedMovieStatuses['watched'] && selectedMovieSort === 'watched-asc');
      if (shouldScrollToBottom) {
        requestAnimationFrame(function() {
          window.scrollTo(0, document.body.scrollHeight);
        });
      }
    }

    function renderTvShowsView(container, search, viewMode) {
      var blocks = parseTVShowBlocks(rawData.tvShows);

      if (search) {
        blocks = blocks.filter(b => b.show.title.toLowerCase().includes(search) || (b.show.genre && b.show.genre.toLowerCase().includes(search)));
      }
      if (selectedGenre !== 'all') {
        blocks = blocks.filter(b => b.show.genre && b.show.genre.includes(selectedGenre));
      }

      var watchNextList = [];
      var dustList = [];
      var notStartedList = [];
      var historyList = [];
      var allAzList = [];
      var abandonedList = [];
      var comingSoonList = [];

      blocks.forEach(function(b) {
        var totalEps = b.episodes.length;
        var watchedEps = 0;
        var nextEpObj = null;
        var nextEpIndex = -1;
        var lastWatchedEp = null;
        var abandonedEps = 0;
        var firstAbandonedEp = null;

        for (var i = 0; i < totalEps; i++) {
          var ep = b.episodes[i];
          if (ep.isWatched) {
            watchedEps++;
            lastWatchedEp = ep;

            historyList.push({
              title: b.show.title,
              nextEpTag: formatSeasonEpTag(ep.item.title),
              nextEpSeqStr: (i + 1) + '/' + totalEps + (ep.item.dateWatched ? ' · ' + ep.item.dateWatched : ''),
              nextEpTitle: ep.item.epTitle || ep.item.title || ('Episode ' + (i + 1)),
              nextEpRowIndex: ep.item.rowIndex,
              rowIndex: ep.item.rowIndex,
              sheetName: 'TV shows',
              isWatched: true,
              tmdbId: b.show.tmdbId,
              dateWatched: ep.item.dateWatched || '',
              isHistoryItem: true
            });
          } else if (ep.isAbandoned) {
            abandonedEps++;
            if (!firstAbandonedEp) firstAbandonedEp = ep;
          } else if (!nextEpObj) {
            nextEpObj = ep;
            nextEpIndex = i + 1;
          }
        }

        var showObj = Object.assign({}, b.show);
        showObj.totalEps = totalEps;
        showObj.watchedEps = watchedEps;
        showObj.blockRef = b;
        showObj.isFullyWatched = (watchedEps === totalEps && totalEps > 0);
        showObj.isAbandoned = isAbandonedStatus(b.show.status);

        if (nextEpObj) {
          showObj.nextEpTag = formatSeasonEpTag(nextEpObj.item.title);
          showObj.nextEpSeqStr = nextEpIndex + '/' + totalEps;
          showObj.nextEpTitle = nextEpObj.item.epTitle || nextEpObj.item.title || ('Episode ' + nextEpIndex);
          showObj.nextEpRowIndex = nextEpObj.item.rowIndex;
        }

        allAzList.push(showObj);

        if (showObj.isAbandoned) {               // stopped watching: its own list, never in Watch next / Resume / Not started
          showObj.nextEpTag = 'Abandoned';
          showObj.nextEpSeqStr = watchedEps + '/' + totalEps + ' watched';
          showObj.nextEpTitle = firstAbandonedEp ? 'Stopped at ' + formatSeasonEpTag(firstAbandonedEp.item.title) : 'Stopped watching';
          showObj.nextEpRowIndex = 0;
          abandonedList.push(showObj);
          return;
        }

        // Coming soon: an unwatched episode that airs after today and within the window set in Settings
        var upcomingEp = null;
        for (var u = 0; u < totalEps; u++) {
          var ue = b.episodes[u];
          if (!ue.isWatched && !ue.isAbandoned && inComingSoonWindow(ue.item.date)) { upcomingEp = ue; break; }
        }
        if (upcomingEp) {
          var ud = calParse(upcomingEp.item.date);
          var soonObj = Object.assign({}, showObj);
          soonObj.nextEpTag = formatSeasonEpTag(upcomingEp.item.title);
          soonObj.nextEpSeqStr = 'Airs ' + shortDate(ud);
          soonObj.nextEpTitle = relativeDays(daysFromToday(ud)) + (upcomingEp.item.epTitle ? ' · ' + upcomingEp.item.epTitle : '');
          soonObj.nextEpRowIndex = 0;
          soonObj.comingDate = ud;
          comingSoonList.push(soonObj);
        }

        var doneEps = watchedEps + abandonedEps;
        if (doneEps === 0) {
          notStartedList.push(showObj);
        } else if (doneEps < totalEps) {
          var daysSince = lastWatchedEp && lastWatchedEp.item.dateWatched ? getDaysSinceWatched(lastWatchedEp.item.dateWatched) : 0;
          if (daysSince > (appSettings.resumeWeeks * 7)) {
            dustList.push(showObj);
          } else if (nextEpObj && hasAired(nextEpObj.item.date)) {        // Watch next only lists episodes that have aired (today or earlier)
            watchNextList.push(showObj);
          }
        }
      });

      historyList.sort(function(a, b) {
        return parseDate(a.dateWatched) - parseDate(b.dateWatched);
      });

      // every list runs A-Z, ignoring a leading The / A / An (the "Watched" list stays in the order you watched them)
      [watchNextList, dustList, notStartedList, abandonedList, allAzList].forEach(function(list) {
        list.sort(function(x, y) { return compareTitles(x.title, y.title); });
      });
      comingSoonList.sort(function(x, y) { return (x.comingDate - y.comingDate) || compareTitles(x.title, y.title); });      // soonest first

      container.className = viewMode === 'grid' ? 'grid' : 'list-normal';

      if (selectedTvStatuses['history']) {
        renderTvSectionGroup(container, 'Watched', historyList, viewMode, true, false, 'history');
      }
      if (selectedTvStatuses['watch-next']) {
        renderTvSectionGroup(container, 'Watch next', watchNextList, viewMode, false, false, 'watch-next');
      }
      if (selectedTvStatuses['dust']) {
        renderTvSectionGroup(container, 'Resume watching', dustList, viewMode, false, false, 'dust');
      }
      if (selectedTvStatuses['not-started']) {
        renderTvSectionGroup(container, 'Not started', notStartedList, viewMode, false, false, 'not-started');
      }
      if (selectedTvStatuses['coming-soon']) {
        renderTvSectionGroup(container, 'Coming soon', comingSoonList, viewMode, false, false, 'coming-soon');
      }
      if (selectedTvStatuses['abandoned']) {
        renderTvSectionGroup(container, 'Abandoned', abandonedList, viewMode, false, false, 'abandoned');
      }
      if (selectedTvStatuses['all-az']) {
        renderTvSectionGroup(container, 'All shows (A-Z)', allAzList, viewMode, false, true, 'all-az');
      }
    }

    function renderMoviesView(container, search, viewMode) {
      var movies = rawData.movies.slice();

      if (search) {
        movies = movies.filter(m => m.title.toLowerCase().includes(search) || (m.genre && m.genre.toLowerCase().includes(search)));
      }
      if (selectedGenre !== 'all') {
        movies = movies.filter(m => m.genre && m.genre.includes(selectedGenre));
      }

      if (selectedMovieSort === 'title-az') {
        movies.sort((a, b) => compareTitles(a.title, b.title));
      } else if (selectedMovieSort === 'release-desc') {
        movies.sort((a,b) => compareReleaseDates(a, b, false));
      } else if (selectedMovieSort === 'release-asc') {
        movies.sort((a,b) => compareReleaseDates(a, b, true));
      } else if (selectedMovieSort === 'watched-asc' || selectedMovieSort === 'watched-desc') {
        movies.sort((a,b) => parseDate(a.dateWatched) - parseDate(b.dateWatched));
      }

      var watchedList = movies.filter(m => m.status === 'TRUE' || m.status === true);
      var abandonedList = movies.filter(m => isAbandonedStatus(m.status));
      var comingSoonList = movies.filter(m => !isDoneStatus(m.status) && inComingSoonWindow(m.date))
        .sort(function(a, b) { return (calParse(a.date) - calParse(b.date)) || compareTitles(a.title, b.title); });     // soonest first
      var unwatchedList = movies.filter(m => m.status !== 'TRUE' && m.status !== true && !isAbandonedStatus(m.status));

      container.className = viewMode === 'grid' ? 'grid' : 'list-normal';

      if (selectedMovieStatuses['watched']) {
        renderMovieSectionGroup(container, 'Watched', watchedList, viewMode);
      }
      if (selectedMovieStatuses['watch-next']) {
        renderMovieSectionGroup(container, 'Unwatched', unwatchedList, viewMode);
      }
      if (selectedMovieStatuses['coming-soon']) {
        renderMovieSectionGroup(container, 'Coming soon', comingSoonList, viewMode, 'coming-soon');
      }
      if (selectedMovieStatuses['abandoned']) {
        renderMovieSectionGroup(container, 'Abandoned', abandonedList, viewMode);
      }
    }

    function matchesSearchAndGenre(item, search) {
      if (search) {
        var t = (item.title || '').toLowerCase();
        var g = (item.genre || '').toLowerCase();
        if (t.indexOf(search) === -1 && g.indexOf(search) === -1) return false;
      }
      if (selectedGenre !== 'all') {
        if (!item.genre || item.genre.indexOf(selectedGenre) === -1) return false;
      }
      return true;
    }

    function renderRecommendationsView(container, search, viewMode) {
      container.className = viewMode === 'grid' ? 'grid' : 'list-normal';

      if (!selectedExplore.shows && !selectedExplore.movies) {      // only if you have switched both lists off in the menu
        container.className = 'list-normal';
        container.innerHTML = '<div class="explore-empty"><div class="explore-empty-desc">No list selected. Use the menu button at the top left to show the TV show or Movie recommendations.</div></div>';
        return;
      }

      if (selectedExplore.shows) {
        // The TV show recommendations sheet has show header rows followed by season / episode rows; only headers are shown.
        var showRecs = parseTVShowBlocks(rawData.tvRecommendations || [])
          .map(function(b) { return b.show; })
          .filter(function(s) { return matchesSearchAndGenre(s, search); });
        renderRecommendationGroup(container, 'TV show recommendations', showRecs, viewMode, 'tv');
      }
      if (selectedExplore.movies) {
        var movieRecs = (rawData.movieRecommendations || [])
          .filter(function(m) { return matchesSearchAndGenre(m, search); });
        renderRecommendationGroup(container, 'Movie recommendations', movieRecs, viewMode, 'movie');
      }
    }

    function recButtonsHtml(typeStr, id) {
      var base = ' data-act="recAction" data-a="' + typeStr + '" data-b="' + id + '"';
      return '<div class="rec-actions">' +
        '<button class="rec-btn rec-add"' + base + ' data-c="add" title="Add to list" aria-label="Add to list">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg></button>' +
        '<button class="rec-btn rec-watched"' + base + ' data-c="watched" title="Watched" aria-label="Mark as watched">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="8 12.5 11 15.5 16 9.5"/></svg></button>' +
        '<button class="rec-btn rec-remove"' + base + ' data-c="remove" title="Remove" aria-label="Remove from recommendations">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><line x1="9" y1="9" x2="15" y2="15"/><line x1="15" y1="9" x2="9" y2="15"/></svg></button>' +
        '</div>';
    }

    /* the IMDb logo: yellow rounded label (drawn with CSS, no image to load) */
    var IMDB_LOGO_HTML = '<span class="imdb-logo" aria-label="IMDb">IMDb</span>';

    function ratingValid_(v) {
      return v !== undefined && v !== null && String(v).trim() !== '' && !/^(tbc|n\/a)$/i.test(String(v).trim());
    }

    /* Movies list: one line with the IMDb and Rotten Tomatoes ratings */
    function ratingsLineHtml(item) {
      var parts = [];
      if (ratingValid_(item.imdbRating)) parts.push('<span class="rating-chip">' + IMDB_LOGO_HTML + ' ' + escapeHtml(item.imdbRating) + '</span>');
      if (ratingValid_(item.rtRating)) parts.push('<span class="rating-chip">🍅 ' + escapeHtml(item.rtRating) + '</span>');
      else if (ratingValid_(item.tmdbRating)) parts.push('<span class="rating-chip">TMDB ' + escapeHtml(item.tmdbRating) + '</span>');
      return '<div class="card-ratings-line">' + (parts.length ? parts.join('') : '<span class="rating-none">No ratings yet</span>') + '</div>';
    }

    function movieCreditLine(item) {
      var parts = [];
      var dir = item.director && !/^(n\/a|tbc)$/i.test(item.director) ? item.director : '';
      if (dir) parts.push('Dir. ' + dir);
      var cast = (item.stars || '').split(',').map(function(s) { return s.trim(); }).filter(function(s) { return s && !/^(n\/a|tbc)$/i.test(s); }).slice(0, 3);
      if (cast.length) parts.push('Cast: ' + cast.join(', '));
      return parts.join(' · ');
    }

    function renderRecommendationGroup(container, sectionTitle, items, viewMode, typeStr) {
      var header = document.createElement('div');
      header.className = 'section-title';
      header.innerText = sectionTitle;
      container.appendChild(header);

      if (items.length === 0) {
        var emptyMsg = document.createElement('div');
        emptyMsg.style.cssText = 'color: var(--text-sub); font-size: 0.9rem; padding: 0.25rem 0 1.25rem 0; width: 100%;';
        emptyMsg.innerText = 'No recommendations to show';
        container.appendChild(emptyMsg);
        return;
      }

      var targetParent = container;
      if (viewMode === 'grid') {
        targetParent = document.createElement('div');
        targetParent.className = 'grid-section-container';
        container.appendChild(targetParent);
      }

      var isMovie = (typeStr === 'movie');
      var blankPoster = 'data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22130%22%20height%3D%22195%22%3E%3Crect%20width%3D%22100%25%22%20height%3D%22100%25%22%20fill%3D%22%23242426%22%2F%3E%3C%2Fsvg%3E';

      items.forEach(function(item) {
        var card = document.createElement('div');
        var yr = isMovie ? yearOf(item.date) : '';
        var genreText = (item.genre && item.genre !== 'N/A') ? item.genre : '';
        var safeId = String(item.tmdbId || '').replace(/\D/g, '');
        var actions = safeId ? recButtonsHtml(typeStr, safeId) : '';

        if (viewMode === 'grid') {
          var gridSub = isMovie ? yr : (genreText ? genreText.split(',')[0].trim() : '');
          card.className = 'bingers-grid-card';
          card.innerHTML = '<img class="grid-poster" src="' + blankPoster + '" alt="">' +
            '<div class="grid-card-title' + (isMovie ? ' title-tight' : '') + '">' + escapeHtml(item.title) + '</div>' +
            '<div class="grid-card-sub">' + escapeHtml(gridSub) + '</div>' + actions;
        } else {
          // one fact per line: title (wraps) / year (+ runtime for movies) / genre / ratings / action buttons
          var metaBits = [];
          var firstYear = yearOf(item.date);                       // year first aired / released
          if (firstYear) metaBits.push(firstYear);
          if (isMovie && item.runtime && item.runtime !== 'N/A') metaBits.push(item.runtime);

          card.className = 'bingers-list-card rec-card';
          card.innerHTML = '<img class="card-poster" src="' + blankPoster + '" alt="">' +
            '<div class="card-info">' +
            '<div class="card-title-text">' + escapeHtml(item.title) + '</div>' +
            (metaBits.length ? '<div class="card-subline">' + escapeHtml(metaBits.join(' · ')) + '</div>' : '') +
            (genreText ? '<div class="card-genre-line">' + escapeHtml(genreText) + '</div>' : '') +
            ratingsLineHtml(item) +
            actions +
            '</div>';
        }

        targetParent.appendChild(card);
        fetchPosterImg(item.tmdbId, typeStr, card.querySelector('img'), item.title);

        card.onclick = function() {
          openMediaDetail({
            title: item.title,
            tmdbId: item.tmdbId,
            type: typeStr,
            date: item.date || '',
            synopsis: item.synopsis || '',
            genre: item.genre || '',
            rtRating: item.rtRating || '',
            tmdbRating: item.tmdbRating || '',
            imdbRating: item.imdbRating || '',
            runtime: item.runtime || ''
          });
        };
      });
    }

    /* Quick actions on a recommendation: add to list / mark watched / remove */
    /* Quick actions on a recommendation: add to list / mark watched / remove.
       The card goes at once (and the item leaves the local list); the real work happens in the background and a
       message only appears if it fails. The library is refreshed quietly afterwards. */
    function recAction(typeStr, id, action, btn) {
      if (!navigator.onLine) { showToast('You need to be online to do that'); return; }
      var card = btn.closest('.bingers-list-card') || btn.closest('.bingers-grid-card');
      if (card && card.dataset.busy === '1') return;
      if (card) { card.dataset.busy = '1'; card.classList.add('animating-out'); }

      var listName = typeStr === 'movie' ? 'movieRecommendations' : 'tvRecommendations';
      var removed = [];
      rawData[listName] = (rawData[listName] || []).filter(function(r) {
        if (String(r.tmdbId || '').replace(/\D/g, '') === String(id)) { removed.push(r); return false; }
        return true;
      });
      var mark = { list: listName, id: String(id), t: Date.now() };
      recentRecRemovals.push(mark);
      saveSnapshotSoon();
      setTimeout(renderCurrentCategoryView, 320);          // once the card has slid away

      function putBack(message) {
        var i = recentRecRemovals.indexOf(mark);
        if (i !== -1) recentRecRemovals.splice(i, 1);
        removed.forEach(function(r) { rawData[listName].push(r); });
        showToast(message);
        renderCurrentCategoryView();
        refreshInBackground();                               // put everything back in its proper order
      }

      GAS.run
        .withSuccessHandler(function(res) {
          if (res && res.success) { scheduleBackgroundRefresh(1200); return; }   // quietly bring the library up to date
          putBack((res && res.message) || 'Something went wrong');
        })
        .withFailureHandler(function(err) { putBack('Could not complete that: ' + ((err && err.message) || err)); })
        .apiRecommendationAction(typeStr, id, action);
    }

    /* ---------- Settings ---------- */
    function weeksLabel(w) { return w + (w === 1 ? ' week' : ' weeks'); }

    function renderSettingsView(container) {
      container.className = 'list-normal';
      container.innerHTML =
        '<div class="section-title">Settings</div>' +

        '<div class="settings-card">' +
          '<div class="settings-row">' +
            '<div class="settings-text">' +
              '<div class="settings-label">Coming soon window</div>' +
              '<div class="settings-desc">TV shows and movies with an air or release date within this many weeks from today are listed under "Coming soon".</div>' +
            '</div>' +
            '<div class="stepper">' +
              '<button data-act="changeComingSoonWeeks" data-a="-1" aria-label="Fewer weeks">\u2212</button>' +
              '<span class="stepper-val" id="comingSoonVal">' + weeksLabel(appSettings.comingSoonWeeks) + '</span>' +
              '<button data-act="changeComingSoonWeeks" data-a="1" aria-label="More weeks">+</button>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="settings-card">' +
          '<div class="settings-row">' +
            '<div class="settings-text">' +
              '<div class="settings-label">Resume watching after</div>' +
              '<div class="settings-desc">A show with unwatched episodes moves to Resume watching when its last watched episode is older than this.</div>' +
            '</div>' +
            '<div class="stepper">' +
              '<button data-act="changeResumeWeeks" data-a="-1" aria-label="Fewer weeks">\u2212</button>' +
              '<span class="stepper-val" id="resumeWeeksVal">' + weeksLabel(appSettings.resumeWeeks) + '</span>' +
              '<button data-act="changeResumeWeeks" data-a="1" aria-label="More weeks">+</button>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="settings-card">' +
          '<div class="settings-row">' +
            '<div class="settings-text">' +
              '<div class="settings-label">Minimum IMDb rating for recommendations</div>' +
              '<div class="settings-desc">The weekly update only adds a TV show or movie to the recommendation lists if it has an IMDb rating of at least this. Titles with no IMDb rating are not added.</div>' +
            '</div>' +
            '<div class="stepper">' +
              '<button data-act="changeMinRating" data-a="-0.1" aria-label="Lower the minimum rating">\u2212</button>' +
              '<span class="stepper-val" id="minRatingVal" data-act="editMinRating" role="button" aria-label="Minimum IMDb rating - tap to type a value">' + appSettings.minImdbRating.toFixed(1) + '</span>' +
              '<button data-act="changeMinRating" data-a="0.1" aria-label="Raise the minimum rating">+</button>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="settings-card">' +
          '<div class="settings-row">' +
            '<div class="settings-text">' +
              '<div class="settings-label">Refresh data</div>' +
              '<div class="settings-desc" id="lastRefreshedText">' + escapeHtml(lastRefreshedText()) + '</div>' +
            '</div>' +
            '<button class="settings-btn" id="refreshBtn" data-act="refreshData">Refresh</button>' +
          '</div>' +
          '<div id="refreshProgressWrap" style="display:none;"><div class="progress-track" style="width:100%; margin:0;"><div class="progress-fill" id="refreshFill"></div></div></div>' +
        '</div>' +

        '<div class="settings-card">' +
          '<div class="settings-row">' +
            '<div class="settings-text">' +
              '<div class="settings-label">Export all data</div>' +
              '<div class="settings-desc">Download your whole library as spreadsheet files in one ZIP: TV shows, Movies, the recommendation lists, accepted / rejected recommendations and genres. They open in Excel and import into Google Sheets. The file holds your full viewing history, so keep it somewhere safe.</div>' +
              '<div class="settings-desc" id="exportStatus">' + escapeHtml(exportStatusText()) + '</div>' +
            '</div>' +
            '<div class="settings-btn-col">' +
              '<button class="settings-btn" id="exportPrepareBtn" data-act="prepareExport"' + (exportBusy ? ' disabled' : '') + '>' + (exportBusy ? 'Preparing...' : 'Export') + '</button>' +
              '<button class="settings-btn" id="exportSaveBtn" data-act="saveExport" style="' + ((preparedExport && !exportBusy) ? '' : 'display:none;') + '">Save file</button>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="settings-card">' +
          '<div class="settings-row">' +
            '<div class="settings-text">' +
              '<div class="settings-label">Lock this device</div>' +
              '<div class="settings-desc">Forget the access code on this device. You will be asked for it again.</div>' +
            '</div>' +
            '<button class="settings-btn" style="background:#2c2c2e;" data-act="lockDevice">Lock</button>' +
          '</div>' +
        '</div>' +

        '<div class="settings-footnote' + (backendNote().warn ? ' warn' : '') + '" id="backendNote">' + escapeHtml(backendNote().text) + '</div>';
    }

    function lastRefreshedText() {
      if (!lastLoadedAt) return 'Reload your library from Google Sheets.';
      var hh = String(lastLoadedAt.getHours()).padStart(2, '0');
      var mm = String(lastLoadedAt.getMinutes()).padStart(2, '0');
      return 'Reload your library from Google Sheets. Last updated at ' + hh + ':' + mm + '.';
    }

    function changeResumeWeeks(delta) {
      var w = Math.max(1, Math.min(104, appSettings.resumeWeeks + delta));
      if (w === appSettings.resumeWeeks) return;
      appSettings.resumeWeeks = w;
      var v = document.getElementById('resumeWeeksVal');
      if (v) v.textContent = weeksLabel(w);
      settingsDirty = true;
      clearTimeout(settingsSaveTimer);
      settingsSaveTimer = setTimeout(saveSettingsToServer, 500);
    }

    /* a rating to one decimal place between 0.0 and 10.0, or null if it is not a number */
    function clampMinRating(v) {
      var n = parseFloat(v);
      if (isNaN(n)) return null;
      return Math.max(0, Math.min(10, Math.round(n * 10) / 10));
    }

    function setMinRating(v) {
      var r = clampMinRating(v);
      var val = document.getElementById('minRatingVal');
      if (r === null) { if (val) val.textContent = appSettings.minImdbRating.toFixed(1); return; }
      if (val) val.textContent = r.toFixed(1);
      if (r === appSettings.minImdbRating) return;
      appSettings.minImdbRating = r;
      settingsDirty = true;
      clearTimeout(settingsSaveTimer);
      settingsSaveTimer = setTimeout(saveSettingsToServer, 500);
    }

    /* tap the number to type an exact value (like "Edit watch date"); - and + move it by 0.1 */
    function editMinRating() {
      var answer = prompt('Minimum IMDb rating for recommendations (0.0 to 10.0):', appSettings.minImdbRating.toFixed(1));
      if (answer === null) return;                                  // cancelled
      var text = String(answer).trim();
      var ok = /^\d{1,2}([.,]\d+)?$/.test(text) ? parseFloat(text.replace(',', '.')) : NaN;   // a decimal comma is fine too
      if (isNaN(ok) || ok < 0 || ok > 10) { showToast('Enter a number between 0.0 and 10.0'); return; }
      setMinRating(ok);
    }

    /* weeks (1 to 52) of the "Coming soon" window */
    function clampSoonWeeks(v) {
      var n = parseInt(v, 10);
      if (isNaN(n)) return null;
      return Math.max(1, Math.min(52, n));
    }

    function changeComingSoonWeeks(delta) {
      var w = clampSoonWeeks((appSettings.comingSoonWeeks || 4) + delta);
      if (w === appSettings.comingSoonWeeks) return;
      appSettings.comingSoonWeeks = w;
      var el = document.getElementById('comingSoonVal');
      if (el) el.textContent = weeksLabel(w);
      settingsDirty = true;
      clearTimeout(settingsSaveTimer);
      settingsSaveTimer = setTimeout(saveSettingsToServer, 500);
    }

    function changeMinRating(delta) {
      setMinRating(appSettings.minImdbRating + parseFloat(delta));
    }

    function saveSettingsToServer() {
      GAS.run
        .withSuccessHandler(function(res) {
          settingsDirty = false;
          showToast(res && res.success ? 'Setting saved' : ((res && res.message) || 'Could not save setting'));
        })
        .withFailureHandler(function() {
          settingsDirty = false;
          showToast('Could not save setting');
        })
        .apiSaveSettings({ resumeWeeks: appSettings.resumeWeeks, minImdbRating: appSettings.minImdbRating, comingSoonWeeks: appSettings.comingSoonWeeks });
    }

    function refreshData() {
      var btn = document.getElementById('refreshBtn');
      var wrap = document.getElementById('refreshProgressWrap');
      var fill = document.getElementById('refreshFill');
      if (!btn || btn.disabled) return;

      btn.disabled = true;
      btn.textContent = 'Refreshing...';
      wrap.style.display = 'block';
      var prog = startProgress(fill);

      GAS.run
        .withSuccessHandler(function(data) {
          prog.finish(function() {
            applyLoadedData(data);
            if (currentCategory === 'settings') renderCurrentCategoryView();
            showToast('Library refreshed');
          });
        })
        .withFailureHandler(function(err) {
          prog.cancel();
          var b = document.getElementById('refreshBtn');
          var w = document.getElementById('refreshProgressWrap');
          if (b) { b.disabled = false; b.textContent = 'Refresh'; }
          if (w) w.style.display = 'none';
          showToast('Refresh failed: ' + ((err && err.message) || err));
        })
        .getWebAppData();
    }

function renderTvSectionGroup(container, sectionTitle, items, viewMode, isHistory, isAllAz, listKind) {
  if (items.length === 0) {
    if (sectionTitle === 'Watch next') {
      var header = document.createElement('div');
      header.className = 'section-title';
      header.innerText = sectionTitle;
      container.appendChild(header);

      var emptyMsg = document.createElement('div');
      emptyMsg.style.cssText = 'color: var(--text-sub); font-size: 0.9rem; padding: 0.25rem 0 1.25rem 0; border-bottom: 1px solid var(--border-dark); margin-bottom: 1rem; width: 100%;';
      emptyMsg.innerText = 'All caught up';
      container.appendChild(emptyMsg);
    }
    return;
  }

  var header = document.createElement('div');
  header.className = 'section-title';
  header.innerText = sectionTitle;
  container.appendChild(header);

  var gridSectionContainer = null;
  if (viewMode === 'grid') {
    gridSectionContainer = document.createElement('div');
    gridSectionContainer.className = 'grid-section-container';
    container.appendChild(gridSectionContainer);
  }

  var targetParent = (viewMode === 'grid') ? gridSectionContainer : container;

  items.forEach(function(item) {
    var card;
    if (viewMode === 'grid') {
      card = document.createElement('div');
      card.className = 'bingers-grid-card' + (isHistory ? ' is-history-item' : '') + (item.isAbandoned ? ' is-abandoned' : '');
      
      var epTagStr = item.nextEpTag || (isAllAz ? (item.watchedEps + '/' + item.totalEps + ' eps') : 'S01E01');
      var epTitleText = item.nextEpTitle ? ' · ' + item.nextEpTitle : '';

      card.innerHTML = '<img class="grid-poster" src="data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22130%22%20height%3D%22195%22%3E%3Crect%20width%3D%22100%25%22%20height%3D%22100%25%22%20fill%3D%22%23242426%22%2F%3E%3C%2Fsvg%3E" loading="lazy" alt="">' +
        '<div class="grid-card-title">' + escapeHtml(item.title) + '</div>' +
        '<div class="grid-card-sub" title="' + escapeHtml(epTagStr + epTitleText) + '">' + escapeHtml(epTagStr + epTitleText) + '</div>';

      targetParent.appendChild(card);
      fetchPosterImg(item.tmdbId, 'tv', card.querySelector('img'), item.title);

    } else {
      card = document.createElement('div');
      card.className = 'bingers-list-card' + (isHistory ? ' is-history-item' : '') + (item.isAbandoned ? ' is-abandoned' : '');
      
      var isWatched = isAllAz ? item.isFullyWatched : !!item.isWatched;
      var epTag = item.nextEpTag || (isAllAz ? (item.watchedEps + '/' + item.totalEps + ' watched') : 'S01 E01');
      var seqStr = item.nextEpSeqStr || (item.totalEps ? ('1/' + item.totalEps) : '');
      var epTitleActual = item.nextEpTitle || (isAllAz ? 'Show Details' : 'Episode Details');

      card.innerHTML = '<img class="card-poster" src="data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2258%22%20height%3D%2287%22%3E%3Crect%20width%3D%22100%25%22%20height%3D%22100%25%22%20fill%3D%22%23242426%22%2F%3E%3C%2Fsvg%3E" loading="lazy" alt="">' +
        '<div class="card-info">' +
        '<div class="card-title-text">' + escapeHtml(item.title) + '</div>' +
        '<div class="card-subline">' + escapeHtml(epTag + (seqStr ? ' · ' + seqStr : '')) + '</div>' +
        '<div class="card-synopsis-line">' + escapeHtml(epTitleActual) + '</div>' +
        '</div>' +
        tvCardButtonsHtml(item, isWatched, isAllAz, listKind);

      targetParent.appendChild(card);
      fetchPosterImg(item.tmdbId, 'tv', card.querySelector('img'), item.title);
    }

    card.onclick = function() {
      openMediaDetail({
        title: item.title,
        tmdbId: item.tmdbId,
        type: 'tv',
        synopsis: item.synopsis || '',
        genre: item.genre || '',
        rtRating: item.rtRating || '', tmdbRating: item.tmdbRating || '',
        imdbRating: item.imdbRating || ''
      });
    };
  });
}

    function renderMovieSectionGroup(container, sectionTitle, items, viewMode, listKind) {
  if (items.length === 0) return;

  var header = document.createElement('div');
  header.className = 'section-title';
  header.innerText = sectionTitle;
  container.appendChild(header);

  var gridSectionContainer = null;
  if (viewMode === 'grid') {
    gridSectionContainer = document.createElement('div');
    gridSectionContainer.className = 'grid-section-container';
    container.appendChild(gridSectionContainer);
  }

  var targetParent = (viewMode === 'grid') ? gridSectionContainer : container;

  items.forEach(function(item) {
    var isWatched = item.status === 'TRUE' || item.status === true;
    var card;

    if (viewMode === 'grid') {
      card = document.createElement('div');
      card.className = 'bingers-grid-card' + (isWatched ? ' is-history-item' : '') + (isAbandonedStatus(item.status) ? ' is-abandoned' : '');

      card.innerHTML = '<img class="grid-poster" src="data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22130%22%20height%3D%22195%22%3E%3Crect%20width%3D%22100%25%22%20height%3D%22100%25%22%20fill%3D%22%23242426%22%2F%3E%3C%2Fsvg%3E" loading="lazy" alt="">' +
      '<div class="grid-card-title title-tight">' + escapeHtml(item.title) + '</div>' +
      '<div class="grid-card-sub">' + escapeHtml(yearOf(item.date)) + '</div>';

      targetParent.appendChild(card);
      fetchPosterImg(item.tmdbId, 'movie', card.querySelector('img'), item.title);

    } else {
      card = document.createElement('div');
      card.className = 'bingers-list-card' + (isWatched ? ' is-history-item' : '') + (isAbandonedStatus(item.status) ? ' is-abandoned' : '');

      var yearStr = yearOf(item.date);
      var sublineStr = yearStr + (item.runtime && item.runtime !== 'N/A' ? ' · ' + item.runtime : '');
      if (listKind === 'coming-soon') sublineStr = comingSoonText(item.date, 'Releases');

      card.innerHTML = '<img class="card-poster" src="data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2258%22%20height%3D%2287%22%3E%3Crect%20width%3D%22100%25%22%20height%3D%22100%25%22%20fill%3D%22%23242426%22%2F%3E%3C%2Fsvg%3E" loading="lazy" alt="">' +
      '<div class="card-info">' +
      '<div class="card-title-text">' + escapeHtml(item.title) + '</div>' +
      '<div class="card-subline">' + escapeHtml(sublineStr) + '</div>' +
      ratingsLineHtml(item) +
      '</div>' +
      (listKind === 'coming-soon' ? '' : movieCardButtonsHtml(item, isWatched));

      targetParent.appendChild(card);
      fetchPosterImg(item.tmdbId, 'movie', card.querySelector('img'), item.title);
    }

    card.onclick = function() {
      openMediaDetail({
        title: item.title,
        tmdbId: item.tmdbId,
        type: item.type || 'movie',
        date: item.date,
        synopsis: item.synopsis || '',
        genre: item.genre || '',
        rtRating: item.rtRating || '', tmdbRating: item.tmdbRating || '',
        imdbRating: item.imdbRating || '',
        runtime: item.runtime || ''
      });
    };
  });
}

    function cleanTitleForSearch(raw) {
      if (!raw) return '';
      return raw
        .replace(/\(\d{4}\)/g, '')
        .replace(/Season\s+\d+/gi, '')
        .replace(/S\d+E\d+/gi, '')
        .replace(/[-_]/g, ' ')
        .trim();
    }

    /* Poster loading
       - works on the <img> element itself (no id lookups, so duplicate cards and re-renders are safe)
       - several cards for the same title share one lookup and all get the result
       - lookups go to the backend in batches (the TMDB key never reaches the browser)
       - found posters are remembered on the device, so the next open is instant */
    var POSTER_STORE_KEY = 'mt_posters_v2';
    var POSTER_MISS_TTL = 24 * 60 * 60 * 1000;
    var POSTER_BATCH = 20;
    var POSTER_MAX_PARALLEL = 3;
    var posterStore = {};
    var posterWaiters = {};
    var posterPending = [];
    var posterInFlight = 0;
    var posterFlushTimer = null;
    var posterSaveTimer = null;

    try { posterStore = JSON.parse(localStorage.getItem(POSTER_STORE_KEY) || '{}') || {}; } catch (e) { posterStore = {}; }

    function savePosterStoreSoon() {
      clearTimeout(posterSaveTimer);
      posterSaveTimer = setTimeout(function() {
        try { localStorage.setItem(POSTER_STORE_KEY, JSON.stringify(posterStore)); } catch (e) {}
      }, 1000);
    }

    function fetchPosterImg(tmdbId, type, imgEl, title) {
      if (!imgEl) return;
      if (!getAccessCode()) { setPlaceholderPoster(imgEl, title); return; }

      var cleanTitle = cleanTitleForSearch(title);
      var cleanId = (tmdbId !== null && tmdbId !== undefined) ? tmdbId.toString().replace(/\.0$/, '').trim() : '';
      if (!/^\d{1,10}$/.test(cleanId)) cleanId = '';
      var key = cleanId ? (type + '_' + cleanId) : (type + '_title_' + cleanTitle.toLowerCase());

      var stored = posterStore[key];
      if (stored && (stored.p || (Date.now() - stored.t) < POSTER_MISS_TTL)) {
        applyPoster(imgEl, stored.p, title);
        return;
      }

      if (posterWaiters[key]) { posterWaiters[key].push(imgEl); return; }
      posterWaiters[key] = [imgEl];
      posterPending.push({ key: key, type: type, id: cleanId, title: cleanTitle });

      if (!posterFlushTimer) {
        posterFlushTimer = setTimeout(function() { posterFlushTimer = null; pumpPosterBatches(); }, 60);
      }
    }

    function pumpPosterBatches() {
      while (posterInFlight < POSTER_MAX_PARALLEL && posterPending.length) {
        var batch = [];
        while (batch.length < POSTER_BATCH && posterPending.length) {
          var req = posterPending.shift();
          var waiting = posterWaiters[req.key] || [];
          if (!waiting.some(function(el) { return el.isConnected; })) { delete posterWaiters[req.key]; continue; }
          batch.push(req);
        }
        if (batch.length) sendPosterBatch(batch);
      }
    }

    function sendPosterBatch(batch) {
      posterInFlight++;
      GAS.run
        .withSuccessHandler(function(results) {
          posterInFlight--;
          results = results || [];
          batch.forEach(function(req, i) {
            var r = results[i];
            if (r && r.ok) {
              var p = tmdbImgPath(r.path);
              posterStore[req.key] = { p: p, t: Date.now() };
              finishPoster(req.key, p, req.title);
            } else {
              finishPoster(req.key, null, req.title); // temporary failure: nothing remembered, next render retries
            }
          });
          savePosterStoreSoon();
          pumpPosterBatches();
        })
        .withFailureHandler(function() {
          posterInFlight--;
          batch.forEach(function(req) { finishPoster(req.key, null, req.title); });
          pumpPosterBatches();
        })
        .apiTmdbPosters(batch.map(function(b) { return { type: b.type, id: b.id, title: b.title }; }));
    }

    function finishPoster(key, path, title) {
      var list = posterWaiters[key] || [];
      delete posterWaiters[key];
      list.forEach(function(el) {
        if (path === null) setPlaceholderPoster(el, title);
        else applyPoster(el, path, title);
      });
    }

    function applyPoster(el, path, title) {
      path = tmdbImgPath(path);
      if (!path) { setPlaceholderPoster(el, title); return; }
      el.onerror = function() { el.onerror = null; setPlaceholderPoster(el, title); };
      el.src = 'https://image.tmdb.org/t/p/w342' + path;
    }

    function setPlaceholderPoster(el, titleText) {
      if (!el) return;
      var displayText = titleText ? titleText.replace(/\(\d{4}\)/g, '').trim() : 'No Cover';
      el.onerror = null;
      el.src = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="130" height="195" viewBox="0 0 130 195"><rect width="100%" height="100%" fill="#242426"/><text x="50%" y="50%" fill="#8e8e93" font-family="-apple-system, sans-serif" font-size="11" font-weight="600" text-anchor="middle" dominant-baseline="middle">' + escapeHtml(displayText).substring(0, 18) + '</text></svg>'
      );
    }

    function openActionSheetForTv(event, showRowIndex, showTitle, isWatched, targetEpRowIndex) {
      event.stopPropagation();
      activeItemTarget = {
        sheetName: 'TV shows',
        showRowIndex: showRowIndex,
        rowIndex: targetEpRowIndex,
        title: showTitle,
        isWatched: isWatched
      };

      document.getElementById('actionSheetTitle').innerText = isWatched ? 'Watched' : showTitle;
      document.getElementById('actionToggleWatchedBtn').innerText = isWatched ? 'Mark not watched' : 'Mark watched';
      openActionSheetOverlay();
    }

    function openActionSheetForMovie(event, sheetName, rowIndex, title, isWatched) {
      event.stopPropagation();
      activeItemTarget = {
        sheetName: sheetName,
        rowIndex: rowIndex,
        title: title,
        isWatched: isWatched
      };

      document.getElementById('actionSheetTitle').innerText = isWatched ? 'Watched' : title;
      document.getElementById('actionToggleWatchedBtn').innerText = isWatched ? 'Mark not watched' : 'Mark watched';
      openActionSheetOverlay();
    }

    function openActionSheetOverlay() {
      var overlay = document.getElementById('actionSheetOverlay');
      springShow(overlay, overlay.querySelector('.action-sheet-card'), 'grid');
    }

    function closeActionSheet() {
      var overlay = document.getElementById('actionSheetOverlay');
      springHide(overlay, overlay.querySelector('.action-sheet-card'));
      activeItemTarget = null;
    }

    function handleActionToggleWatched() {
      if (!activeItemTarget) return;
      var t = activeItemTarget;          // closeActionSheet() clears activeItemTarget, so keep what we need first
      closeActionSheet();
      markWatchedQuietly(t.sheetName, [t.rowIndex], !t.isWatched);
      renderCurrentCategoryView();
    }

    function handleActionRewatched() {
      if (!activeItemTarget) return;
      var t = activeItemTarget;
      closeActionSheet();
      markWatchedQuietly(t.sheetName, [t.rowIndex], true);       // watched again, dated today
      renderCurrentCategoryView();
    }

    function handleActionEditDate() {
      if (!activeItemTarget) return;
      var newDate = prompt('Enter watch date (DD/MM/YY):', todayDMYShort());
      if (!newDate) return;
      var t = activeItemTarget;
      closeActionSheet();
      GAS.run
        .withSuccessHandler(function(res) { if (res && res.success === false) showToast(res.message || 'Could not update the date'); })
        .withFailureHandler(function(err) { showToast('Could not update the date: ' + ((err && err.message) || err)); })
        .apiEditWatchDate({ sheetName: t.sheetName, rowIndices: [t.rowIndex], newDate: newDate });
      renderCurrentCategoryView();
    }

    function openAddModal() {
      var overlay = document.getElementById('addModal');
      springShow(overlay, overlay.querySelector('.modal-content'), 'grid');
    }
    function closeAddModal() {
      var overlay = document.getElementById('addModal');
      springHide(overlay, overlay.querySelector('.modal-content'));
    }

    function searchTMDB() {
      var q = document.getElementById('tmdbSearchInput').value.trim();
      var type = document.getElementById('tmdbTypeSelect').value;
      if (!q) return;

      var container = document.getElementById('tmdbResults');
      container.innerHTML = '<div style="color:var(--text-sub); text-align:center;">Searching...</div>';

      GAS.run
        .withSuccessHandler(function(results) {
          container.innerHTML = '';
          if (!results || results.length === 0) {
            container.innerHTML = '<div style="color:var(--text-sub); text-align:center;">No results found.</div>';
            return;
          }
          results.forEach(function(item) {
            // Shows: dd/mm/yy.  Movies are shown as before.
            var dateText = (type === 'tv') ? isoToDMYShort(item.date) : (item.date || '');

            var row = document.createElement('div');
            row.style.cssText = 'display:flex; align-items:center; justify-content:space-between; background:#1c1c1e; padding:0.6rem; border-radius:12px; gap:0.6rem;';

            var left = document.createElement('div');
            left.style.cssText = 'flex:1; min-width:0; font-size:0.88rem; color:#fff;';

            var titleEl = document.createElement('span');
            titleEl.className = 'search-result-title';
            titleEl.textContent = item.title;
            titleEl.onclick = function() {
              openMediaDetail({
                title: item.title,
                tmdbId: item.id,
                poster: item.poster || '',
                type: type,
                date: isoToDMY(item.date),
                synopsis: item.overview || '',
                rtRating: item.rtRating || '', tmdbRating: item.tmdbRating || ''
              });
            };

            var dateEl = document.createElement('span');
            dateEl.style.color = 'var(--text-sub)';
            dateEl.textContent = dateText ? ' (' + dateText + ')' : '';

            left.appendChild(titleEl);
            left.appendChild(dateEl);

            var btn = document.createElement('button');
            btn.className = 'action-sheet-btn';
            btn.style.cssText = 'width:auto; padding:0.4rem 0.8rem; font-size:0.8rem; background:var(--accent-red); flex-shrink:0;';
            btn.textContent = '+ Add';
            btn.onclick = function() { addMediaDirect(item.id, type, item.title); };

            row.appendChild(left);
            row.appendChild(btn);
            container.appendChild(row);
          });
        })
        .withFailureHandler(function(err) {
          container.innerHTML = '<div style="color:#ff3b30; text-align:center;">Search failed: ' + escapeHtml((err && err.message) || err) + '</div>';
        })
        .apiSearchTMDB(q, type);
    }

    function addMediaDirect(id, type, title) {
      closeAddModal();
      showAddPopup('loading', title, type);
      GAS.run
        .withSuccessHandler(function(res) {
          if (res && res.success) {
            removeRecommendationLocally(type, id);
            renderCurrentCategoryView();
            showAddPopup('success', title, type);
            refreshDataQuietly();
          } else {
            showAddPopup('error', title, type, res && res.message);
          }
        })
        .withFailureHandler(function(err) {
          showAddPopup('error', title, type, err && err.message);
        })
        .apiAddMedia(id, type);
    }

    function refreshDataQuietly() {
      GAS.run.withSuccessHandler(function(data) {
        applyLoadedData(data);
        renderCurrentCategoryView();
        syncDetailTicks();
      }).getWebAppData();
    }

    /* ---------- Added-to-library popup ---------- */
    var addPopupTimer = null;

    var AP_SPINNER = '<div class="ap-spinner"></div>';
    var AP_CHECK = '<svg viewBox="0 0 52 52" width="76" height="76"><circle class="ap-circle" cx="26" cy="26" r="24" fill="none" stroke="#34c759" stroke-width="3"/><path class="ap-check" fill="none" stroke="#34c759" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" d="M14 27l8 8 16-17"/></svg>';
    var AP_ERROR = '<svg viewBox="0 0 52 52" width="76" height="76"><circle class="ap-circle" cx="26" cy="26" r="24" fill="none" stroke="#ff3b30" stroke-width="3"/><path class="ap-check" fill="none" stroke="#ff3b30" stroke-width="4" stroke-linecap="round" d="M17 17l18 18M35 17L17 35"/></svg>';

    function showAddPopup(state, title, type, errMsg, note) {
      var overlay = document.getElementById('addPopupOverlay');
      var icon = document.getElementById('addPopupIcon');
      var titleEl = document.getElementById('addPopupTitle');
      var msgEl = document.getElementById('addPopupMsg');
      var isMovie = (String(type).toLowerCase().indexOf('movie') !== -1);
      var shown = '\u201c' + (title || 'Item') + '\u201d';

      clearTimeout(addPopupTimer);

      if (state === 'loading') {
        icon.className = 'add-popup-icon';
        icon.innerHTML = AP_SPINNER;
        titleEl.textContent = 'Adding to library...';
        msgEl.textContent = shown;
      } else if (state === 'success') {
        icon.className = 'add-popup-icon';
        icon.innerHTML = AP_CHECK;
        void icon.offsetWidth;
        icon.className = 'add-popup-icon pop';
        titleEl.textContent = 'Added to your library';
        msgEl.textContent = note || (shown + ' was added to ' + (isMovie ? 'Movies' : 'TV shows') + '.');
        addPopupTimer = setTimeout(hideAddPopup, 2800);
      } else {
        icon.className = 'add-popup-icon';
        icon.innerHTML = AP_ERROR;
        titleEl.textContent = 'Could not add';
        msgEl.textContent = errMsg || 'Something went wrong. Please try again.';
        addPopupTimer = setTimeout(hideAddPopup, 4500);
      }

      if (!overlay.classList.contains('show')) {
        overlay.classList.add('show');
        springShow(overlay, overlay.querySelector('.add-popup-card'), 'grid', { x: 0, y: 14, scale: 0.8, opacity: 0 });
      }
    }

    function hideAddPopup() {
      clearTimeout(addPopupTimer);
      var overlay = document.getElementById('addPopupOverlay');
      if (!overlay.classList.contains('show')) return;
      overlay.classList.remove('show');
      springHide(overlay, overlay.querySelector('.add-popup-card'), { x: 0, y: 10, scale: 0.9, opacity: 0 });
    }

    /* ---------- Small helpers ---------- */
    function yearOf(d) {
      var m = String(d || '').match(/(19|20)\d{2}/);
      if (m) return m[0];
      return (d === 'TBC') ? 'TBC' : '';
    }

    /* today as dd/mm/yy (the format used in the spreadsheet); the backend also accepts dd/mm/yyyy */
    function todayDMYShort() {
      var d = new Date();
      function two(n) { return (n < 10 ? '0' : '') + n; }
      return two(d.getDate()) + '/' + two(d.getMonth() + 1) + '/' + two(d.getFullYear() % 100);
    }

    /* TMDB gives yyyy-mm-dd; the episode list shows dd/mm/yy */
    function isoToDMYShort(s) {
      var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      return m ? (m[3] + '/' + m[2] + '/' + m[1].slice(2)) : (s || '');
    }

    function isoToDMY(s) {
      var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      return m ? (m[3] + '/' + m[2] + '/' + m[1]) : (s || '');
    }

    function showToast(msg) {
      var toast = document.getElementById('toast');
      toast.innerText = msg;
      toast.style.display = 'block';
      setTimeout(function() { toast.style.display = 'none'; }, 2500);
    }

    function escapeHtml(str) {
      if (!str) return '';
      return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

    function handleMarkWatched(rowIndex, sheetName, isWatched) {
  // Show a quick loading toast or indicator if you have one
  console.log("Marking row " + rowIndex + " in " + sheetName + " as watched: " + isWatched);

  GAS.run
    .withSuccessHandler(function(response) {
      if (response && response.success) {
        // Refresh your web app view or reload to reflect changes
        location.reload();
      } else {
        alert("Failed to update: " + (response ? response.message : "Unknown error"));
      }
    })
    .withFailureHandler(function(err) {
      alert("Script error: " + err.message);
    })
    .apiMarkWatched({
      rowIndices: [parseInt(rowIndex, 10)],
      sheetName: sheetName,
      isWatched: isWatched
    });
}

/* Marking an item watched / not watched.
   The change is sent the moment you tap, so the server works while the card animates away, and the list is redrawn
   straight from the app's own data (already updated): nothing waits for the server and the whole library is not
   downloaded again. A message appears only if something goes wrong. */
function markWatchedQuietly(sheetName, rows, watched) {
  GAS.run
    .withSuccessHandler(function(res) {
      if (res && res.success === false) showToast(res.message || 'Could not update');
    })
    .withFailureHandler(function(err) {
      showToast('Could not update status: ' + ((err && err.message) || err));
    })
    .apiMarkWatched({
      sheetName: sheetName,
      rowIndices: rows,
      isWatched: watched,
      dateWatched: watched ? new Date().toLocaleDateString('en-GB') : ''
    });
}

function toggleWatchedDirectly(event, sheetName, rowIndex, isWatched) {
  event.stopPropagation();
  var newWatched = !isWatched;

  var btn = event.currentTarget;
  var card = btn.closest('.bingers-list-card') || btn.closest('.bingers-grid-card');

  // the tick pulses and turns green, then the card slides away
  btn.classList.add('animating-tick');
  btn.innerHTML = greenCheckSvg;
  setTimeout(function() { btn.classList.remove('animating-tick'); }, 160);
  setTimeout(function() { if (card) card.classList.add('animating-out'); }, 260);

  // send it now (the app's own data is updated at once) and redraw as soon as the card has gone
  markWatchedQuietly(sheetName, [parseInt(rowIndex, 10)], newWatched);
  setTimeout(renderCurrentCategoryView, 420);
}

let currentDetailItem = null;
    let bulkWatchTargetState = false;

    function openMediaDetail(item) {
      currentDetailItem = item;
      const overlay = document.getElementById('mediaDetailOverlay');
      springShow(overlay, null, 'block', null, SHEET_FROM);

      document.getElementById('detailTitle').innerText = item.title;
      const hero = document.getElementById('detailHero');
      hero.style.backgroundImage = 'none';
      hero.dataset.src = '';
      hero.dataset.want = '';

      const typeStr = item.type.toLowerCase().includes('movie') ? 'movie' : 'tv';
      const tmdbId = item.tmdbId;
      const validId = !!tmdbId && /^\d{1,10}$/.test(String(tmdbId));
      const idStr = validId ? String(tmdbId) : '';

      // 1) a picture straight away: the poster already found for the list, instead of waiting for the lookup
      var quick = quickPosterUrl(typeStr, idStr, item);
      if (quick) {
        hero.style.backgroundImage = "url('" + quick + "')";
        hero.dataset.src = quick;
        hero.dataset.want = quick;
      }

      // 2) the text straight away: from the saved lookup if there is one, otherwise from your own data
      var cached = validId ? getCachedDetails(typeStr, idStr) : null;
      renderDetailContent(item, cached ? cached.d : null, typeStr);

      if (!validId) return;
      if (cached && Date.now() - cached.t < DETAILS_FRESH_MS) return;      // recent enough: no need to ask again

      // 3) the full lookup (cast, seasons, trailer, better artwork) fills in when it arrives
      GAS.run
        .withSuccessHandler(function(data) {
          if (!data) return;
          putCachedDetails(typeStr, idStr, data);
          if (currentDetailItem !== item) return;
          if (cached && JSON.stringify(cached.d) === JSON.stringify(data)) return;
          renderDetailContent(item, data, typeStr);
        })
        .withFailureHandler(function() { /* keep what is showing */ })
        .apiTmdbDetails(typeStr, idStr);
    }

    function closeMediaDetail() {
      springHide(document.getElementById('mediaDetailOverlay'), null, null, SHEET_FROM);
      currentDetailItem = null;
    }

    function renderDetailContent(item, tmdbData, typeStr) {
      var body = document.getElementById('detailBodyContent');
      var hero = document.getElementById('detailHero');
      var safeTmdbId = String(item.tmdbId || '').replace(/\D/g, '');

      var backdropPath = tmdbData && tmdbImgPath(tmdbData.backdrop_path) ? 'https://image.tmdb.org/t/p/w780' + tmdbImgPath(tmdbData.backdrop_path) : '';
      var posterPath = tmdbData && tmdbImgPath(tmdbData.poster_path) ? 'https://image.tmdb.org/t/p/w500' + tmdbImgPath(tmdbData.poster_path) : '';
      // The picture is the poster (the same one the list shows) and it is never swapped for another image once showing.
      // The backdrop is only a last resort for a title that has no poster at all.
      if (!hero.dataset.src) setHeroImage(hero, posterPath || backdropPath);

      var isInList = false;
      var matchingSheetRow = null;
      if (typeStr === 'movie') {
        var foundMovie = rawData.movies.find(function(m) { return m.tmdbId === item.tmdbId || m.title.toLowerCase() === item.title.toLowerCase(); });
        if (foundMovie) { isInList = true; matchingSheetRow = foundMovie; }
      } else {
        var foundTv = rawData.tvShows.find(function(t) { return t.tmdbId === item.tmdbId || t.title.toLowerCase() === item.title.toLowerCase(); });
        if (foundTv) { isInList = true; matchingSheetRow = foundTv; }
      }

      var status = tmdbData ? (tmdbData.status || (typeStr === 'movie' ? (tmdbData.release_date ? 'Released' : 'Un-released') : 'Continuing')) : 'Continuing';
      var releaseYear = tmdbData ? (tmdbData.release_date || tmdbData.first_air_date || '').substring(0, 4) : (item.date ? item.date.substring(item.date.length - 4) : '');
      var runtime = tmdbData ? (typeStr === 'movie' ? (tmdbData.runtime || 90) + ' min' : ((tmdbData.episode_run_time && tmdbData.episode_run_time[0]) || 43) + ' min') : '43 min';
      var network = (tmdbData && tmdbData.networks && tmdbData.networks[0]) ? tmdbData.networks[0].name : (typeStr === 'movie' ? 'Movie' : 'Streaming');

      var synopsis = tmdbData ? (tmdbData.overview || item.synopsis || 'No synopsis available.') : (item.synopsis || 'No synopsis available.');
      var genres = tmdbData && tmdbData.genres ? tmdbData.genres.map(function(g) { return g.name; }).join(' · ') : (item.genre || 'Drama');
      var omdb = (tmdbData && tmdbData.omdb) || {};
      var rowSrc = matchingSheetRow || {};   // ratings in your spreadsheet win over a live lookup
      var shownImdb = item.imdbRating || rowSrc.imdbRating;
      var shownRt = item.rtRating || rowSrc.rtRating;
      var shownTmdb = item.tmdbRating || rowSrc.tmdbRating;
      var imdbRating = (shownImdb && shownImdb !== 'TBC') ? shownImdb : ((omdb.imdb && omdb.imdb !== 'TBC') ? omdb.imdb : '\u2014');
      var rtText = (shownRt && shownRt !== 'TBC') ? shownRt : ((typeof omdb.rt === 'number') ? omdb.rt + '%' : '');
      var legacyTmdb = (!rtText && shownTmdb && shownTmdb !== 'TBC') ? shownTmdb : '';
      var imdbId = (tmdbData && tmdbData.external_ids && /^tt\d+$/.test(tmdbData.external_ids.imdb_id || '')) ? tmdbData.external_ids.imdb_id : '';

      var html = '<div class="detail-actions-row">';
      if (isInList) {
        html += '<button class="action-pill-btn in-list" data-act="handleRemoveFromList" data-a="' + escapeHtml(typeStr) + '" data-b="' + safeTmdbId + '" data-c="' + escapeHtml(item.title) + '" title="Remove from list">' +
                '<svg width="22" height="22" viewBox="0 0 24 24" fill="#ffffff" stroke="#ffffff" stroke-width="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>' +
                '</button>';
      } else {
        html += '<button class="action-pill-btn" data-act="handleAddToList" data-a="' + escapeHtml(typeStr) + '" data-b="' + safeTmdbId + '">' +
                '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>' +
                'Add to list</button>';
      }

      if (typeStr === 'movie') {
        var isWatched = matchingSheetRow && (matchingSheetRow.status === true || matchingSheetRow.status === 'TRUE');
        if (matchingSheetRow && isAbandonedStatus(matchingSheetRow.status)) {
          html += resumeButtonHtml(matchingSheetRow.sheetName || 'Movies', matchingSheetRow.rowIndex, item.title, 'action-circle-btn is-abandoned');
        } else {
          if (matchingSheetRow && !isWatched) html += abandonButtonHtml(matchingSheetRow.sheetName || 'Movies', matchingSheetRow.rowIndex, item.title, 'action-circle-btn');
          html += '<button class="action-circle-btn" data-act="toggleMovieWatchedDirect" data-a="' + escapeHtml(typeStr) + '" data-b="' + (matchingSheetRow ? (parseInt(matchingSheetRow.rowIndex, 10) || 0) : 0) + '" data-c="' + (isWatched ? 'true' : 'false') + '">' +
                  (isWatched ? greenCheckSvg : greyCircleCheckSvg) + '</button>';
        }
      } else {
        var showSt = getLocalShowStructure(item);
        if (showSt && showSt.abandoned) {
          html += resumeButtonHtml('TV shows', showSt.showRow, item.title, 'action-circle-btn is-abandoned');
        } else {
          if (showSt && showSt.firstOpenRow) html += abandonButtonHtml('TV shows', showSt.firstOpenRow, item.title, 'action-circle-btn');
          html += '<button class="action-circle-btn" data-act="promptBulkWatch">' + greyCircleCheckSvg + '</button>';
        }
      }
      html += '</div>';

      var metaParts = [status, releaseYear, runtime];
      if (typeStr !== 'movie') metaParts.push(network);          // a movie has no network, and "Movie" is redundant
      html += '<div class="detail-meta-sub">' + metaParts.map(function(p) { return escapeHtml(p); }).join(' · ') + '</div>';
      html += '<div class="detail-synopsis">' + escapeHtml(synopsis) + '</div>';
      html += '<div class="detail-genres">' + escapeHtml(genres) + '</div>';

      // ratings are buttons that open the item's listing on the site they come from
      var titleForLinks = String(item.title || '').replace(/\s*\(\d{4}\)\s*$/, '').trim();
      var imdbHref = imdbId ? 'https://www.imdb.com/title/' + imdbId + '/' : 'https://www.imdb.com/find/?s=tt&q=' + encodeURIComponent(titleForLinks);
      var rtHref = 'https://www.rottentomatoes.com/search?search=' + encodeURIComponent(titleForLinks);
      html += '<div class="detail-ratings-row">' +
              '<a class="rating-btn" href="' + imdbHref + '" target="_blank" rel="noopener noreferrer" aria-label="IMDb rating ' + escapeHtml(imdbRating) + ' - open on IMDb">' +
                IMDB_LOGO_HTML + '<span class="rating-btn-val">' + escapeHtml(imdbRating) + '</span><span class="rating-btn-go">↗</span></a>' +
              '<a class="rating-btn" href="' + rtHref + '" target="_blank" rel="noopener noreferrer" aria-label="Rotten Tomatoes rating ' + escapeHtml(rtText || 'not available') + ' - open on Rotten Tomatoes">' +
                '<span class="rt-icon">🍅</span><span class="rating-btn-val">' + escapeHtml(rtText || '\u2014') + '</span><span class="rating-btn-go">↗</span></a>' +
              (legacyTmdb ? '<div class="rating-badge">TMDB ' + escapeHtml(legacyTmdb) + '</div>' : '') +
              '</div>';

      if (typeStr === 'movie') {
        var trailerKey = (tmdbData && tmdbData.trailer && /^[A-Za-z0-9_-]{6,20}$/.test(String(tmdbData.trailer.key || ''))) ? tmdbData.trailer.key : '';
        var trailerHref = trailerKey ? 'https://www.youtube.com/watch?v=' + trailerKey
                                     : 'https://www.youtube.com/results?search_query=' + encodeURIComponent((titleForLinks + ' ' + releaseYear + ' trailer').trim());
        html += '<div class="detail-trailer-row"><a class="trailer-link" href="' + trailerHref + '" target="_blank" rel="noopener noreferrer">' +
                '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="4" fill="#ff0033"/><polygon points="10,9 16,12 10,15" fill="#fff"/></svg>Watch trailer</a></div>';
      }

      if (typeStr === 'tv') {
        html += '<div class="section-title" style="margin-top:1rem;">Seasons</div>';
        if (tmdbData && tmdbData.seasons) {
          var showStruct = getLocalShowStructure(item);   // null when the show is not in your spreadsheet: no ticks then
          tmdbData.seasons.forEach(function(season) {
            if (season.season_number === 0 && season.episode_count === 0) return;
            html += '<div class="season-accordion-item">' +
                    '<div class="season-header-row" data-act="toggleSeasonAccordion" data-a="' + safeTmdbId + '" data-b="' + (parseInt(season.season_number, 10) || 0) + '">' +
                    '<span>' + escapeHtml(season.name) + '</span>' +
                    '<span class="season-header-right"><span style="color:var(--text-sub); font-size:0.85rem;">' + (parseInt(season.episode_count, 10) || 0) + ' episodes ▼</span>' + seasonTickHtml(showStruct, season.season_number) + '</span>' +
                    '</div>' +
                    '<div class="episode-list-container" id="season-episodes-' + safeTmdbId + '-' + (parseInt(season.season_number, 10) || 0) + '">' +
                    '<div style="padding:0.75rem 1.25rem; color:var(--text-sub); font-size:0.82rem;">Loading episodes...</div>' +
                    '</div>' +
                    '</div>';
          });
        }
      }

      if (typeStr === 'movie') {
        var directorText = (tmdbData && tmdbData.credits && tmdbData.credits.directors && tmdbData.credits.directors.length) ? tmdbData.credits.directors.join(', ') : '';
        if (!directorText) {
          var sheetDirector = item.director || rowSrc.director;
          if (sheetDirector && !/^(n\/a|tbc)$/i.test(String(sheetDirector).trim())) directorText = String(sheetDirector);
        }
        if (directorText) {
          html += '<div class="section-title" style="margin-top:1rem;">Director</div>';
          html += '<div class="detail-director">' + escapeHtml(directorText) + '</div>';
        }
      }

      if (tmdbData && tmdbData.credits && tmdbData.credits.cast && tmdbData.credits.cast.length > 0) {
        html += '<div class="section-title" style="margin-top:1rem;">Cast</div>';
        html += '<div class="cast-scroll-row">';
        tmdbData.credits.cast.slice(0, 15).forEach(function(actor) {
          var actorPhoto = tmdbImgPath(actor.profile_path) ? 'https://image.tmdb.org/t/p/w185' + tmdbImgPath(actor.profile_path) : 'data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22100%22%20height%3D%22140%22%3E%3Crect%20width%3D%22100%25%22%20height%3D%22100%25%22%20fill%3D%22%23242426%22%2F%3E%3C/svg%3E';
          html += '<div class="cast-card">' +
                  '<img class="cast-photo" src="' + actorPhoto + '" loading="lazy" alt="">' +
                  '<div class="cast-name">' + escapeHtml(actor.name) + '</div>' +
                  '<div class="cast-character">' + escapeHtml(actor.character || '') + '</div>' +
                  '</div>';
        });
        html += '</div>';
      }

      body.innerHTML = html;
    }

    function episodeKey(season, episode) {
      return 'S' + parseInt(season, 10) + 'E' + parseInt(episode, 10);
    }

    /* Episodes of this show as they exist in the spreadsheet, keyed by season/episode number */
    function getLocalEpisodeMap(item) {
      var map = {};
      if (!item) return map;
      var tid = String(item.tmdbId || '');
      var t = String(item.title || '').toLowerCase();
      var block = parseTVShowBlocks(rawData.tvShows).find(function(b) {
        return (tid && b.show.tmdbId === tid) || b.show.title.toLowerCase() === t;
      });
      if (!block) return map;
      block.episodes.forEach(function(ep) {
        var m = String(ep.item.title || '').match(/S(\d+)E(\d+)/i);
        if (m) map[episodeKey(m[1], m[2])] = ep;
      });
      return map;
    }

    function toggleSeasonAccordion(headerElem, tmdbId, seasonNum) {
      const container = document.getElementById('season-episodes-' + tmdbId + '-' + seasonNum);
      if (!container) return;
      if (container.style.display === 'block') {
        container.style.display = 'none';
        return;
      }
      container.style.display = 'block';

      // Fetch season episodes (through the backend) if not already loaded
      if (container.dataset.loaded === 'true') return;

      GAS.run
        .withSuccessHandler(function(seasonData) {
          container.dataset.loaded = 'true';
          if (!seasonData || !seasonData.episodes || seasonData.episodes.length === 0) {
            container.innerHTML = '<div style="padding:0.75rem 1.25rem; color:var(--text-sub);">No episodes found.</div>';
            return;
          }

          var localEps = getLocalEpisodeMap(currentDetailItem);

          let epHtml = '';
          seasonData.episodes.forEach(ep => {
            const epTagNum = 'S' + String(seasonNum).padStart(2,'0') + 'E' + String(ep.episode_number).padStart(2,'0');
            var local = localEps[episodeKey(seasonNum, ep.episode_number)];

            var tickHtml = '';
            if (local) {
              if (local.isAbandoned) {                  // abandoned: the red X (tap to resume the show)
                tickHtml = resumeButtonHtml(local.item.sheetName || 'TV shows', local.item.rowIndex, currentDetailItem.title);
              } else {
                tickHtml = (local.isWatched ? '' : abandonButtonHtml(local.item.sheetName || 'TV shows', local.item.rowIndex, currentDetailItem.title)) +
                  '<button class="tick-action-btn" data-act="toggleEpisodeTick" data-row="' + (parseInt(local.item.rowIndex, 10) || 0) + '" data-sheet="' + escapeHtml(local.item.sheetName || 'TV shows') + '" data-watched="' + (local.isWatched ? '1' : '0') + '">' +
                  (local.isWatched ? greenCheckSvg : greyCircleCheckSvg) + '</button>';
              }
            }

            epHtml += '<div class="episode-row" style="gap:0.75rem;">' +
              '<div style="flex:1; min-width:0;">' +
              '<div style="font-weight:600; font-size:0.9rem; color:#fff;">' + escapeHtml(ep.name) + '</div>' +
              '<div style="font-size:0.78rem; color:var(--text-sub);">' + epTagNum + ' \u00b7 ' + escapeHtml(isoToDMYShort(ep.air_date) || 'TBC') + '</div>' +
              '</div>' +
              tickHtml +
              '</div>';
          });
          container.innerHTML = epHtml;
        })
        .withFailureHandler(function() {
          container.innerHTML = '<div style="padding:0.75rem 1.25rem; color:var(--text-sub);">Failed to load episodes.</div>';
        })
        .apiTmdbSeason(tmdbId, seasonNum);
    }

    function toggleEpisodeTick(event, btn) {
      event.stopPropagation();
      if (btn.dataset.busy === '1') return;

      var row = parseInt(btn.dataset.row, 10);
      var wasWatched = btn.dataset.watched === '1';
      var newWatched = !wasWatched;

      function setState(watched) {
        btn.dataset.watched = watched ? '1' : '0';
        btn.innerHTML = watched ? greenCheckSvg : greyCircleCheckSvg;
      }

      btn.dataset.busy = '1';
      setState(newWatched);
      btn.classList.add('animating-tick');
      setTimeout(function() { btn.classList.remove('animating-tick'); }, 160);

      GAS.run
        .withSuccessHandler(function(res) {
          btn.dataset.busy = '0';
          if (!res || !res.success) {
            setState(wasWatched);
            showToast((res && res.message) || 'Could not update episode');
            return;
          }
        })
        .withFailureHandler(function(err) {
          btn.dataset.busy = '0';
          setState(wasWatched);
          showToast('Could not update episode');
        })
        .apiMarkWatched({
          sheetName: btn.dataset.sheet,
          rowIndices: [row],
          isWatched: newWatched,
          dateWatched: newWatched ? new Date().toLocaleDateString('en-GB') : ''
        });
      renderCurrentCategoryView();   // lists behind the card show the change at once
    }

    /* A title that has just been added to the library must not stay on the recommendation list. */
    function removeRecommendationLocally(typeStr, tmdbId) {
      var listName = (typeStr === 'movie') ? 'movieRecommendations' : 'tvRecommendations';
      var id = String(tmdbId === null || tmdbId === undefined ? '' : tmdbId).replace(/\D/g, '');
      if (!id) return;
      rawData[listName] = (rawData[listName] || []).filter(function(r) { return String(r.tmdbId || '').replace(/\D/g, '') !== id; });
      recentRecRemovals.push({ list: listName, id: id, t: Date.now() });     // fresh data that still lists it (until the server catches up) is filtered too
      saveSnapshotSoon();
    }

    function handleAddToList(typeStr, tmdbId) {
      var title = currentDetailItem ? currentDetailItem.title : 'Item';
      showAddPopup('loading', title, typeStr);
      GAS.run
        .withSuccessHandler(res => {
          if (res && res.success) {
            closeMediaDetail();
            closeAddModal();
            removeRecommendationLocally(typeStr, tmdbId);
            renderCurrentCategoryView();
            showAddPopup('success', title, typeStr);
            refreshDataQuietly();
          } else {
            showAddPopup('error', title, typeStr, res && res.message);
          }
        })
        .withFailureHandler(err => {
          showAddPopup('error', title, typeStr, err && err.message);
        })
        .apiAddMedia(tmdbId, typeStr);
    }

    function handleRemoveFromList(typeStr, tmdbId, title) {
      if (!confirm('Remove "' + title + '" from your list?')) return;
      showToast('Removing...');
      const sheetName = typeStr === 'movie' ? 'Movies' : 'TV shows';
      GAS.run.withSuccessHandler(res => {
        showToast(res.message);
        GAS.run.withSuccessHandler(data => {
          rawData = data;
          renderCurrentCategoryView();
          closeMediaDetail();
        }).getWebAppData();
      }).apiRemoveMedia({ sheetName: sheetName, tmdbId: tmdbId, title: title });
    }

    function toggleMovieWatchedDirect(typeStr, rowIndex, isWatched, btn) {
      if (!rowIndex) return;
      var newWatched = !isWatched;

      // same animation as the tick on a list item: pulse, then settle on green (or back to grey)
      if (btn) {
        btn.classList.add('animating-tick');
        btn.innerHTML = newWatched ? greenCheckSvg : greyCircleCheckSvg;
        btn.setAttribute('data-c', newWatched ? 'true' : 'false');
        setTimeout(function() { btn.classList.remove('animating-tick'); }, 160);
      }

      GAS.run
        .withSuccessHandler(function(res) {
          if (res && res.success === false) showToast(res.message || 'Could not update');   // only a refusal needs a message
        })
        .withFailureHandler(function() {
          if (btn) {
            btn.innerHTML = isWatched ? greenCheckSvg : greyCircleCheckSvg;
            btn.setAttribute('data-c', isWatched ? 'true' : 'false');
          }
          showToast('Could not update status');
        })
        .apiMarkWatched({ sheetName: 'Movies', rowIndices: [rowIndex], isWatched: newWatched, dateWatched: newWatched ? new Date().toLocaleDateString('en-GB') : '' });
      renderCurrentCategoryView();            // the list behind the card reflects the change at once
    }

    /* The TV show's rows in your spreadsheet: show header, season headers and episodes (null if it is not in the sheet) */
    function getLocalShowStructure(item) {
      if (!item || !rawData || !rawData.tvShows) return null;
      var tid = String(item.tmdbId || '');
      var t = String(item.title || '').trim().toLowerCase();
      var out = { sheetName: 'TV shows', seasons: {}, showRow: 0, abandoned: false, firstOpenRow: 0 };
      var inShow = false, found = false, curSeason = 0;
      rawData.tvShows.forEach(function(row) {
        var title = String(row.title || '').trim();
        var kind = rowKind(title);
        if (kind === 'show') {
          inShow = (tid && String(row.tmdbId || '') === tid) || title.toLowerCase() === t;
          if (inShow) { found = true; out.sheetName = row.sheetName || out.sheetName; out.showRow = row.rowIndex; out.abandoned = isAbandonedStatus(row.status); }
          curSeason = 0;
          return;
        }
        if (!inShow) return;
        if (kind === 'season') {
          var m = title.match(/^Season\s+(\d+)/i);
          curSeason = m ? parseInt(m[1], 10) : 0;
          if (curSeason) { out.seasons[curSeason] = out.seasons[curSeason] || { num: curSeason, headerRow: 0, episodes: [], abandoned: false }; out.seasons[curSeason].headerRow = row.rowIndex; out.seasons[curSeason].abandoned = isAbandonedStatus(row.status); }
        } else if (kind === 'episode') {
          var em = title.match(/^S(\d+)E(\d+)/i);
          var sn = em ? parseInt(em[1], 10) : curSeason;
          var s = out.seasons[sn] || (out.seasons[sn] = { num: sn, headerRow: 0, episodes: [], abandoned: false });
          var epWatched = calIsTrue(row.status), epAbandoned = isAbandonedStatus(row.status);
          s.episodes.push({ row: row.rowIndex, watched: epWatched, abandoned: epAbandoned });
          if (!out.firstOpenRow && !epWatched && !epAbandoned) out.firstOpenRow = row.rowIndex;
        }
      });
      return found ? out : null;
    }

    function seasonTickHtml(struct, seasonNumber) {
      var n = parseInt(seasonNumber, 10);
      var s = struct && struct.seasons[n];
      if (!s || !s.episodes.length) return '';
      if (s.abandoned) return resumeButtonHtml(struct.sheetName || 'TV shows', s.headerRow || s.episodes[0].row, currentDetailItem ? currentDetailItem.title : '', 'season-tick is-abandoned');
      var active = s.episodes.filter(function(e) { return !e.abandoned; });
      var all = active.length > 0 && active.every(function(e) { return e.watched; });
      return '<button class="season-tick" data-act="seasonTick" data-a="' + n + '" data-c="' + (all ? 'true' : 'false') + '" aria-label="' +
        (all ? 'Season ' + n + ' watched - mark as unwatched' : 'Mark season ' + n + ' as watched') + '">' + (all ? greenCheckSvg : greyCircleCheckSvg) + '</button>';
    }

    /* keep the ticks inside an open media info card in step with the data (season ticks and the episode list) */
    function syncDetailTicks() {
      var overlay = document.getElementById('mediaDetailOverlay');
      if (!overlay || !currentDetailItem) return;
      var st = getLocalShowStructure(currentDetailItem);
      if (!st) return;
      Array.prototype.forEach.call(overlay.querySelectorAll('.season-tick'), function(btn) {
        if (btn.classList.contains('is-abandoned')) return;                  // the red X stays as it is
        var s = st.seasons[parseInt(btn.dataset.a, 10)];
        var active = s ? s.episodes.filter(function(e) { return !e.abandoned; }) : [];
        var all = !!(active.length && active.every(function(e) { return e.watched; }));
        btn.dataset.c = all ? 'true' : 'false';
        btn.innerHTML = all ? greenCheckSvg : greyCircleCheckSvg;
      });
      Array.prototype.forEach.call(overlay.querySelectorAll('[data-act="toggleEpisodeTick"]'), function(btn) {
        var row = parseInt(btn.dataset.row, 10);
        var it = rawData.tvShows.find(function(r) { return r.rowIndex === row; });
        if (!it) return;
        var w = calIsTrue(it.status);
        btn.dataset.watched = w ? '1' : '0';
        btn.innerHTML = w ? greenCheckSvg : greyCircleCheckSvg;
      });
    }

    var pendingWatch = null;

    function openWatchConfirm(pending, title, desc) {
      pendingWatch = pending;
      document.getElementById('confirmModalTitle').textContent = title;
      document.getElementById('confirmModalDesc').textContent = desc;
      var overlay = document.getElementById('confirmModal');
      springShow(overlay, overlay.querySelector('.action-sheet-card'), 'grid');
    }

    /* the red X: abandon (stop watching) a movie, or a TV show from a chosen episode - after a confirmation */
    function promptAbandon(sheetName, row, title) {
      var isMovie = /movie/i.test(String(sheetName));
      openWatchConfirm({ scope: 'abandon', sheetName: sheetName, rows: [row], title: title },
        'Abandon "' + title + '"?',
        isMovie ? 'It will be marked as abandoned with a red X and taken out of your Unwatched list. You can resume it at any time.'
                : 'This episode and every later episode you have not watched, their seasons and the show will be marked as abandoned with a red X. Episodes you have already watched keep their tick. You can resume the show at any time.');
    }

    function promptResume(sheetName, row, title) {
      var isMovie = /movie/i.test(String(sheetName));
      openWatchConfirm({ scope: 'resume', sheetName: sheetName, rows: [row], title: title },
        'Resume "' + title + '"?',
        isMovie ? 'It will go back to your Unwatched list.' : 'Everything marked as abandoned in this show goes back to unwatched.');
    }

    function runAbandon(p) {
      GAS.run
        .withSuccessHandler(function(res) { if (res && res.success === false) showToast(res.message || 'Could not update'); })
        .withFailureHandler(function(err) { showToast('Could not update: ' + ((err && err.message) || err)); })
        .apiAbandon({ sheetName: p.sheetName, rowIndices: [p.rows[0]], abandon: p.scope === 'abandon' });
      renderCurrentCategoryView();             // the app's own data is already updated
      var overlay = document.getElementById('mediaDetailOverlay');
      if (overlay && overlay.style.display !== 'none' && overlay.style.display !== '') closeMediaDetail();
    }

    /* the show's tick on the media info card */
    function promptBulkWatch() {
      var st = getLocalShowStructure(currentDetailItem);
      var eps = [];
      if (st) Object.keys(st.seasons).forEach(function(k) { st.seasons[k].episodes.forEach(function(e) { if (!e.abandoned) eps.push(e); }); });
      if (!eps.length) { showToast('No episodes found in spreadsheet for this show.'); return; }
      var nowWatched = !eps.every(function(e) { return e.watched; });
      openWatchConfirm({ scope: 'show', sheetName: st.sheetName, rows: eps.map(function(e) { return e.row; }), newWatched: nowWatched },
        'Mark all episodes?', 'Do you want to mark all episodes of this show as ' + (nowWatched ? 'watched' : 'unwatched') + '?');
    }

    /* a season's tick on the media info card */
    function promptSeasonWatch(n) {
      var st = getLocalShowStructure(currentDetailItem);
      var s = st && st.seasons[n];
      var open = s ? s.episodes.filter(function(e) { return !e.abandoned; }) : [];
      if (!s || !open.length) { showToast('No episodes found in spreadsheet for Season ' + n + '.'); return; }
      var nowWatched = !open.every(function(e) { return e.watched; });
      var rows = open.map(function(e) { return e.row; });
      if (s.headerRow && !s.abandoned) rows.push(s.headerRow);          // the season's own checkbox follows its episodes
      openWatchConfirm({ scope: 'season', seasonNum: n, sheetName: st.sheetName, rows: rows, newWatched: nowWatched },
        'Mark Season ' + n + '?', 'Do you want to mark all episodes of Season ' + n + ' as ' + (nowWatched ? 'watched' : 'unwatched') + '?');
    }

    function closeConfirmModal() {
      var overlay = document.getElementById('confirmModal');
      pendingWatch = null;
      springHide(overlay, overlay.querySelector('.action-sheet-card'));
    }

    function executeBulkWatch() {
      var p = pendingWatch;
      closeConfirmModal();
      if (p && (p.scope === 'abandon' || p.scope === 'resume')) { runAbandon(p); return; }
      if (!p || !p.rows.length) { showToast('Nothing to update.'); return; }
      GAS.run
        .withSuccessHandler(function(res) {
          if (res && res.success === false) showToast(res.message || 'Could not update');
        })
        .withFailureHandler(function(err) {
          showToast('Could not update: ' + ((err && err.message) || err));
          refreshDataQuietly();
        })
        .apiMarkWatched({ sheetName: p.sheetName, rowIndices: p.rows, isWatched: p.newWatched, dateWatched: p.newWatched ? todayDMYShort() : '' });

      syncDetailTicks();             // the change is already in the local data, so the ticks update at once
      renderCurrentCategoryView();
      if (p.scope === 'show') closeMediaDetail();       // a season update leaves the card open so you can carry on
    }



    /* ================================================================
       Offline support
       - watch-status changes made while offline (or when the network drops) are queued on the device
         and applied to the spreadsheet, in order, as soon as the connection is back
       - the last loaded library is kept on the device so the app can still open offline
       ================================================================ */
    var QUEUE_KEY = 'mt_pending_v1';
    var SNAPSHOT_KEY = 'mt_snapshot_v1';
    var QUEUEABLE = {
      apiAbandon: true, apiMarkWatched: true, apiEditWatchDate: true };
    var memQueue = [];
    var flushing = false;
    var flushTimer = null;

    function isNetworkError(err) {
      if (!err || err.unauthorized || err.config) return false;
      var msg = String(err.message || err);
      return err.name === 'TypeError' || /load failed|failed to fetch|network/i.test(msg);
    }

    function readQueue() {
      try { var q = JSON.parse(localStorage.getItem(QUEUE_KEY) || 'null'); if (Array.isArray(q)) return q; } catch (e) {}
      return memQueue;
    }
    function writeQueue(q) {
      memQueue = q;
      try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (e) {}
      updateSyncBanner();
    }

    function updateSyncBanner() {
      var b = document.getElementById('syncBanner');
      if (!b) return;
      var n = readQueue().length;
      var online = navigator.onLine;
      if (!online) {
        b.textContent = n ? 'Offline \u2013 ' + n + ' change' + (n === 1 ? '' : 's') + ' will sync when you are back online' : 'Offline \u2013 showing saved data';
        b.className = 'show';
      } else if (n) {
        b.textContent = 'Syncing ' + n + ' change' + (n === 1 ? '' : 's') + '\u2026';
        b.className = 'show syncing';
      } else {
        b.className = '';
      }
    }

    function localListFor(data, sheetName) {
      return /movie/i.test(String(sheetName)) ? data.movies : data.tvShows;
    }

    /* The row an update refers to: same key (tmdbId + label) if possible, otherwise the same row number */
    function findLocalItem(data, sheetName, row, key) {
      var list = localListFor(data, sheetName) || [];
      var i, it;
      if (key && key.label) {
        var want = String(key.label).trim().toLowerCase();
        for (i = 0; i < list.length; i++) {
          it = list[i];
          if (String(it.title || '').trim().toLowerCase() === want && (!key.tmdbId || String(it.tmdbId || '') === String(key.tmdbId))) return i;
        }
      }
      for (i = 0; i < list.length; i++) if (list[i].rowIndex === row) return i;
      return -1;
    }

    function rowKind(title) {
      var t = String(title || '').trim();
      if (/^Season\s+\d+/i.test(t)) return 'season';
      if (/^S\d+E\d+/i.test(t)) return 'episode';
      return t ? 'show' : 'blank';
    }

    function applyChangeTo(data, action, params) {
      if (action === 'apiAbandon') { applyAbandonLocally(data, params); return; }
      (params.rowIndices || []).forEach(function(row, n) {
        var key = params.keys ? params.keys[n] : null;
        var list = localListFor(data, params.sheetName) || [];
        var idx = findLocalItem(data, params.sheetName, row, key);
        if (idx < 0) return;

        var watched = (action === 'apiEditWatchDate') ? true : params.isWatched === true;
        var date = (action === 'apiEditWatchDate') ? (params.newDate || '') : (watched ? (params.dateWatched || '') : '');
        var item = list[idx];
        if (isAbandonedStatus(item.status)) return;          // an abandoned item is not touched by ticking (resume it first)
        item.status = watched ? 'TRUE' : 'FALSE';
        item.dateWatched = date;

        // ticking a show / season header ticks everything beneath it (as the spreadsheet does)
        if (!/movie/i.test(String(params.sheetName)) && action === 'apiMarkWatched') {
          var kind = rowKind(item.title);
          if (kind === 'show' || kind === 'season') {
            for (var j = idx + 1; j < list.length; j++) {
              var k2 = rowKind(list[j].title);
              if (k2 === 'show' || (kind === 'season' && k2 === 'season')) break;
              if (isAbandonedStatus(list[j].status)) continue;
              list[j].status = watched ? 'TRUE' : 'FALSE';
            }
          }
        }
      });
    }

    /* The same rules as the spreadsheet script, applied to the app's own data so the screen changes at once:
         movie     -> abandoned
         TV show   -> from the chosen episode, every later episode that is not watched, the season(s) they are in and the show title
         resume    -> everything abandoned in that show (or the movie) goes back to unwatched */
    function applyAbandonLocally(data, params) {
      var list = localListFor(data, params.sheetName) || [];
      var key = params.keys ? params.keys[0] : null;
      var idx = findLocalItem(data, params.sheetName, (params.rowIndices || [])[0], key);
      if (idx < 0) return;
      var abandon = params.abandon === true;

      if (/movie/i.test(String(params.sheetName))) {
        var mv = list[idx];
        if (abandon) { if (!calIsTrue(mv.status)) mv.status = 'ABANDONED'; }
        else if (isAbandonedStatus(mv.status)) mv.status = 'FALSE';
        return;
      }

      var start = idx;
      while (start > 0 && rowKind(list[start].title) !== 'show') start--;
      var end = start + 1;
      while (end < list.length && rowKind(list[end].title) !== 'show') end++;      // exclusive

      if (!abandon) {
        for (var r = start; r < end; r++) if (isAbandonedStatus(list[r].status)) list[r].status = 'FALSE';
        return;
      }

      var kindAt = rowKind(list[idx].title);
      var from = -1;
      if (kindAt === 'episode') {
        from = idx;
      } else {
        for (var j = idx; j < end; j++) {
          if (j > idx && kindAt === 'season' && rowKind(list[j].title) === 'season') break;
          if (rowKind(list[j].title) === 'episode' && !isDoneStatus(list[j].status)) { from = j; break; }
        }
      }
      if (from < 0 || calIsTrue(list[from].status)) return;

      var seasonIdx = -1;
      for (var k = start; k < end; k++) {
        var kk = rowKind(list[k].title);
        if (kk === 'season') seasonIdx = k;
        if (k >= from && kk === 'episode' && !calIsTrue(list[k].status)) {          // watched episodes keep their tick
          list[k].status = 'ABANDONED';
          if (seasonIdx >= 0) list[seasonIdx].status = 'ABANDONED';
        }
      }
      list[start].status = 'ABANDONED';
    }

    function applyPendingToData(data) {
      readQueue().forEach(function(e) { applyChangeTo(data, e.action, e.params); });
    }

    function buildKeys(params) {
      var list = localListFor(rawData, params.sheetName) || [];
      return (params.rowIndices || []).map(function(row) {
        var it = null;
        for (var i = 0; i < list.length; i++) if (list[i].rowIndex === row) { it = list[i]; break; }
        return it ? { tmdbId: String(it.tmdbId || ''), label: String(it.title || '') } : null;
      });
    }

    function queueableCall(name, args, onOk, onFail) {
      var params = JSON.parse(JSON.stringify(args[0] || {}));
      params.keys = buildKeys(params);
      applyChangeTo(rawData, name, params);        // screens show the change straight away
      var recent = rememberRecentChange(name, params);
      saveSnapshotSoon();

      var entry = { id: Date.now() + '-' + Math.random().toString(36).slice(2, 8), action: name, params: params };
      var q = readQueue();

      function queueIt(msg) {
        q = readQueue(); q.push(entry); writeQueue(q);
        setTimeout(function() { onOk({ success: true, queued: true, message: msg }); }, 0);
      }

      if (!navigator.onLine) { queueIt('Saved offline \u2013 will sync when you are back online'); return; }
      if (q.length) { queueIt('Saving\u2026'); flushQueueSoon(); return; }   // keep updates in order

      gasCall(name, [params]).then(
        function(res) {
          if (res && res.success === false) { forgetRecentChange(recent); refreshDataQuietly(); }   // server refused: show the real state again
          onOk(res);
        },
        function(err) {
          if (err && err.unauthorized) { clearAccessCode(); showLogin('Sign in again to continue.'); onFail(err); return; }
          if (isNetworkError(err)) { queueIt('Saved offline \u2013 will sync when you are back online'); return; }
          forgetRecentChange(recent);
          refreshDataQuietly();
          onFail(err);
        }
      );
    }

    function flushQueueSoon() {
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flushQueue, 300);
    }

    function flushQueue() {
      if (flushing || !navigator.onLine || !getAccessCode()) { updateSyncBanner(); return; }
      if (!readQueue().length) { updateSyncBanner(); return; }
      flushing = true;
      var skipped = 0;
      updateSyncBanner();

      (function next() {
        var q = readQueue();
        if (!q.length) {
          flushing = false;
          updateSyncBanner();
          showToast(skipped ? 'Synced \u2013 ' + skipped + ' change' + (skipped === 1 ? '' : 's') + ' could not be applied (the item may have been removed)' : 'Offline changes synced');
          refreshDataQuietly();
          return;
        }
        var e = q[0];
        gasCall(e.action, [e.params]).then(
          function(res) {
            if (res && res.success === false) skipped++;
            var cur = readQueue(); cur.shift(); writeQueue(cur);
            next();
          },
          function(err) {
            if (err && err.unauthorized) { flushing = false; clearAccessCode(); showLogin('Sign in again to sync your changes.'); return; }
            if (isNetworkError(err)) { flushing = false; updateSyncBanner(); return; }   // try again when back online
            var cur = readQueue(); cur.shift(); writeQueue(cur);                          // server rejected it: drop it
            skipped++;
            next();
          }
        );
      })();
    }

    function buildSnapshotObject(slim) {
      function strip(list) {
        if (!slim) return list;
        return list.map(function(r) { var c = {}; for (var k in r) { if (k !== 'synopsis') c[k] = r[k]; } return c; });
      }
      return {
        movies: strip(rawData.movies), tvShows: strip(rawData.tvShows),
        movieRecommendations: strip(rawData.movieRecommendations || []), tvRecommendations: strip(rawData.tvRecommendations || []),
        settings: appSettings
      };
    }

    var snapshotTimer = null;
    function saveSnapshot() {
      try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(buildSnapshotObject(false))); return; } catch (e) { /* storage full? try a slimmer copy */ }
      try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(buildSnapshotObject(true))); } catch (e2) {}
    }
    function saveSnapshotSoon() {
      clearTimeout(snapshotTimer);
      snapshotTimer = setTimeout(saveSnapshot, 1500);
    }
    function snapshotSignature() {
      try { return JSON.stringify(buildSnapshotObject(false)); } catch (e) { return ''; }
    }

    function loadSnapshot() {
      try {
        var s = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || 'null');
        if (!s || !Array.isArray(s.movies) || !Array.isArray(s.tvShows)) return false;
        rawData = {
          movies: s.movies, tvShows: s.tvShows,
          movieRecommendations: s.movieRecommendations || [], tvRecommendations: s.tvRecommendations || []
        };
        applyPendingToData(rawData);
        if (s.settings && s.settings.resumeWeeks) appSettings.resumeWeeks = s.settings.resumeWeeks;
        if (s.settings) { var smr = clampMinRating(s.settings.minImdbRating); if (smr !== null) appSettings.minImdbRating = smr; var scs = clampSoonWeeks(s.settings.comingSoonWeeks); if (scs !== null) appSettings.comingSoonWeeks = scs; }
        return true;
      } catch (e) { return false; }
    }

    function clearSnapshot() {
      try { localStorage.removeItem(SNAPSHOT_KEY); localStorage.removeItem('mt_details_v1'); } catch (e) {}
      detailsStore = {};
    }

    window.addEventListener('online', function() { updateSyncBanner(); flushQueueSoon(); });
    window.addEventListener('offline', updateSyncBanner);
    document.addEventListener('visibilitychange', function() {
      if (document.hidden) return;
      flushQueueSoon();
      if (Date.now() - lastBackgroundRefresh > 120000) refreshInBackground();   // back after a while: update quietly
    });
    window.addEventListener('pageshow', function(e) {
      if (e.persisted && Date.now() - lastBackgroundRefresh > 120000) refreshInBackground();
    });
    setInterval(function() { if (readQueue().length) flushQueueSoon(); }, 30000);

    /* ================================================================
       Calendar: TV episodes by air date and movies by release date
       Month / week grids fill the window and re-fit whenever it is resized.
       ================================================================ */
    var calState = { view: 'week', anchor: new Date(), showTv: true, showMovies: true, showWatched: true, showUnwatched: true, selected: '' };
    var CAL_DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    var CAL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var calCellItems = {};      // 'yyyy-mm-dd' -> entries (used when fitting boxes into their date box)
    var calResizeTimer = null;

    function isDesktopBrowser() {
      try { if (window.matchMedia) return window.matchMedia('(hover: hover) and (pointer: fine)').matches; } catch (e) {}
      return window.innerWidth > 768;
    }

    function calDay0(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
    function calAddDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
    function calMonday(d) { var x = calDay0(d); return calAddDays(x, -((x.getDay() + 6) % 7)); }
    function calKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
    function calFromKey(k) { var m = String(k).match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }
    function calParse(s) {
      var m = String(s || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null;
    }
    function calIsTrue(v) { return v === true || v === 'TRUE'; }

    function buildCalendarIndex(search) {
      var byDay = {};
      function add(e) {
        if (!e.date) return;
        if (e.abandoned) return;                 // stopped watching: it no longer belongs on the calendar
        if (e.watched ? !calState.showWatched : !calState.showUnwatched) return;
        if (search && e.hay.indexOf(search) === -1) return;
        var k = calKey(e.date);
        (byDay[k] = byDay[k] || []).push(e);
      }
      if (calState.showMovies) {
        rawData.movies.forEach(function(m) {
          add({ kind: 'movie', date: calParse(m.date), label: m.title, watched: calIsTrue(m.status), abandoned: isAbandonedStatus(m.status), item: m, show: m,
                hay: ((m.title || '') + ' ' + (m.genre || '')).toLowerCase() });
        });
      }
      if (calState.showTv) {
        parseTVShowBlocks(rawData.tvShows).forEach(function(b) {
          b.episodes.forEach(function(ep) {
            add({ kind: 'tv', date: calParse(ep.item.date), label: b.show.title + ' ' + String(ep.item.title || '').trim(),
                  watched: !!ep.isWatched, abandoned: !!ep.isAbandoned || isAbandonedStatus(b.show.status), item: ep.item, show: b.show,
                  hay: ((b.show.title || '') + ' ' + (b.show.genre || '')).toLowerCase() });
          });
        });
      }
      Object.keys(byDay).forEach(function(k) {
        byDay[k].sort(function(a, b) { return a.kind === b.kind ? compareTitles(a.label, b.label) : (a.kind === 'tv' ? -1 : 1); });
      });
      return byDay;
    }

    /* A "group" is one box: a single item, or several episodes of one show on the same day (shown as xN). */
    function calGroupItems(entries) {
      var out = [], idx = {};
      entries.forEach(function(e) {
        if (e.kind !== 'tv') { out.push({ entries: [e] }); return; }
        var k = String(e.show.tmdbId || e.show.title);
        if (idx[k] === undefined) { idx[k] = out.length; out.push({ entries: [e] }); } else out[idx[k]].entries.push(e);
      });
      return out;
    }
    function calEntriesCount(groups) {
      return groups.reduce(function(n, g) { return n + g.entries.length; }, 0);
    }

    function calChipHtml(group) {
      var es = group.entries, first = es[0], n = es.length;
      var allWatched = es.every(function(e) { return e.watched; });
      var rows = es.map(function(e) { return parseInt(e.item.rowIndex, 10) || 0; }).filter(Boolean).join(',');
      var tick = '<button class="cal-tick" data-act="calTick" data-a="' + escapeHtml(first.item.sheetName) + '" data-b="' + rows +
        '" data-c="' + (allWatched ? 'true' : 'false') + '" aria-label="' + (allWatched ? 'Mark as unwatched' : 'Mark as watched') + '">' +
        (allWatched ? greenCheckSvg : greyCircleCheckSvg) + '</button>';
      var badge = n > 1 ? '<span class="cal-xn">x' + n + '</span>' : '';
      return '<div class="cal-item ' + (first.kind === 'tv' ? 'cal-tv' : 'cal-movie') + (allWatched ? ' cal-watched' : '') +
        '" data-act="calOpen" data-a="' + first.kind + '" data-b="' + escapeHtml(String(first.show.tmdbId || '')) + '" data-c="' + escapeHtml(first.show.title) + '">' +
        '<span class="cal-title">' + escapeHtml(first.label) + '</span>' + badge + tick + '</div>';
    }

    function calChipsHtml(entries) {
      return entries.map(function(e) { return calChipHtml({ entries: [e] }); }).join('');
    }

    function calTitle() {
      var a = calState.anchor;
      if (calState.view === 'year') return String(a.getFullYear());
      if (calState.view === 'month') return CAL_MONTHS[a.getMonth()] + ' ' + a.getFullYear();
      var s = calMonday(a), e = calAddDays(s, 6);
      var sm = CAL_MONTHS[s.getMonth()].substring(0, 3), em = CAL_MONTHS[e.getMonth()].substring(0, 3);
      return s.getDate() + (sm !== em ? ' ' + sm : '') + ' – ' + e.getDate() + ' ' + em + ' ' + e.getFullYear();
    }

    /* Date control: previous at the far left, next (and Today) at the far right, title centred above the grid. */
    function calHeaderHtml() {
      var clickable = calState.view !== 'year';
      return '<div class="cal-header">' +
        '<div class="cal-header-left"><button class="cal-nav-btn" data-act="calNav" data-a="-1" aria-label="Previous">‹</button></div>' +
        '<div class="cal-title-wrap' + (clickable ? '' : ' cal-static') + '"' + (clickable ? ' data-act="calTitle"' : '') + '>' +
          '<div class="cal-title-main">' + escapeHtml(calTitle()) + '</div>' +
          '<div class="cal-chevron">' + (clickable ? '⌃' : '') + '</div></div>' +
        '<div class="cal-header-right"><button class="cal-today-btn" data-act="calToday">Today</button>' +
          '<button class="cal-nav-btn" data-act="calNav" data-a="1" aria-label="Next">›</button></div>' +
        '</div>';
    }

    function calWeekHtml(byDay) {
      var start = calMonday(calState.anchor);
      var todayKey = calKey(new Date());
      var html = '<div class="cal-week">';
      for (var i = 0; i < 7; i++) {
        var d = calAddDays(start, i), k = calKey(d), items = byDay[k] || [];
        html += '<div class="cal-day cal-fit' + (k === todayKey ? ' cal-today' : '') + '" data-k="' + k + '">' +
          '<div class="cal-day-head"><span class="cal-dow">' + CAL_DOW[i] + '</span><span class="cal-dom">' + d.getDate() + '</span></div>' +
          '<div class="cal-cell-items">' + (items.length ? calChipsHtml(items) : '<div class="cal-empty">–</div>') + '</div></div>';
      }
      return html + '</div>';
    }

    function calMonthHtml(byDay) {
      var a = calState.anchor;
      var first = new Date(a.getFullYear(), a.getMonth(), 1);
      var last = new Date(a.getFullYear(), a.getMonth() + 1, 0);
      var gridStart = calMonday(first);
      var weeks = Math.ceil(((first.getDay() + 6) % 7 + last.getDate()) / 7);
      var todayKey = calKey(new Date());
      var html = '<div class="cal-month-head">' + CAL_DOW.map(function(n) { return '<div>' + n + '</div>'; }).join('') + '</div><div class="cal-month-grid">';
      for (var i = 0; i < weeks * 7; i++) {
        var d = calAddDays(gridStart, i), k = calKey(d), items = byDay[k] || [];
        html += '<div class="cal-cell cal-fit' + (d.getMonth() !== a.getMonth() ? ' cal-other' : '') + (k === todayKey ? ' cal-today' : '') + (k === calState.selected ? ' cal-selected' : '') +
          '" data-act="calDay" data-a="' + k + '" data-k="' + k + '"><div class="cal-cell-items">' + calChipsHtml(items) + '</div>' +
          '<div class="cal-cell-num">' + d.getDate() + '</div></div>';
      }
      html += '</div>';
      if (calState.selected && !isDesktopBrowser()) {   // on a phone the cells are tiny: the chosen day is listed below
        var sd = calFromKey(calState.selected), si = byDay[calState.selected] || [];
        if (sd) {
          html += '<div class="cal-selected-day"><div class="section-title">' + CAL_DOW[(sd.getDay() + 6) % 7] + ' ' + sd.getDate() + ' ' + CAL_MONTHS[sd.getMonth()] + '</div>' +
            (si.length ? calChipsHtml(si) : '<div class="cal-empty">Nothing on this day</div>') + '</div>';
        }
      }
      return html;
    }

    function calYearHtml(byDay) {
      var y = calState.anchor.getFullYear();
      var now = new Date();
      var todayKey = calKey(now);
      var html = '<div class="cal-year">';
      for (var m = 0; m < 12; m++) {
        var first = new Date(y, m, 1), days = new Date(y, m + 1, 0).getDate(), lead = (first.getDay() + 6) % 7;
        html += '<div class="cal-mini"><div class="cal-mini-title" data-act="calMonth" data-a="' + y + '-' + String(m + 1).padStart(2, '0') + '">' + CAL_MONTHS[m] + '</div><div class="cal-mini-grid">';
        ['M', 'T', 'W', 'T', 'F', 'S', 'S'].forEach(function(c) { html += '<div class="cal-mini-dow">' + c + '</div>'; });
        for (var b = 0; b < lead; b++) html += '<div class="cal-mini-day cal-blank"></div>';
        for (var d = 1; d <= days; d++) {
          var k = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0'), items = byDay[k] || [];
          var tvs = items.filter(function(e) { return e.kind === 'tv'; }), mv = items.filter(function(e) { return e.kind === 'movie'; });
          var dots = (tvs.length ? '<span class="cal-dot tv' + (tvs.every(function(e) { return e.watched; }) ? ' done' : '') + '"></span>' : '') +
                     (mv.length ? '<span class="cal-dot movie' + (mv.every(function(e) { return e.watched; }) ? ' done' : '') + '"></span>' : '');
          html += '<div class="cal-mini-day' + (k === todayKey ? ' cal-today' : '') + '" data-act="calDay" data-a="' + k + '">' + d + '<div class="cal-dots">' + dots + '</div></div>';
        }
        html += '</div></div>';
      }
      return html + '</div>';
    }

    /* Month / week grids use the window height (desktop); phone cells have a fixed size. */
    function calSizeGrid(container) {
      var gridEl = container.querySelector('.cal-month-grid') || container.querySelector('.cal-week');
      if (!gridEl) return;
      var isMonth = gridEl.classList.contains('cal-month-grid');
      var rowH = 0;
      if (!isDesktopBrowser()) {
        rowH = isMonth ? 92 : 0;
      } else {
        var rows = isMonth ? Math.max(1, Math.round(gridEl.children.length / 7)) : 1;
        var top = gridEl.getBoundingClientRect().top + (window.pageYOffset || 0);
        var avail = (window.innerHeight || 800) - top - 110;   // leave room for the bottom menu
        rowH = Math.max(isMonth ? 92 : 220, Math.floor(avail / rows));
      }
      if (rowH) container.style.setProperty('--cal-row-h', rowH + 'px');
      else container.style.removeProperty('--cal-row-h');
    }

    /* Put the items into their date box: if they do not fit, episodes of one show on a day become one box
       with an xN count; if that is still too much, the rest is summarised as "+N more". */
    function calFitUnit(unit, entries) {
      var box = unit.querySelector('.cal-cell-items');
      if (!box) return;
      var reserved = 0;
      Array.prototype.forEach.call(unit.children, function(c) {
        if (c === box) return;
        var pos = '';
        try { pos = window.getComputedStyle(c).position; } catch (e) {}
        if (pos !== 'absolute') reserved += c.offsetHeight || 0;
      });
      function overflows() { return box.offsetHeight > unit.clientHeight - reserved + 1; }

      box.innerHTML = calChipsHtml(entries);
      if (!overflows()) return;

      var grouped = calGroupItems(entries);
      if (grouped.length < entries.length) {
        box.innerHTML = grouped.map(calChipHtml).join('');
        if (!overflows()) return;
      }
      for (var k = grouped.length - 1; k >= 0; k--) {
        var shown = grouped.slice(0, k);
        box.innerHTML = shown.map(calChipHtml).join('') + '<div class="cal-more">+' + (entries.length - calEntriesCount(shown)) + ' more</div>';
        if (!overflows()) return;
      }
    }

    function calFitAll(container) {
      Array.prototype.forEach.call(container.querySelectorAll('.cal-fit'), function(unit) {
        var items = calCellItems[unit.getAttribute('data-k')] || [];
        if (items.length) calFitUnit(unit, items);
      });
    }

    function renderCalendarView(container, search) {
      container.className = 'calendar-view ' + (isDesktopBrowser() ? 'cal-desktop' : 'cal-touch');
      var byDay = buildCalendarIndex(search);
      calCellItems = byDay;
      var body = calState.view === 'week' ? calWeekHtml(byDay) : (calState.view === 'month' ? calMonthHtml(byDay) : calYearHtml(byDay));
      container.innerHTML = calHeaderHtml() + body;
      calSizeGrid(container);
      calFitAll(container);

      var sx = 0, sy = 0;
      container.ontouchstart = function(e) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; };
      container.ontouchend = function(e) {
        var t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
        if (Math.abs(dx) > 70 && Math.abs(dy) < 45) calNavigate(dx < 0 ? 1 : -1);   // swipe to move
      };
    }

    function calNavigate(dir) {
      var a = calState.anchor;
      if (calState.view === 'week') calState.anchor = calAddDays(a, 7 * dir);
      else if (calState.view === 'month') calState.anchor = new Date(a.getFullYear(), a.getMonth() + dir, 1);
      else calState.anchor = new Date(a.getFullYear() + dir, 0, 1);
      calState.selected = '';
      renderCurrentCategoryView();
    }

    /* Clicking the title zooms out: week -> its month, month -> its year */
    function calZoomOut() {
      var a = calState.anchor;
      if (calState.view === 'week') {
        var thu = calAddDays(calMonday(a), 3);              // the month most of the week belongs to
        calState.anchor = new Date(thu.getFullYear(), thu.getMonth(), 1);
        calState.view = 'month';
      } else if (calState.view === 'month') {
        calState.view = 'year';
      } else {
        return;
      }
      calState.selected = '';
      renderCurrentCategoryView();
    }

    function calendarPopoverHtml() {
      function row(act, a, label, sel) {
        return '<div class="popover-item ' + (sel ? 'selected' : '') + '" data-act="' + act + '" data-a="' + a + '"><span>' + label + '</span><div class="check-box-icon">✓</div></div>';
      }
      return '<div class="popover-section-label">View</div><div class="popover-menu-list">' +
        row('calView', 'week', 'Week', calState.view === 'week') + row('calView', 'month', 'Month', calState.view === 'month') +
        '</div><div class="popover-divider"></div><div class="popover-section-label">Show</div><div class="popover-menu-list">' +
        row('calToggle', 'showTv', 'TV shows', calState.showTv) + row('calToggle', 'showMovies', 'Movies', calState.showMovies) +
        '</div><div class="popover-divider"></div><div class="popover-section-label">Status</div><div class="popover-menu-list">' +
        row('calToggle', 'showWatched', 'Watched', calState.showWatched) + row('calToggle', 'showUnwatched', 'Unwatched', calState.showUnwatched) + '</div>';
    }

    /* One tick can cover several episodes (the xN box): everything watched -> mark all unwatched, otherwise mark all watched */
    function calTick(el) {
      var rows = String(el.dataset.b || '').split(',').map(function(r) { return parseInt(r, 10); }).filter(function(r) { return r > 0; });
      var sheet = el.dataset.a, was = el.dataset.c === 'true', now = !was;
      if (!rows.length) return;
      el.classList.add('animating-tick');
      el.innerHTML = now ? greenCheckSvg : greyCircleCheckSvg;
      GAS.run
        .withSuccessHandler(function(res) { if (res && res.success === false) showToast(res.message || 'Could not update'); })
        .withFailureHandler(function() { showToast('Could not update'); })
        .apiMarkWatched({ sheetName: sheet, rowIndices: rows, isWatched: now, dateWatched: now ? new Date().toLocaleDateString('en-GB') : '' });
      // the change is applied to the local data straight away; redraw once the pulse has played
      setTimeout(renderCurrentCategoryView, 220);
    }

    /* ================================================================
       Speed: show saved data at once, refresh quietly, saved media lookups
       ================================================================ */
    var recentChanges = [];        // taps made in the last couple of minutes: {action, params, t}
    var recentRecRemovals = [];    // recommendations taken off the list in the last couple of minutes: {list, id, t}
    var RECENT_MS = 120000;

    function pruneRecents() {
      var cutoff = Date.now() - RECENT_MS;
      recentChanges = recentChanges.filter(function(c) { return c.t > cutoff; });
      recentRecRemovals = recentRecRemovals.filter(function(c) { return c.t > cutoff; });
    }
    function rememberRecentChange(action, params) {
      pruneRecents();
      var c = { action: action, params: params, t: Date.now() };
      recentChanges.push(c);
      return c;
    }
    function forgetRecentChange(c) {
      var i = recentChanges.indexOf(c);
      if (i !== -1) recentChanges.splice(i, 1);
    }
    function applyRecentToData(data) {
      pruneRecents();
      recentChanges.forEach(function(c) { applyChangeTo(data, c.action, c.params); });
      recentRecRemovals.forEach(function(r) {
        data[r.list] = (data[r.list] || []).filter(function(x) { return String(x.tmdbId || '').replace(/\D/g, '') !== r.id; });
      });
    }

    function anyOverlayOpen() {
      return ['popoverOverlay', 'actionSheetOverlay', 'addModal', 'confirmModal', 'mediaDetailOverlay', 'addPopupOverlay'].some(function(id) {
        var el = document.getElementById(id);
        return !!el && el.style.display !== '' && el.style.display !== 'none';
      });
    }

    /* redraw, but not underneath a menu / card you are using: wait until it has been closed */
    function renderWhenIdle(tries) {
      tries = tries || 0;
      if (!anyOverlayOpen() || tries >= 8) { renderCurrentCategoryView(); return; }
      setTimeout(function() { renderWhenIdle(tries + 1); }, 1500);
    }

    var backgroundRefreshing = false, refreshQueued = false, lastBackgroundRefresh = 0, bgRefreshTimer = null;

    /* Get the latest library without any loading screen. The view is only redrawn if something actually changed. */
    function refreshInBackground() {
      if (!navigator.onLine || !getAccessCode()) return;
      if (backgroundRefreshing) { refreshQueued = true; return; }
      backgroundRefreshing = true;
      lastBackgroundRefresh = Date.now();
      var before = snapshotSignature();
      GAS.run
        .withSuccessHandler(function(data) {
          backgroundRefreshing = false;
          applyLoadedData(data);
          if (snapshotSignature() !== before) renderWhenIdle(0);
          syncDetailTicks();
          if (refreshQueued) { refreshQueued = false; refreshInBackground(); }
        })
        .withFailureHandler(function() { backgroundRefreshing = false; refreshQueued = false; })   // offline / slow: keep what is on screen
        .getWebAppData();
    }

    function scheduleBackgroundRefresh(delayMs) {
      clearTimeout(bgRefreshTimer);
      bgRefreshTimer = setTimeout(refreshInBackground, delayMs);
    }

    /* saved TMDB lookups (cast, trailer, seasons...): reopening a card is instant, and the lookup is refreshed quietly */
    var DETAILS_KEY = 'mt_details_v1';
    var DETAILS_FRESH_MS = 30 * 60 * 1000;
    var DETAILS_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
    var DETAILS_KEEP = 40;
    var detailsStore = {};
    var detailsSaveTimer = null;
    try { detailsStore = JSON.parse(localStorage.getItem(DETAILS_KEY) || '{}') || {}; } catch (e) { detailsStore = {}; }

    function getCachedDetails(typeStr, id) {
      var e = detailsStore[typeStr + '_' + id];
      return (e && e.d && Date.now() - e.t < DETAILS_MAX_AGE_MS) ? e : null;
    }
    function putCachedDetails(typeStr, id, d) {
      detailsStore[typeStr + '_' + id] = { t: Date.now(), d: d };
      var keys = Object.keys(detailsStore);
      if (keys.length > DETAILS_KEEP) {
        keys.sort(function(a, b) { return detailsStore[a].t - detailsStore[b].t; })
            .slice(0, keys.length - DETAILS_KEEP).forEach(function(k) { delete detailsStore[k]; });
      }
      clearTimeout(detailsSaveTimer);
      detailsSaveTimer = setTimeout(function() {
        try { localStorage.setItem(DETAILS_KEY, JSON.stringify(detailsStore)); } catch (e) {}
      }, 800);
    }

    /* the poster found for the list (kept on the device) can be shown the moment a card opens */
    function quickPosterUrl(typeStr, id, item) {
      var p = tmdbImgPath(item && item.poster);
      if (!p && id) { var e = posterStore[typeStr + '_' + id]; if (e && tmdbImgPath(e.p)) p = e.p; }
      return p ? 'https://image.tmdb.org/t/p/w500' + p : '';
    }

    /* swap the big picture only once the better one has loaded, so it never goes blank */
    function setHeroImage(hero, url) {
      if (!url || hero.dataset.src === url) return;
      hero.dataset.want = url;
      var img = new Image();
      img.onload = function() {
        if (hero.dataset.want !== url) return;
        hero.style.backgroundImage = "url('" + url + "')";
        hero.dataset.src = url;
      };
      img.src = url;
    }

    /* ================================================================
       Delegated click handling.
       Nothing in the markup contains inline JavaScript any more: elements
       carry data-act (+ data-a / data-b / data-c values, always HTML-escaped
       attribute text) and are routed here. The nearest data-act element
       wins and the click stops there (replaces the old stopPropagation calls).
       ================================================================ */
    function eventFor(el, ev) {
      return { currentTarget: el, target: ev.target, stopPropagation: function() {}, preventDefault: function() {} };
    }

    var ACTIONS = {
      noop: function() {},
      reloadPage: function() { location.reload(); },
      changeCode: function() { clearAccessCode(); document.getElementById('loading').style.display = 'none'; showLogin(''); },
      submitLogin: function() { submitLogin(); },
      lockDevice: function() { lockDevice(); },

      togglePopoverMenu: function() { togglePopoverMenu(); },
      closePopoverMenu: function() { closePopoverMenu(); },
      openAddModal: function() { openAddModal(); },
      closeAddModal: function() { closeAddModal(); },
      searchTMDB: function() { searchTMDB(); },
      closeActionSheet: function() { closeActionSheet(); },
      handleActionRewatched: function() { handleActionRewatched(); },
      handleActionEditDate: function() { handleActionEditDate(); },
      handleActionToggleWatched: function() { handleActionToggleWatched(); },
      hideAddPopup: function() { hideAddPopup(); },
      closeMediaDetail: function() { closeMediaDetail(); },
      executeBulkWatch: function() { executeBulkWatch(); },
      closeConfirmModal: function() { closeConfirmModal(); },
      promptBulkWatch: function() { promptBulkWatch(); },
      promptAbandon: function(el) { promptAbandon(el.dataset.a, parseInt(el.dataset.b, 10), el.dataset.d || ''); },
      promptResume: function(el) { promptResume(el.dataset.a, parseInt(el.dataset.b, 10), el.dataset.d || ''); },
      seasonTick: function(el) { promptSeasonWatch(parseInt(el.dataset.a, 10)); },
      refreshData: function() { refreshData(); },

      switchMainCategory: function(el) { switchMainCategory(el.dataset.a, el); },
      subMenu: function(el) { activeSubMenu = el.dataset.a; renderPopoverContent(); },
      setGenreFilter: function(el) { setGenreFilter(el.dataset.a); closeMenuAfterSelect(); },
      setViewMode: function(el) { setViewMode(el.dataset.a); closeMenuAfterSelect(); },
      toggleTvStatus: function(el) { toggleTvStatus(el.dataset.a); closeMenuAfterSelect(); },
      setMovieSort: function(el) { setMovieSort(el.dataset.a); closeMenuAfterSelect(); },
      toggleMovieStatus: function(el) { toggleMovieStatus(el.dataset.a); closeMenuAfterSelect(); },
      toggleExploreOption: function(el) { toggleExploreOption(el.dataset.a); closeMenuAfterSelect(); },
      changeMinRating: function(el) { changeMinRating(el.dataset.a); },
      changeComingSoonWeeks: function(el) { changeComingSoonWeeks(parseInt(el.dataset.a, 10)); },
      prepareExport: function() { prepareExport(); },
      saveExport: function() { saveExport(); },
      editMinRating: function() { editMinRating(); },
      changeResumeWeeks: function(el) { changeResumeWeeks(parseInt(el.dataset.a, 10)); },

      toggleWatchedDirectly: function(el, ev) {
        toggleWatchedDirectly(eventFor(el, ev), el.dataset.a, parseInt(el.dataset.b, 10), el.dataset.c === 'true');
      },
      handleRemoveFromList: function(el) { handleRemoveFromList(el.dataset.a, el.dataset.b, el.dataset.c); },
      handleAddToList: function(el) { handleAddToList(el.dataset.a, el.dataset.b); },
      toggleMovieWatchedDirect: function(el) {
        toggleMovieWatchedDirect(el.dataset.a, parseInt(el.dataset.b, 10), el.dataset.c === 'true', el);
      },
      recAction: function(el) { recAction(el.dataset.a, el.dataset.b, el.dataset.c, el); },

      calView: function(el) { calState.view = el.dataset.a; calState.selected = ''; renderCurrentCategoryView(); closeMenuAfterSelect(); },
      calToggle: function(el) { calState[el.dataset.a] = !calState[el.dataset.a]; renderCurrentCategoryView(); closeMenuAfterSelect(); },
      calNav: function(el) { calNavigate(parseInt(el.dataset.a, 10)); },
      calTitle: function() { calZoomOut(); },
      calToday: function() { calState.anchor = new Date(); calState.selected = ''; renderCurrentCategoryView(); },
      calDay: function(el) {
        var d = calFromKey(el.dataset.a);
        if (!d) return;
        var desktop = isDesktopBrowser();
        if (calState.view === 'year') {
          calState.view = 'month'; calState.anchor = d;
          calState.selected = desktop ? '' : el.dataset.a;
        } else if (!desktop) {
          calState.selected = (calState.selected === el.dataset.a) ? '' : el.dataset.a;   // phone: list the day under the grid
        } else {
          return;                                                                          // desktop: the date box already shows everything
        }
        renderCurrentCategoryView();
      },
      calMonth: function(el) {
        var m = String(el.dataset.a).match(/^(\d{4})-(\d{2})$/);
        if (!m) return;
        calState.anchor = new Date(+m[1], +m[2] - 1, 1); calState.view = 'month'; calState.selected = '';
        renderCurrentCategoryView();
      },
      calOpen: function(el) {
        openMediaDetail({ title: el.dataset.c, tmdbId: el.dataset.b, type: el.dataset.a, date: '', synopsis: '' });
      },
      calTick: function(el) { calTick(el); },
      toggleSeasonAccordion: function(el) { toggleSeasonAccordion(el, el.dataset.a, parseInt(el.dataset.b, 10)); },
      toggleEpisodeTick: function(el, ev) { toggleEpisodeTick(eventFor(el, ev), el); }
    };

    document.addEventListener('click', function(ev) {
      var el = (ev.target && ev.target.closest) ? ev.target.closest('[data-act]') : null;
      if (!el) return;
      var name = el.getAttribute('data-act');
      if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) return;
      ev.stopPropagation();
      ACTIONS[name](el, ev);
    }, true);

    document.getElementById('searchInput').addEventListener('input', onSearchInput);
    document.getElementById('loginInput').addEventListener('keydown', function(ev) {
      if (ev.key === 'Enter') submitLogin();
    });

    /* ---------- start-up ---------- */
    (function boot() {
      // An access code in the address bar would end up in browser history / sync, so it is never accepted from the URL
      // (and is wiped from it if someone pastes one there).
      if (/^#[A-Za-z0-9]{16,64}$/.test(location.hash || '')) {
        try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
      }
      if (getAccessCode()) {
        // Show the saved copy at once (no "Loading library..." wait) and bring it up to date quietly in the background.
        if (loadSnapshot()) { showLibrary(); refreshInBackground(); }
        else startLoad();
      } else {
        showLogin('');
      }
      updateSyncBanner();
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('sw.js').catch(function() {});
      }
    })();
