/*
 * DHCP管理パネル: UI（描画 / ダイアログ / ルーター通信）
 * 純粋ロジックは core.js、辞書は i18n.js、OUIデータは oui-data.js。
 * 読み込み順: i18n.js -> oui-data.js -> core.js -> app.js
 */
"use strict";
(function () {
  var P = window.DhcpPanel;
  var t = P.t;
  var params = new URLSearchParams(window.location.search);
  var MOCK_MODE = params.get("mock") === "1";

  var state = {
    config: null,       // parseConfig 結果
    statusScopes: [],
    leases: [],
    arp: [],
    fetchedAt: null,
    dirty: false,       // この画面で適用したが未saveの変更があるか
    loading: false,
    leaseSort: { key: "ip", direction: "asc" },
    editingBind: null,  // 編集中の既存バインド（追加時は null）
    editingScope: null, // 編集中の既存スコープ（追加時は null）
    theme: "auto"       // auto / light / dark
  };

  function storageGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function storageSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) { /* 無視 */ }
  }
  function applyStaticStrings() {
    document.title = t("pageTitle");
    var meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute("content", t("metaDescription"));
    document.documentElement.lang = P.getLanguage();
    document.querySelectorAll("[data-i18n]").forEach(function (node) {
      node.textContent = t(node.getAttribute("data-i18n"));
    });
    var footer = document.querySelector("footer[data-i18n='footer']");
    if (footer && P.OUI_META && P.OUI_META.snapshot) {
      footer.textContent = t("footer") + t("footerOui", { date: P.OUI_META.snapshot });
    }
    document.querySelectorAll("[data-i18n-placeholder]").forEach(function (node) {
      node.setAttribute("placeholder", t(node.getAttribute("data-i18n-placeholder")));
    });
    document.querySelectorAll("[data-i18n-aria]").forEach(function (node) {
      node.setAttribute("aria-label", t(node.getAttribute("data-i18n-aria")));
    });
    $("lang-select").value = P.getLanguage();
    $("lang-select").setAttribute("aria-label", t("language"));
    $("theme-btn").setAttribute("aria-label", t("theme"));
    updateThemeButton();
    if (state.editingBind) $("bind-dialog-title").textContent = t("bindEditTitle");
    if (state.editingScope) $("scope-dialog-title").textContent = t("scopeEditTitle");
  }
  function applyLanguage(lang, save) {
    P.setLanguage(lang);
    if (save) storageSet("dhcp-panel-lang", P.getLanguage());
    applyStaticStrings();
    setDirty(state.dirty);
    renderStatus();
    if (state.config) renderAll();
    if ($("bind-dialog").open) updateBindForm();
    if ($("scope-dialog").open) updateScopeForm();
  }
  function updateThemeButton() {
    $("theme-btn").textContent =
      state.theme === "light" ? t("themeLight") :
      state.theme === "dark" ? t("themeDark") : t("themeAuto");
  }
  function applyTheme(mode, save) {
    state.theme = ["light", "dark"].indexOf(mode) !== -1 ? mode : "auto";
    if (state.theme === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", state.theme);
    if (save) storageSet("dhcp-panel-theme", state.theme);
    updateThemeButton();
  }

  function $(id) { return document.getElementById(id); }
  function el(tag, text, className) {
    var node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (className) node.className = className;
    return node;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function showAlert(kind, message) {
    var box = $("alert");
    box.className = "alert " + kind;
    box.textContent = message;
    box.hidden = !message;
  }
  function setDirty(dirty) {
    state.dirty = dirty;
    var badge = $("dirty-badge");
    badge.textContent = dirty ? t("dirtyYes") : t("dirtyNone");
    badge.className = "badge " + (dirty ? "dirty" : "clean");
  }
  function setLoading(loading) {
    state.loading = loading;
    ["refresh-btn", "save-btn", "add-bind-btn", "add-scope-btn"].forEach(function (id) {
      $(id).disabled = loading;
    });
  }

  /*
   * ルーターへコマンドを送る。
   * セッションID（custom_gui_lib.js の getSessionId()）に "#" を付けた行を
   * 先頭に置き、CRLF区切りで POST する。応答は Shift_JIS として読む。
   * "#" が無いと 506 CGI Permission Denied になる（実機確認済み）。
   */
  function execute(commands) {
    if (MOCK_MODE) {
      return Promise.reject(new Error(t("mockNoSend")));
    }
    if (typeof window.getSessionId !== "function") {
      return Promise.reject(new Error(t("errNoSessionId")));
    }
    var body = ["#" + window.getSessionId()].concat(commands).join("\r\n") + "\r\n";
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 20000) : null;
    return fetch("/custom/execute", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: body,
      credentials: "same-origin",
      signal: controller ? controller.signal : undefined,
    }).then(function (res) {
      if (timer) clearTimeout(timer);
      if (res.status === 401 || res.status === 403) {
        throw new Error(t("errAuth", { status: res.status }));
      }
      if (!res.ok) throw new Error(t("errHttp", { status: res.status }));
      return res.arrayBuffer();
    }).then(function (buf) {
      return new TextDecoder("shift_jis").decode(buf);
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      if (err && err.name === "AbortError") {
        throw new Error(t("errTimeout"));
      }
      throw err;
    });
  }

  function fetchAll() {
    if (MOCK_MODE) {
      return Promise.resolve({
        configText: P.MOCK.config,
        statusText: P.MOCK.status,
        arpText: P.MOCK.arp,
      });
    }
    // 応答の境界を保つため、コマンドごとに分けて送る
    return execute(["show config"]).then(function (configText) {
      return execute(["show status dhcp"]).then(function (statusText) {
        return execute(["show arp"]).then(function (arpText) {
          return { configText: configText, statusText: statusText, arpText: arpText };
        });
      });
    });
  }

  function applyFetched(data) {
    state.config = P.parseConfig(data.configText);
    var status = P.parseDhcpStatus(data.statusText);
    state.statusScopes = status.scopes;
    state.leases = status.leases;
    state.arp = P.parseArp(data.arpText);
    state.fetchedAt = new Date();
    renderAll();
  }

  function refresh(showMessage) {
    setLoading(true);
    return fetchAll().then(function (data) {
      applyFetched(data);
      if (showMessage) showAlert("success", t("fetchedOk", { time: state.fetchedAt.toLocaleString(P.getLanguage() === "ja" ? "ja-JP" : "en-US") }));
    }).catch(function (err) {
      showAlert("error", t("fetchFailed", { message: err.message }));
      throw err;
    }).finally(function () { setLoading(false); });
  }

  function useClientId() {
    // 設定行が無い場合は既定（有効）とみなす。UI上でもその旨を表示する。
    if (!state.config || state.config.rfc2131.useClientId === null) return true;
    return state.config.rfc2131.useClientId;
  }

  function renderStatus() {
    var badge = $("mode-badge");
    if (MOCK_MODE) {
      badge.textContent = t("mockModeBadge");
      badge.className = "badge mock";
    } else {
      badge.textContent = t("routerConnected");
      badge.className = "badge";
    }
    $("fetched-at").textContent = state.fetchedAt
      ? t("fetchedAt", { time: state.fetchedAt.toLocaleString(P.getLanguage() === "ja" ? "ja-JP" : "en-US") })
      : t("notFetched");
    if (state.config) {
      var rfc = state.config.rfc2131;
      var rfcText = rfc.raw
        ? t("rfcInfo", { raw: rfc.raw, state: rfc.useClientId ? t("rfcEnabled") : t("rfcDisabled") })
        : t("rfcInfoMissing");
      $("service-info").textContent = t("serviceInfo", {
        service: state.config.service || t("serviceUnknown"),
        rfc: rfcText,
        form: useClientId() ? t("formEthernet") : t("formMacOnly"),
      });
    }
  }

  function renderSummary() {
    var box = $("summary-cards");
    clear(box);
    if (!state.config) return;
    var arpOnly = P.arpWithoutLease(state.arp, state.leases, state.config.binds);
    var items = [
      [t("summaryScopes"), state.config.scopes.length],
      [t("summaryLeases"), state.leases.length],
      [t("summaryBinds"), state.config.binds.length],
      [t("summaryArpOnly"), arpOnly.length],
    ];
    items.forEach(function (item) {
      var card = el("div", null, "card");
      card.appendChild(el("div", item[1], "num"));
      card.appendChild(el("div", item[0], "label"));
      box.appendChild(card);
    });
  }

  function buildTable(table, headers, rows, emptyMessage) {
    clear(table);
    var thead = el("thead");
    var headRow = el("tr");
    headers.forEach(function (h) {
      var th = el("th");
      if (h.sortKey) {
        var btn = el("button", h.label, "sort");
        btn.type = "button";
        var active = state.leaseSort.key === h.sortKey;
        btn.textContent = h.label + (active ? (state.leaseSort.direction === "asc" ? " ▲" : " ▼") : "");
        btn.setAttribute("aria-label", t("sortBy", { label: h.label }));
        btn.addEventListener("click", function () {
          if (state.leaseSort.key === h.sortKey) {
            state.leaseSort.direction = state.leaseSort.direction === "asc" ? "desc" : "asc";
          } else {
            state.leaseSort = { key: h.sortKey, direction: "asc" };
          }
          renderLeases();
        });
        th.appendChild(btn);
      } else {
        th.textContent = h.label;
      }
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);
    var tbody = el("tbody");
    if (rows.length === 0) {
      var tr = el("tr");
      var td = el("td", emptyMessage, "empty");
      td.colSpan = headers.length;
      tr.appendChild(td);
      tbody.appendChild(tr);
    } else {
      rows.forEach(function (row) {
        var cells = Array.isArray(row) ? row : row.cells;
        var tr = el("tr", null, Array.isArray(row) ? null : row.className);
        cells.forEach(function (cell) {
          var td = el("td", null, cell && cell.mono ? "mono" : null);
          if (cell instanceof Node) td.appendChild(cell);
          else if (cell && typeof cell === "object" && cell.node) td.appendChild(cell.node);
          else td.textContent = cell && cell.text !== undefined ? cell.text : String(cell == null ? "" : cell);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
    }
    table.appendChild(tbody);
  }
  function mono(text) { return { text: text, mono: true }; }
  function nodeCell(node) { return { node: node }; }

  function renderScopes() {
    if (!state.config) return;
    var statusById = {};
    state.statusScopes.forEach(function (s) { statusById[s.id] = s; });
    var rows = state.config.scopes.map(function (scope) {
      var st = statusById[scope.id];
      var exceptText = scope.excepts.length
        ? scope.excepts.map(function (r) { return r.start === r.end ? r.start : r.start + "–" + r.end; }).join(", ")
        : "—";
      var usage = st && st.total !== null
        ? t("usage", { used: st.used !== null ? st.used : "?", total: st.total, free: st.free !== null ? st.free : "?" })
        : "—";
      var optionsText = scope.options && scope.options.length
        ? scope.options.map(function (o) { return o.text; }).join("; ") : "—";
      var action = el("span");
      var editBtn = el("button", t("edit"), "small");
      editBtn.type = "button";
      editBtn.addEventListener("click", function () { openScopeDialog(scope); });
      var delBtn = el("button", t("delete"), "small danger");
      delBtn.type = "button";
      if (state.config.scopes.length <= 1) {
        delBtn.disabled = true;
        delBtn.title = t("scopeDeleteLastTitle");
      }
      delBtn.addEventListener("click", function () { confirmDeleteScope(scope); });
      action.appendChild(editBtn);
      action.appendChild(document.createTextNode(" "));
      action.appendChild(delBtn);
      return [
        String(scope.id),
        mono(scope.start && scope.end ? scope.start + "–" + scope.end : t("unknownRange")),
        mono(scope.netmask ? "/" + scope.netmask : "—"),
        mono(exceptText),
        mono(scope.gateway || "—"),
        scope.expire || "—",
        scope.maxexpire || "—",
        (scope.leaseType || t("defaultLeaseType")) + (scope.fallback ? "（fallback=" + scope.fallback + "）" : ""),
        mono(optionsText),
        usage,
        nodeCell(action),
      ];
    });
    buildTable($("scopes-table"),
      [t("colNumber"), t("colRange"), t("colMask"), t("colExcept"), t("colGateway"), "expire", "maxexpire", t("colLeaseType"), t("colOptions"), t("colUsage"), t("colAction")]
        .map(function (label) { return { label: label }; }),
      rows, t("emptyScopes"));
  }

  function bindForLease(lease) {
    if (!state.config) return null;
    var leaseKey = P.leaseIdentifierKey(lease);
    return state.config.binds.filter(function (b) {
      if (b.ip && b.ip === lease.ip) return true;
      return leaseKey && (b.identifierKey || P.identifierKeyOf(b)) === leaseKey;
    })[0] || null;
  }
  function scopeForIp(ip) {
    if (!state.config || !ip) return null;
    return state.config.scopes.filter(function (s) {
      return s.start && s.end && P.ipInRange(ip, s.start, s.end) && !P.isExcepted(s, ip);
    })[0] || null;
  }

  function leasePrefill(lease) {
    var scope = scopeForIp(lease.ip);
    var prefill = {
      scopeId: scope ? scope.id : (lease.scopeId || ""),
      ip: lease.ip,
      ipMode: "single",
    };
    if (lease.clientIdText) {
      prefill.idType = "text";
      prefill.textId = lease.clientIdText;
    } else if (lease.clientIdType !== null && lease.clientIdType !== undefined &&
        lease.clientIdType !== 1 && lease.clientIdBytes) {
      prefill.idType = "raw";
      prefill.rawHex = [lease.clientIdType.toString(16).padStart(2, "0")]
        .concat(lease.clientIdBytes).join(" ");
    } else if (lease.mac) {
      prefill.idType = useClientId() ? "ethernet" : "mac";
      prefill.mac = lease.mac;
    }
    return prefill;
  }

  function actionCell(mainNode) {
    var action = el("span", null, "row-actions");
    if (mainNode) action.appendChild(mainNode);
    return action;
  }

  function renderLeases() {
    var query = $("lease-search").value;
    var leases = P.sortLeases(P.filterLeases(state.leases, query),
      state.leaseSort.key, state.leaseSort.direction);
    var rows = leases.map(function (lease) {
      var bound = bindForLease(lease);
      var reserveBtn = null;
      if (lease.mac || lease.clientIdText || lease.clientIdBytes) {
        reserveBtn = el("button", bound ? t("editReserve") : t("reserve"), "small");
        reserveBtn.type = "button";
        reserveBtn.addEventListener("click", function () {
          if (bound && bound.editable) openBindDialog(bound, null);
          else openBindDialog(null, leasePrefill(lease));
        });
      }
      var action = actionCell(reserveBtn);
      return [
        mono(lease.ip),
        mono(lease.mac || lease.clientId || "—"),
        P.vendorLabel(lease.mac || "") || "—",
        lease.hostname || "—",
        lease.scopeId === null ? "—" : String(lease.scopeId),
        P.formatRemaining(lease.remainingSec),
        bound ? t("bound") : "—",
        nodeCell(action),
      ];
    });
    buildTable($("leases-table"), [
      { label: t("colIp"), sortKey: "ip" },
      { label: t("colMacClientId"), sortKey: "mac" },
      { label: t("colVendor") },
      { label: t("colHostname"), sortKey: "hostname" },
      { label: t("colScope"), sortKey: "scopeId" },
      { label: t("colRemaining"), sortKey: "remainingSec" },
      { label: t("colBind") },
      { label: t("colAction") },
    ], rows, query ? t("emptyLeasesSearch") : t("emptyLeases"));
  }

  function renderBinds() {
    if (!state.config) return;
    var query = $("bind-search").value.trim().toLowerCase();
    var leaseByIp = {};
    state.leases.forEach(function (l) { leaseByIp[l.ip] = l; });
    var arpByIp = {};
    state.arp.forEach(function (e) { arpByIp[e.ip] = e; });
    var binds = state.config.binds.filter(function (b) {
      if (!query) return true;
      return [b.ip, b.ipToken, b.mac, b.identifier, b.kind, String(b.scopeId),
        b.mac ? P.vendorForMac(b.mac) + " " + P.vendorLabel(b.mac) : "",
        b.oui ? P.vendorForMac(b.oui + ":00:00:00") + " " +
          P.vendorDisplayName(P.vendorForMac(b.oui + ":00:00:00")) : ""]
        .join(" ").toLowerCase().indexOf(query) !== -1;
    });
    var rows = binds.map(function (bind) {
      var status = "—";
      if (bind.ip && leaseByIp[bind.ip]) {
        status = leaseByIp[bind.ip].mac && bind.mac &&
          leaseByIp[bind.ip].mac === bind.mac
          ? t("statusLeaseSameMac") : t("statusLeaseOtherMac");
      } else if (bind.ip && arpByIp[bind.ip]) {
        status = t("statusArp");
      }
      var editBtn = null;
      if (bind.editable) {
        editBtn = el("button", t("edit"), "small");
        editBtn.type = "button";
        editBtn.addEventListener("click", function () { openBindDialog(bind, null); });
      }
      var action = actionCell(editBtn);
      if (!editBtn && !bind.ip) action.appendChild(el("span", "—", "muted"));
      var vendor = bind.mac ? P.vendorLabel(bind.mac)
        : bind.oui ? (P.vendorDisplayName(P.vendorForMac(bind.oui + ":00:00:00")) || t("vendorUnknown")) : "";
      return [
        String(bind.scopeId),
        mono(P.bindTargetOf(bind)),
        mono(bind.identifier),
        bind.kind,
        vendor || "—",
        status,
        nodeCell(action),
      ];
    });
    buildTable($("binds-table"),
      [t("colScope"), t("colIp"), t("colIdentifier"), t("colKind"), t("colVendor"),
       t("colStatus"), t("colAction")]
        .map(function (label) { return { label: label }; }),
      rows, query ? t("emptyBindsSearch") : t("emptyBinds"));
  }

  function renderMap() {
    var select = $("map-scope");
    if (!state.config) return;
    var previous = select.value;
    clear(select);
    state.config.scopes.forEach(function (scope) {
      var opt = el("option", scope.start
        ? t("scopeOptionLabel", { id: scope.id, start: scope.start, end: scope.end })
        : t("scopeOptionLabelNoRange", { id: scope.id }));
      opt.value = String(scope.id);
      select.appendChild(opt);
    });
    if (previous && state.config.scopes.some(function (s) { return String(s.id) === previous; })) {
      select.value = previous;
    }
    var scope = state.config.scopes.filter(function (s) {
      return String(s.id) === select.value;
    })[0] || state.config.scopes[0];
    var grid = $("map-grid");
    clear(grid);
    if (!scope) {
      $("map-note").textContent = t("mapNoScope");
      return;
    }
    var map = P.buildAddressMap(scope, state.leases, state.config.binds, state.arp);
    $("map-note").textContent = map.truncated
      ? t("mapTruncated", { id: scope.id, total: map.total, cap: map.cap })
      : t("mapAll", { id: scope.id, total: map.total });
    var stateLabels = {
      free: t("stateFree"), lease: t("stateLease"), bind: t("stateBind"),
      both: t("stateBoth"), arp: t("stateArp"), except: t("stateExcept"),
    };
    map.cells.forEach(function (cell) {
      var div = el("div", cell.ip.split(".").slice(-1)[0],
        "cell " + cell.state);
      var label = cell.ip + " / " + (stateLabels[cell.state] || cell.state) +
        (cell.hostname ? " / " + cell.hostname : "") +
        (cell.mac ? " / " + cell.mac : "") +
        (cell.vendor ? " / " + cell.vendor : "");
      div.title = label;
      div.setAttribute("aria-label", label);
      grid.appendChild(div);
    });
  }

  function renderArpOnly() {
    if (!state.config) return;
    var entries = P.arpWithoutLease(state.arp, state.leases, state.config.binds);
    var rows = entries.map(function (entry) {
      var mainNode = null;
      var scope = scopeForIp(entry.ip);
      if (scope && !entry.bound) {
        mainNode = el("button", t("reserve"), "small");
        mainNode.type = "button";
        mainNode.addEventListener("click", function () {
          openBindDialog(null, {
            scopeId: scope.id, ip: entry.ip, ipMode: "single",
            idType: useClientId() ? "ethernet" : "mac", mac: entry.mac,
          });
        });
      } else {
        mainNode = el("span",
          entry.bound ? t("bound") : t("scopeOutside"), "muted");
      }
      var action = actionCell(mainNode);
      return [
        mono(entry.ip),
        mono(entry.mac),
        entry.vendor || "—",
        entry.interfaceName || "—",
        entry.state || "—",
        entry.bound
          ? (entry.boundMac && entry.boundMac !== entry.mac
            ? t("boundOtherMac") : t("bound"))
          : "—",
        nodeCell(action),
      ];
    });
    buildTable($("arp-table"),
      [t("colIp"), t("colMac"), t("colVendor"), t("colInterface"), t("colStatus"),
       t("colBind"), t("colAction")]
        .map(function (label) { return { label: label }; }),
      rows, t("emptyArp"));
  }

  function renderAll() {
    renderStatus();
    renderSummary();
    renderScopes();
    renderMap();
    renderLeases();
    renderBinds();
    renderArpOnly();
  }

  // ---- 確認ダイアログ ----
  var confirmResolve = null;
  function confirmCommands(options) {
    return new Promise(function (resolve) {
      confirmResolve = resolve;
      $("confirm-title").textContent = options.title;
      $("confirm-message").textContent = options.message;
      var warnList = $("confirm-warnings");
      clear(warnList);
      (options.warnings || []).forEach(function (w) { warnList.appendChild(el("li", w)); });
      $("confirm-commands").textContent = options.commands.join("\n");
      $("confirm-note").textContent = MOCK_MODE
        ? t("confirmMockNote")
        : (options.note || t("confirmDefaultNote"));
      var okBtn = $("confirm-ok");
      okBtn.textContent = MOCK_MODE ? t("closeMock") : (options.okLabel || t("execute"));
      okBtn.className = options.danger ? "danger" : "primary";
      var requireField = $("confirm-require-field");
      var requireInput = $("confirm-require");
      if (options.requireText) {
        requireField.hidden = false;
        $("confirm-require-label").textContent = options.requireLabel ||
          t("requireTextLabel", { text: options.requireText });
        requireInput.value = "";
        okBtn.disabled = true;
        requireInput.oninput = function () {
          okBtn.disabled = requireInput.value.trim() !== options.requireText;
        };
      } else {
        requireField.hidden = true;
        requireInput.oninput = null;
        okBtn.disabled = false;
      }
      var dialog = $("confirm-dialog");
      if (typeof dialog.showModal === "function") dialog.showModal();
      else resolve(window.confirm(options.message + "\n\n" + options.commands.join("\n")));
    });
  }
  function closeConfirm(result, skipClose) {
    var dialog = $("confirm-dialog");
    if (!skipClose && dialog.open) dialog.close();
    if (confirmResolve) {
      var resolve = confirmResolve;
      confirmResolve = null;
      resolve(result);
    }
  }
  $("confirm-ok").addEventListener("click", function () { closeConfirm(true); });
  $("confirm-cancel").addEventListener("click", function () { closeConfirm(false); });
  // Escキー: ブラウザが閉じるので close() は呼ばず、結果だけ確定する
  $("confirm-dialog").addEventListener("cancel", function () { closeConfirm(false, true); });

  /*
   * 書き込み系コマンドの実行と照合。
   * verify: 再取得後の state を受け取り、成功なら true を返す関数。
   */
  function applyCommands(commands, verify, successMessage) {
    if (MOCK_MODE) {
      showAlert("info", t("mockNotSent", { commands: commands.join("\n") }));
      return Promise.resolve(false);
    }
    setLoading(true);
    return execute(commands).then(function (response) {
      var detected = P.detectCommandError(response);
      if (detected.hasError) {
        throw new Error(t("errRouterError", { lines: detected.errorLines.join("\n") }) +
          (detected.lines.length > detected.errorLines.length
            ? t("responseFull", { response: response.trim() }) : ""));
      }
      setDirty(true);
      return fetchAll().then(function (data) {
        applyFetched(data);
        if (verify && !verify(state)) {
          throw new Error(t("errVerifyFailed") +
            (response.trim() ? t("responseSection", { response: response.trim() }) : ""));
        }
        showAlert("success", successMessage + t("saveReminder"));
        return true;
      });
    }).catch(function (err) {
      showAlert("error", err.message);
      return false;
    }).finally(function () { setLoading(false); });
  }

  // ---- バインド追加/編集フォーム ----
  function fillScopeSelect(select, selectedId) {
    clear(select);
    (state.config ? state.config.scopes : []).forEach(function (scope) {
      var opt = el("option", scope.start
        ? t("scopeOptionLabel", { id: scope.id, start: scope.start, end: scope.end })
        : t("scopeOptionLabelNoRange", { id: scope.id }));
      opt.value = String(scope.id);
      select.appendChild(opt);
    });
    if (selectedId !== undefined && selectedId !== null && selectedId !== "") {
      select.value = String(selectedId);
    }
  }
  function currentFormValidation() {
    var idType = $("bind-type").value;
    var ipMode = idType === "oui" ? "range"
      : (idType !== "ipcp" && $("bind-noip").checked ? "any" : "single");
    return P.validateBindInput({
      scopeId: $("bind-scope").value,
      idType: idType,
      ipMode: ipMode,
      ip: $("bind-ip").value,
      ipEnd: $("bind-ip-end").value,
      mac: $("bind-mac").value,
      textId: $("bind-text").value,
      rawHex: $("bind-raw").value,
      oui: $("bind-oui").value,
    }, {
      scopes: state.config ? state.config.scopes : [],
      binds: state.config ? state.config.binds : [],
      leases: state.leases,
      editingKey: state.editingBind ? state.editingBind.key : null,
      useClientId: state.config ? useClientId() : undefined,
    });
  }
  function updateBindForm() {
    var idType = $("bind-type").value;
    var noIp = idType !== "ipcp" && idType !== "oui" && $("bind-noip").checked;
    $("bind-noip-field").hidden = idType === "ipcp" || idType === "oui";
    $("bind-ip-field").hidden = noIp;
    $("bind-ip-end-field").hidden = idType !== "oui";
    $("bind-mac-field").hidden = !(idType === "ethernet" || idType === "mac");
    $("bind-text-field").hidden = idType !== "text";
    $("bind-raw-field").hidden = idType !== "raw";
    $("bind-oui-field").hidden = idType !== "oui";
    $("bind-ipcp-hint").hidden = idType !== "ipcp";
    var scope = state.config && state.config.scopes.filter(function (s) {
      return String(s.id) === $("bind-scope").value;
    })[0];
    $("bind-ip-hint").textContent = scope && scope.start
      ? t("bindScopeRangeHint", {
          start: scope.start, end: scope.end,
          except: scope.excepts.length ? t("bindScopeRangeExcept") : "",
        })
      : "";
    var result = currentFormValidation();
    var errorList = $("bind-errors");
    var warnList = $("bind-warnings");
    clear(errorList);
    clear(warnList);
    var untouched = !$("bind-ip").value.trim() && !$("bind-mac").value.trim() &&
      !$("bind-text").value.trim() && !$("bind-raw").value.trim() &&
      !$("bind-oui").value.trim() && !$("bind-noip").checked;
    if (!untouched) {
      result.errors.forEach(function (e) { errorList.appendChild(el("li", e)); });
    }
    result.warnings.forEach(function (w) { warnList.appendChild(el("li", w)); });
    $("bind-ip").setAttribute("aria-invalid",
      String(!untouched && !noIp && !P.parseIPv4($("bind-ip").value.trim())));
    $("bind-mac").setAttribute("aria-invalid",
      String(!untouched && (idType === "ethernet" || idType === "mac") &&
        !P.normalizeMac($("bind-mac").value)));
    if (result.normalized && result.ok) {
      var commands = state.editingBind
        ? P.buildEditCommands(state.editingBind, result.normalized, useClientId())
        : [P.buildBindCommand(result.normalized, useClientId())];
      $("bind-preview").textContent = commands.join("\n");
    } else if (result.normalized) {
      $("bind-preview").textContent =
        P.buildBindCommand(result.normalized, useClientId());
    } else {
      $("bind-preview").textContent = t("previewWhenValid");
    }
    $("bind-apply").disabled = !result.ok;
    return result;
  }
  function openBindDialog(existingBind, prefill) {
    if (!state.config) {
      showAlert("error", t("errFetchFirst"));
      return;
    }
    state.editingBind = existingBind || null;
    $("bind-dialog-title").textContent =
      existingBind ? t("bindEditTitle") : t("bindAddTitle");
    $("bind-delete").hidden = !existingBind;
    var src = existingBind || prefill || {};
    fillScopeSelect($("bind-scope"), src.scopeId);
    $("bind-type").value = src.idType || (useClientId() ? "ethernet" : "mac");
    $("bind-noip").checked = src.ipMode === "any";
    $("bind-ip").value = src.ip || src.ipStart || "";
    $("bind-ip-end").value = src.ipEnd || "";
    $("bind-mac").value = src.mac || "";
    $("bind-text").value = src.textId || "";
    $("bind-raw").value = src.rawHex || "";
    $("bind-oui").value = src.oui || "";
    updateBindForm();
    var dialog = $("bind-dialog");
    if (typeof dialog.showModal === "function") dialog.showModal();
    $("bind-type").focus();
  }
  function closeBindDialog() {
    var dialog = $("bind-dialog");
    if (dialog.open) dialog.close();
    state.editingBind = null;
  }
  ["bind-scope", "bind-type", "bind-ip", "bind-ip-end", "bind-mac", "bind-text",
   "bind-raw", "bind-oui", "bind-noip"].forEach(function (id) {
    $(id).addEventListener("input", updateBindForm);
    $(id).addEventListener("change", updateBindForm);
  });
  $("bind-cancel").addEventListener("click", closeBindDialog);
  $("bind-delete").addEventListener("click", function () {
    var bind = state.editingBind;
    if (!bind) return;
    closeBindDialog();
    confirmDeleteBind(bind);
  });
  $("bind-dialog").addEventListener("cancel", function () { state.editingBind = null; });
  $("bind-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var result = updateBindForm();
    if (!result.ok || !result.normalized) return;
    var normalized = result.normalized;
    var original = state.editingBind;
    var commands = original
      ? P.buildEditCommands(original, normalized, useClientId())
      : [P.buildBindCommand(normalized, useClientId())];
    closeBindDialog();
    confirmCommands({
      title: original ? t("confirmBindEditTitle") : t("confirmBindAddTitle"),
      message: t("confirmBindMessage", {
        id: normalized.scopeId,
        target: P.bindTargetOf(normalized),
        identifier: normalized.identifier,
      }),
      warnings: result.warnings,
      commands: commands,
      okLabel: t("apply"),
    }).then(function (confirmed) {
      if (!confirmed) return;
      if (MOCK_MODE) {
        showAlert("info", t("mockNotSent", { commands: commands.join("\n") }));
        return;
      }
      applyCommands(commands, function (newState) {
        if (!P.verifyBindPresent(newState.config.binds, normalized)) return false;
        if (original &&
            (original.scopeId !== normalized.scopeId ||
             P.bindTargetOf(original) !== P.bindTargetOf(normalized) ||
             original.ipMode === "any")) {
          return P.verifyBindAbsent(newState.config.binds, original);
        }
        return true;
      }, t("bindApplied"));
    });
  });

  function confirmDeleteBind(bind) {
    var commands = [P.buildDeleteCommand(bind)];
    confirmCommands({
      title: t("confirmBindDeleteTitle"),
      message: t("confirmBindDeleteMessage", {
        id: bind.scopeId, target: P.bindTargetOf(bind), identifier: bind.identifier,
      }),
      warnings: [t("warnBindDelete")],
      commands: commands,
      okLabel: t("deleteAction"),
      danger: true,
    }).then(function (confirmed) {
      if (!confirmed) return;
      if (MOCK_MODE) {
        showAlert("info", t("mockNotSent", { commands: commands.join("\n") }));
        return;
      }
      applyCommands(commands, function (newState) {
        return P.verifyBindAbsent(newState.config.binds, bind);
      }, t("bindDeleted"));
    });
  }

  // ---- スコープ追加/編集フォーム ----
  function currentScopeValidation() {
    return P.validateScopeInput({
      id: $("scope-id").value,
      start: $("scope-start").value,
      end: $("scope-end").value,
      netmask: $("scope-netmask").value,
      excepts: $("scope-excepts").value,
      gateway: $("scope-gateway").value,
      expire: $("scope-expire").value,
      maxexpire: $("scope-maxexpire").value,
      leaseType: $("scope-lease-type").value,
      fallback: $("scope-lease-type").value === "bind-only" ? $("scope-fallback").value : "",
    }, {
      scopes: state.config ? state.config.scopes : [],
      binds: state.config ? state.config.binds : [],
      editingId: state.editingScope ? state.editingScope.id : null,
    });
  }
  function updateScopeForm() {
    $("scope-fallback").disabled = $("scope-lease-type").value !== "bind-only";
    var result = currentScopeValidation();
    var errorList = $("scope-errors");
    var warnList = $("scope-warnings");
    clear(errorList);
    clear(warnList);
    var untouched = !state.editingScope &&
      !$("scope-start").value.trim() && !$("scope-end").value.trim();
    if (!untouched) {
      result.errors.forEach(function (e) { errorList.appendChild(el("li", e)); });
    }
    result.warnings.forEach(function (w) { warnList.appendChild(el("li", w)); });
    var commands = result.ok && result.normalized
      ? P.buildScopeCommands(state.editingScope, result.normalized) : [];
    if (result.ok && result.changes && !result.changes.changed) {
      $("scope-preview").textContent = t("noChanges");
    } else if (commands.length > 0) {
      $("scope-preview").textContent = commands.join("\n");
    } else {
      $("scope-preview").textContent = t("previewWhenValid");
    }
    $("scope-apply").disabled = !result.ok || !result.changes || !result.changes.changed;
    return result;
  }
  function openScopeDialog(existingScope) {
    if (!state.config) {
      showAlert("error", t("errFetchFirst"));
      return;
    }
    state.editingScope = existingScope || null;
    $("scope-dialog-title").textContent = existingScope ? t("scopeEditTitle") : t("scopeAddTitle");
    var idInput = $("scope-id");
    if (existingScope) {
      idInput.value = String(existingScope.id);
      idInput.disabled = true;
      $("scope-id-hint").textContent = t("scopeIdImmutableHint");
      $("scope-start").value = existingScope.start || "";
      $("scope-end").value = existingScope.end || "";
      $("scope-netmask").value = existingScope.netmask || "";
      $("scope-excepts").value = (existingScope.excepts || []).map(function (r) {
        return r.start === r.end ? r.start : r.start + "-" + r.end;
      }).join(", ");
      $("scope-gateway").value = existingScope.gateway || "";
      $("scope-expire").value = existingScope.expire || "";
      $("scope-maxexpire").value = existingScope.maxexpire || "";
      $("scope-lease-type").value = existingScope.leaseType || "bind-priority";
      $("scope-fallback").value = existingScope.fallback ? String(existingScope.fallback) : "";
      var optionsNote = $("scope-options-note");
      if (existingScope.options && existingScope.options.length > 0) {
        optionsNote.hidden = false;
        optionsNote.textContent = t("scopeOptionsNote", {
          options: existingScope.options.map(function (o) { return o.text; }).join("; "),
        });
      } else {
        optionsNote.hidden = true;
        optionsNote.textContent = "";
      }
    } else {
      var used = {};
      state.config.scopes.forEach(function (sc) { used[sc.id] = true; });
      var nextId = 1;
      while (used[nextId]) nextId += 1;
      idInput.value = String(nextId);
      idInput.disabled = false;
      $("scope-id-hint").textContent = t("scopeIdNextHint");
      ["scope-start", "scope-end", "scope-netmask", "scope-excepts", "scope-gateway",
       "scope-expire", "scope-maxexpire", "scope-fallback"].forEach(function (id) {
        $(id).value = "";
      });
      $("scope-lease-type").value = "bind-priority";
      $("scope-options-note").hidden = true;
    }
    updateScopeForm();
    var dialog = $("scope-dialog");
    if (typeof dialog.showModal === "function") dialog.showModal();
    (existingScope ? $("scope-start") : idInput).focus();
  }
  function closeScopeDialog() {
    var dialog = $("scope-dialog");
    if (dialog.open) dialog.close();
    state.editingScope = null;
  }
  ["scope-id", "scope-start", "scope-end", "scope-netmask", "scope-excepts",
   "scope-gateway", "scope-expire", "scope-maxexpire", "scope-lease-type",
   "scope-fallback"].forEach(function (id) {
    $(id).addEventListener("input", updateScopeForm);
    $(id).addEventListener("change", updateScopeForm);
  });
  $("scope-cancel").addEventListener("click", closeScopeDialog);
  $("scope-dialog").addEventListener("cancel", function () { state.editingScope = null; });
  $("scope-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var result = updateScopeForm();
    if (!result.ok || !result.normalized || !result.changes.changed) return;
    var normalized = result.normalized;
    var original = state.editingScope;
    var beforeBinds = state.config ? state.config.binds.slice() : [];
    var commands = P.buildScopeCommands(original, normalized);
    var warnings = result.warnings.slice();
    if (!result.changes.bodyChanged && result.changes.leaseTypeChanged) {
      warnings.push(t("warnLeaseTypeOnly"));
    }
    closeScopeDialog();
    confirmCommands({
      title: original ? t("confirmScopeEditTitle") : t("confirmScopeAddTitle"),
      message: t(original ? "confirmScopeEditMessage" : "confirmScopeAddMessage", {
        id: normalized.id, start: normalized.start, end: normalized.end,
      }),
      warnings: warnings,
      commands: commands,
      okLabel: t("apply"),
      danger: result.changes.bodyChanged && !!original,
    }).then(function (confirmed) {
      if (!confirmed) return;
      if (MOCK_MODE) {
        showAlert("info", t("mockNotSent", { commands: commands.join("\n") }));
        return;
      }
      applyCommands(commands, function (newState) {
        if (!P.verifyScopePresent(newState.config.scopes, normalized)) return false;
        // 本体再定義後も既存バインドが保持されているか照合する
        if (original) {
          return P.verifyBindsPreserved(beforeBinds, newState.config.binds, normalized.id);
        }
        return true;
      }, t("scopeApplied"));
    });
  });

  function confirmDeleteScope(scope) {
    var plan = P.buildScopeDeleteCommands(scope,
      state.config ? state.config.scopes : [],
      state.config ? state.config.binds : []);
    if (!plan.ok) {
      showAlert("error", t("errScopeDeleteBlocked", { id: scope.id, blockers: plan.blockers.join("\n") }));
      return;
    }
    var bindCount = state.config.binds.filter(function (b) { return b.scopeId === scope.id; }).length;
    var optionCount = scope.options ? scope.options.length : 0;
    confirmCommands({
      title: t("confirmScopeDeleteTitle"),
      message: t("confirmScopeDeleteMessage", {
        id: scope.id, start: scope.start || "?", end: scope.end || "?",
        binds: bindCount, options: optionCount,
      }),
      warnings: [t("warnScopeDeleteOrder"), t("warnScopeDeleteClients")],
      commands: plan.commands,
      okLabel: t("deleteAction"),
      danger: true,
      requireText: String(scope.id),
      requireLabel: t("requireScopeNumber", { id: scope.id }),
    }).then(function (confirmed) {
      if (!confirmed) return;
      if (MOCK_MODE) {
        showAlert("info", t("mockNotSent", { commands: plan.commands.join("\n") }));
        return;
      }
      applyCommands(plan.commands, function (newState) {
        return P.verifyScopeAbsent(newState.config.scopes, newState.config.binds, scope.id);
      }, t("scopeDeleted"));
    });
  }


  // ---- 保存 ----
  $("save-btn").addEventListener("click", function () {
    confirmCommands({
      title: t("confirmSaveTitle"),
      message: state.dirty ? t("confirmSaveMessage") : t("confirmSaveMessageClean"),
      warnings: [t("warnSave")],
      commands: ["save"],
      okLabel: t("saveAction"),
      note: t("saveNote"),
    }).then(function (confirmed) {
      if (!confirmed) return;
      if (MOCK_MODE) {
        showAlert("info", t("mockNotSent", { commands: "save" }));
        return;
      }
      setLoading(true);
      execute(["save"]).then(function (response) {
        var detected = P.detectCommandError(response);
        if (detected.hasError) {
          throw new Error(t("errSave", { lines: detected.errorLines.join("\n") }));
        }
        setDirty(false);
        return fetchAll().then(function (data) {
          applyFetched(data);
          showAlert("success", t("saved") +
            (response.trim() ? t("responseSection", { response: response.trim() }) : ""));
        });
      }).catch(function (err) {
        showAlert("error", err.message);
      }).finally(function () { setLoading(false); });
    });
  });

  $("refresh-btn").addEventListener("click", function () {
    refresh(true).catch(function () { /* 表示済み */ });
  });
  $("add-bind-btn").addEventListener("click", function () { openBindDialog(null, null); });
  $("add-scope-btn").addEventListener("click", function () { openScopeDialog(null); });
  $("lease-search").addEventListener("input", renderLeases);
  $("bind-search").addEventListener("input", renderBinds);
  $("map-scope").addEventListener("change", renderMap);
  $("lang-select").addEventListener("change", function () {
    applyLanguage($("lang-select").value, true);
  });
  $("theme-btn").addEventListener("click", function () {
    var next = state.theme === "auto" ? "light" :
      state.theme === "light" ? "dark" : "auto";
    applyTheme(next, true);
  });

  var savedLang = storageGet("dhcp-panel-lang");
  var initialLang = savedLang === "ja" || savedLang === "en" ? savedLang
    : ((navigator.language || "").toLowerCase().indexOf("ja") === 0 ? "ja" : "en");
  P.setLanguage(initialLang);
  applyTheme(storageGet("dhcp-panel-theme") || "auto", false);
  applyStaticStrings();
  setDirty(false);
  renderStatus();
  refresh(false).then(function () {
    if (MOCK_MODE) {
      showAlert("info", t("mockInitial"));
    }
  }).catch(function () { /* エラーは表示済み */ });
})();
