/*
 * DHCP管理パネル: 純粋ロジック（パーサ / 検証 / コマンド生成）
 * ブラウザとNodeテストの両方から読み込めるよう、DOMには一切触れない。
 * 読み込み順: i18n.js -> oui-data.js -> core.js -> app.js
 */
"use strict";
(function (global) {
  var ADDRESS_MAP_CAP = 1024;

  // ---- i18n（日本語/英語。辞書本体は i18n.js） ----
  var STRINGS = global.DHCP_PANEL_I18N || { ja: {}, en: {} };
  var currentLang = "ja";
  function setLanguage(lang) {
    currentLang = STRINGS[lang] ? lang : "ja";
    return currentLang;
  }
  function getLanguage() { return currentLang; }
  function t(key, params) {
    var text = (STRINGS[currentLang] && STRINGS[currentLang][key]) ||
      STRINGS.ja[key] || key;
    if (params) {
      Object.keys(params).forEach(function (name) {
        text = text.split("{" + name + "}").join(String(params[name]));
      });
    }
    return text;
  }


  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function parseIPv4(value) {
    if (typeof value !== "string") return null;
    var m = value.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    var parts = m.slice(1).map(Number);
    if (parts.some(function (p) { return p > 255; })) return null;
    // 先行ゼロ付き（例: 192.168.001.1）は曖昧なので弾く。ただし "0" 自体は可。
    if (m.slice(1).some(function (s) { return s.length > 1 && s.charAt(0) === "0"; })) return null;
    return parts.join(".");
  }
  function ipv4ToInt(ip) {
    var p = parseIPv4(ip);
    if (!p) return null;
    return p.split(".").reduce(function (acc, octet) { return acc * 256 + Number(octet); }, 0);
  }
  function intToIPv4(num) {
    if (!Number.isInteger(num) || num < 0 || num > 4294967295) return null;
    return [24, 16, 8, 0].map(function (shift) {
      return String(Math.floor(num / Math.pow(2, shift)) % 256);
    }).join(".");
  }
  function ipInRange(ip, start, end) {
    var v = ipv4ToInt(ip), a = ipv4ToInt(start), b = ipv4ToInt(end);
    if (v === null || a === null || b === null) return false;
    return v >= Math.min(a, b) && v <= Math.max(a, b);
  }

  // "AA-BB-CC-DD-EE-FF" / "aabb.ccdd.eeff" / "aabbccddeeff" / 空白区切り等を
  // "aa:bb:cc:dd:ee:ff" に正規化する。不正なら null。
  function normalizeMac(value) {
    if (typeof value !== "string") return null;
    var hex = value.trim().toLowerCase().replace(/[:\-.\s]/g, "");
    if (!/^[0-9a-f]{12}$/.test(hex)) return null;
    return hex.match(/.{2}/g).join(":");
  }
  function isMac(value) { return normalizeMac(value) !== null; }

  // OUIベンダーデータ本体は oui-data.js。未配置なら空（ベンダーは「不明」表示）。
  var OUI_META = (global.DHCP_PANEL_OUI && global.DHCP_PANEL_OUI.meta) || null;
  var OUI_DATA = (global.DHCP_PANEL_OUI && global.DHCP_PANEL_OUI.data) || {};


  var ouiMap = null;
  function buildOuiMap() {
    ouiMap = {};
    Object.keys(OUI_DATA).forEach(function (vendor) {
      var prefixes = OUI_DATA[vendor];
      for (var i = 0; i + 6 <= prefixes.length; i += 6) {
        ouiMap[prefixes.slice(i, i + 6)] = vendor;
      }
    });
    return ouiMap;
  }
  function isLocallyAdministeredMac(mac) {
    var normalized = normalizeMac(mac || "");
    if (!normalized) return false;
    return (parseInt(normalized.slice(0, 2), 16) & 2) !== 0;
  }
  // MACアドレスのベンダー名。未登録・不正は ""（ローカル管理は vendorLabel 側で表示）
  function vendorForMac(mac) {
    var normalized = normalizeMac(mac || "");
    if (!normalized) return "";
    if (!ouiMap) buildOuiMap();
    return ouiMap[normalized.replace(/:/g, "").slice(0, 6)] || "";
  }
  // IEEE RA 配下（MA-M/MA-S）は24bitでは実ベンダーが分からないため短縮表示する
  function vendorDisplayName(name) {
    if (!name) return "";
    if (name === "IEEE Registration Authority") return t("vendorIeeeRa");
    return name;
  }
  function vendorLabel(mac) {
    if (!normalizeMac(mac || "")) return "";
    if (isLocallyAdministeredMac(mac)) return t("vendorLocal");
    return vendorDisplayName(vendorForMac(mac)) || t("vendorUnknown");
  }

  /*
   * dhcp server rfc2131 compliant 行から use-clientid の有効/無効を判定する。
   * - "on"                     → 有効
   * - "off"                    → 無効
   * - "except a b"             → a,b 以外は有効（use-clientid が無ければ有効）
   * - "use-clientid" 等の列挙  → 列挙されたものだけ有効
   * 設定行が無い場合は null（不明）を返す。
   */
  function parseRfc2131(tokens) {
    if (!tokens || tokens.length === 0) return { raw: "", useClientId: null };
    var lower = tokens.map(function (t) { return t.toLowerCase(); });
    var useClientId;
    if (lower.indexOf("off") !== -1) useClientId = false;
    else if (lower.indexOf("on") !== -1) useClientId = true;
    else if (lower[0] === "except") useClientId = lower.indexOf("use-clientid") === -1;
    else useClientId = lower.indexOf("use-clientid") !== -1;
    return { raw: tokens.join(" "), useClientId: useClientId };
  }

  function parseScopeRest(scope, tokens) {
    var i = 0;
    while (i < tokens.length) {
      var tok = tokens[i].toLowerCase();
      if (tok === "except") {
        i += 1;
        while (i < tokens.length && ["gateway", "expire", "maxexpire"].indexOf(tokens[i].toLowerCase()) === -1) {
          var range = tokens[i].split("-");
          if (range.length === 2 && parseIPv4(range[0]) && parseIPv4(range[1])) {
            scope.excepts.push({ start: parseIPv4(range[0]), end: parseIPv4(range[1]) });
          } else if (parseIPv4(tokens[i])) {
            scope.excepts.push({ start: parseIPv4(tokens[i]), end: parseIPv4(tokens[i]) });
          }
          i += 1;
        }
      } else if (tok === "gateway" && tokens[i + 1]) {
        scope.gateway = parseIPv4(tokens[i + 1]) || tokens[i + 1];
        i += 2;
      } else if (tok === "expire" && tokens[i + 1]) {
        scope.expire = tokens[i + 1];
        i += 2;
      } else if (tok === "maxexpire" && tokens[i + 1]) {
        scope.maxexpire = tokens[i + 1];
        i += 2;
      } else {
        i += 1; // 未知トークンは読み飛ばす
      }
    }
  }

  // ---- 予約（バインド）識別子 ----
  // idType: ethernet / mac(chaddr) / text / raw / ipcp / oui
  // ipMode: single / range / any(*)
  function macToHex(mac) { return mac ? mac.replace(/:/g, "") : ""; }
  function hexToBytes(hex) { return hex.match(/.{2}/g) || []; }
  function asciiToHex(text) {
    return text.split("").map(function (c) {
      return c.charCodeAt(0).toString(16).padStart(2, "0");
    }).join("");
  }
  function normalizeOui(value) {
    if (typeof value !== "string") return null;
    var hex = value.trim().toLowerCase().replace(/[:\-.\s]/g, "").replace(/\*$/, "");
    if (!/^[0-9a-f]{6}$/.test(hex)) return null;
    return hex.match(/.{2}/g).join(":");
  }
  function normalizeRawHex(value) {
    if (typeof value !== "string") return null;
    var hex = value.trim().toLowerCase().replace(/[:\-\s]/g, "");
    if (!/^[0-9a-f]+$/.test(hex) || hex.length % 2 !== 0 || hex.length < 4) return null;
    return hexToBytes(hex).join(" ");
  }
  function isValidTextId(value) {
    return typeof value === "string" && value.length >= 1 && value.length <= 64 &&
      /^[\x21-\x7e]+$/.test(value);
  }
  // 識別子の同一視キー。ethernet MAC / chaddr MAC / 生16進 01+MAC は同一視する。
  function identifierKeyOf(fields) {
    if (!fields) return null;
    switch (fields.idType) {
      case "ethernet":
      case "mac":
        return fields.mac ? "cid:01" + macToHex(fields.mac) : null;
      case "text":
        return fields.textId ? "cid:00" + asciiToHex(fields.textId) : null;
      case "raw":
        return fields.rawHex ? "cid:" + fields.rawHex.replace(/\s/g, "") : null;
      case "oui":
        return fields.oui ? "oui:" + fields.oui.replace(/:/g, "") : null;
      case "ipcp":
        return "ipcp";
      default:
        return fields.identifierKey || null;
    }
  }
  function identifierLabelOf(fields) {
    if (!fields) return "";
    switch (fields.idType) {
      case "ethernet": return "ethernet " + fields.mac;
      case "mac": return fields.mac || "";
      case "text": return "text " + fields.textId;
      case "raw": return fields.rawHex || "";
      case "oui": return fields.oui ? fields.oui + ":*" : "";
      case "ipcp": return "ipcp";
      default: return fields.identifier || "";
    }
  }
  function bindTargetOf(fields) {
    if (!fields) return "";
    if (fields.ipMode === "any") return "*";
    if (fields.ipMode === "range") return fields.ipStart + "-" + fields.ipEnd;
    return fields.ip || fields.ipToken || "";
  }

  function classifyBind(scopeId, ipToken, restTokens, raw) {
    var rest = restTokens.join(" ");
    var bind = {
      scopeId: scopeId,
      ip: parseIPv4(ipToken),
      ipToken: ipToken,
      ipMode: "single",
      ipStart: null,
      ipEnd: null,
      idType: "other",
      kind: "other",
      identifier: rest,
      mac: null,
      textId: null,
      rawHex: null,
      oui: null,
      editable: false,
      raw: raw,
    };
    var rangeMatch = String(ipToken).match(/^(\d+\.\d+\.\d+\.\d+)-(\d+\.\d+\.\d+\.\d+)$/);
    if (ipToken === "*") {
      bind.ipMode = "any";
      bind.ip = null;
    } else if (rangeMatch && parseIPv4(rangeMatch[1]) && parseIPv4(rangeMatch[2])) {
      bind.ipMode = "range";
      bind.ip = null;
      bind.ipStart = parseIPv4(rangeMatch[1]);
      bind.ipEnd = parseIPv4(rangeMatch[2]);
    } else if (!bind.ip) {
      bind.kind = "other";
      bind.key = scopeId + "|" + ipToken + "|" + rest;
      return bind;
    }
    var lower0 = restTokens[0] ? restTokens[0].toLowerCase() : "";
    if (restTokens.length === 2 && lower0 === "ethernet" && isMac(restTokens[1])) {
      bind.idType = "ethernet";
      bind.mac = normalizeMac(restTokens[1]);
    } else if (restTokens.length === 2 && lower0 === "text" && isValidTextId(restTokens[1])) {
      bind.idType = "text";
      bind.textId = restTokens[1];
    } else if (restTokens.length === 1 && lower0 === "ipcp") {
      bind.idType = "ipcp";
    } else if (restTokens.length === 1 && /^([0-9a-fA-F]{2}:){2}[0-9a-fA-F]{2}:\*$/.test(restTokens[0])) {
      bind.idType = "oui";
      bind.oui = normalizeOui(restTokens[0]);
    } else if (restTokens.length === 1 && isMac(restTokens[0])) {
      bind.idType = "mac";
      bind.mac = normalizeMac(restTokens[0]);
    } else if (restTokens.length >= 2 &&
        restTokens.every(function (tok) { return /^[0-9a-fA-F]{2}$/.test(tok); })) {
      bind.idType = "raw";
      bind.rawHex = restTokens.map(function (tok) { return tok.toLowerCase(); }).join(" ");
      var bytes = bind.rawHex.split(" ");
      if (bytes[0] === "01" && bytes.length === 7) {
        bind.mac = normalizeMac(bytes.slice(1).join(""));
      }
    }
    bind.kind = bind.idType === "oui" ? "oui-pool" : bind.idType;
    bind.editable = bind.idType !== "other";
    bind.identifier = identifierLabelOf(bind) || rest;
    bind.identifierKey = identifierKeyOf(bind);
    bind.key = scopeId + "|" + bindTargetOf(bind) + "|" + (bind.identifierKey || rest);
    return bind;
  }

  /*
   * show config 出力からDHCP関連だけを抜き出す。
   * 戻り値: { service, rfc2131: {raw, useClientId}, scopes: [], binds: [] }
   */
  function parseConfig(text) {
    var result = {
      service: null,
      rfc2131: { raw: "", useClientId: null },
      scopes: [],
      binds: [],
    };
    var scopeById = {};
    String(text || "").split(/\r?\n/).forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed || trimmed.charAt(0) === "#") return;
      var m;
      if ((m = trimmed.match(/^dhcp service\s+(\S+)/i))) {
        result.service = m[1].toLowerCase();
      } else if ((m = trimmed.match(/^dhcp server rfc2131 compliant\s+(.+)$/i))) {
        result.rfc2131 = parseRfc2131(m[1].trim().split(/\s+/));
      } else if ((m = trimmed.match(/^dhcp scope lease type\s+(\d+)\s+(\S+)(?:\s+fallback=(\d+))?/i))) {
        var leaseScope = ensureScope(scopeById, result.scopes, Number(m[1]));
        leaseScope.leaseType = m[2].toLowerCase();
        leaseScope.fallback = m[3] ? Number(m[3]) : null;
      } else if ((m = trimmed.match(/^dhcp scope option\s+(\d+)(?:\s+(.+))?$/i))) {
        var optionScope = ensureScope(scopeById, result.scopes, Number(m[1]));
        if (m[2]) optionScope.options.push({ text: m[2].trim(), raw: trimmed });
      } else if ((m = trimmed.match(/^dhcp scope bind\s+(\d+)\s+(\S+)\s+(.+)$/i))) {
        result.binds.push(classifyBind(Number(m[1]), m[2], m[3].trim().split(/\s+/), trimmed));
      } else if ((m = trimmed.match(/^dhcp scope\s+(\d+)\s+(\d+\.\d+\.\d+\.\d+)-(\d+\.\d+\.\d+\.\d+)(?:\/(\S+))?(?:\s+(.*))?$/i))) {
        var scope = ensureScope(scopeById, result.scopes, Number(m[1]));
        scope.start = parseIPv4(m[2]);
        scope.end = parseIPv4(m[3]);
        scope.netmask = m[4] || null;
        scope.excepts = [];
        scope.gateway = null;
        scope.expire = null;
        scope.maxexpire = null;
        if (m[5]) parseScopeRest(scope, m[5].trim().split(/\s+/));
        scope.raw = trimmed;
      }
      // それ以外の行は無視する（壊れないこと優先）
    });
    result.scopes.sort(function (a, b) { return a.id - b.id; });
    result.binds.sort(function (a, b) {
      return a.scopeId - b.scopeId ||
        (ipv4ToInt(a.ip) || 0) - (ipv4ToInt(b.ip) || 0) ||
        String(a.ipToken).localeCompare(String(b.ipToken));
    });
    return result;
  }
  function ensureScope(scopeById, scopes, id) {
    if (!scopeById[id]) {
      scopeById[id] = {
        id: id, start: null, end: null, netmask: null,
        excepts: [], gateway: null, expire: null, maxexpire: null,
        leaseType: null, fallback: null, options: [], raw: "",
      };
      scopes.push(scopeById[id]);
    }
    return scopeById[id];
  }

  // "2日 3時間 4分 5秒" / "3時間 4分" / 無期限 などを秒数へ。読めなければ null。
  function parseLeaseRemaining(text) {
    if (typeof text !== "string") return null;
    var s = text.trim();
    if (/無期限|infinity/i.test(s)) return Infinity;
    var total = 0, matched = false;
    var units = [["日", 86400], ["時間", 3600], ["分", 60], ["秒", 1]];
    units.forEach(function (pair) {
      var m = s.match(new RegExp("(\\d+)\\s*" + pair[0]));
      if (m) { total += Number(m[1]) * pair[1]; matched = true; }
    });
    if (matched) return total;
    var colon = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
    if (colon) return Number(colon[1]) * 3600 + Number(colon[2]) * 60 + Number(colon[3] || 0);
    return null;
  }
  function formatRemaining(seconds) {
    if (seconds === null || seconds === undefined) return "—";
    if (seconds === Infinity) return t("unlimited");
    var d = Math.floor(seconds / 86400);
    var h = Math.floor((seconds % 86400) / 3600);
    var min = Math.floor((seconds % 3600) / 60);
    var sec = Math.floor(seconds % 60);
    var ja = currentLang === "ja";
    var parts = [];
    if (d) parts.push(d + t("unitDay"));
    if (h || d) parts.push(h + t("unitHour"));
    parts.push(min + t("unitMinute"));
    if (!d && !h) parts.push(sec + t("unitSecond"));
    return parts.join(ja ? " " : " ");
  }

  /*
   * show status dhcp 出力のパース（日本語ラベル前提、未知行は無視）。
   * 戻り値: { scopes: [{id, network, total, used, free}], leases: [] }
   */
  function parseDhcpStatus(text) {
    var scopes = [];
    var leases = [];
    var currentScope = null;
    var currentLease = null;
    function flushLease() {
      if (currentLease && currentLease.ip) leases.push(currentLease);
      currentLease = null;
    }
    String(text || "").split(/\r?\n/).forEach(function (line) {
      var m;
      if ((m = line.match(/DHCPスコープ番号\s*[:：]\s*(\d+)/))) {
        flushLease();
        currentScope = { id: Number(m[1]), network: null, total: null, used: null, free: null };
        scopes.push(currentScope);
      } else if ((m = line.match(/ネットワークアドレス\s*[:：]\s*(\d+\.\d+\.\d+\.\d+)/))) {
        if (currentScope) currentScope.network = parseIPv4(m[1]);
      } else if ((m = line.match(/全アドレス数\s*[:：]\s*(\d+)/))) {
        if (currentScope) currentScope.total = Number(m[1]);
      } else if ((m = line.match(/割り当て中アドレス数\s*[:：]\s*(\d+)/))) {
        if (currentScope) currentScope.used = Number(m[1]);
      } else if ((m = line.match(/空きアドレス数\s*[:：]\s*(\d+)/))) {
        if (currentScope) currentScope.free = Number(m[1]);
      } else if ((m = line.match(/割り当て中アドレス\s*[:：]\s*(\d+\.\d+\.\d+\.\d+)/))) {
        flushLease();
        currentLease = {
          scopeId: currentScope ? currentScope.id : null,
          ip: parseIPv4(m[1]),
          mac: null,
          clientId: null,
          clientIdType: null,
          clientIdBytes: null,
          clientIdText: null,
          hostname: "",
          remainingSec: null,
          remainingRaw: "",
        };
      } else if ((m = line.match(/クライアントイーサネットアドレス\s*[:：]\s*([0-9a-fA-F:.\-]+)/))) {
        if (currentLease) currentLease.mac = normalizeMac(m[1]);
      } else if ((m = line.match(/クライアントID\s*[:：]\s*\((\d+)\)\s*([0-9a-fA-F][0-9a-fA-F\s]*)/))) {
        if (currentLease) {
          var bytes = m[2].trim().split(/\s+/).filter(Boolean)
            .map(function (b) { return b.toLowerCase(); });
          currentLease.clientId = "(" + m[1] + ") " + bytes.join(" ");
          currentLease.clientIdType = parseInt(m[1], 16);
          currentLease.clientIdBytes = bytes;
          if (currentLease.clientIdType === 0) {
            var text = bytes.map(function (b) {
              return String.fromCharCode(parseInt(b, 16));
            }).join("");
            if (isValidTextId(text)) currentLease.clientIdText = text;
          }
          if (m[1] === "01" && bytes.length === 6) {
            currentLease.mac = normalizeMac(bytes.join(""));
          }
        }
      } else if ((m = line.match(/ホスト名\s*[:：]\s*(.*)$/))) {
        if (currentLease) currentLease.hostname = m[1].trim();
      } else if ((m = line.match(/リース残時間\s*[:：]\s*(.*)$/))) {
        if (currentLease) {
          currentLease.remainingRaw = m[1].trim();
          currentLease.remainingSec = parseLeaseRemaining(m[1]);
        }
      }
      // 未知行は無視
    });
    flushLease();
    leases.sort(function (a, b) { return (ipv4ToInt(a.ip) || 0) - (ipv4ToInt(b.ip) || 0); });
    return { scopes: scopes, leases: leases };
  }

  /*
   * show arp 出力のパース。形式の揺れに強くするため、
   * 「IPv4アドレスとMACアドレスを含む行」を拾い、インターフェース名等を添える。
   */
  function parseArp(text) {
    var entries = [];
    var seen = {};
    String(text || "").split(/\r?\n/).forEach(function (line) {
      var ipMatch = line.match(/\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/);
      var macMatch = line.match(/\b([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})\b/);
      if (!ipMatch || !macMatch) return;
      var ip = parseIPv4(ipMatch[1]);
      var mac = normalizeMac(macMatch[1]);
      if (!ip || !mac) return;
      var ifMatch = line.match(/\b(lan\d+(?:\/\d+)?|bridge\d+|vlan\d+|pp\d+|tunnel\d+)\b/i);
      var stateMatch = line.match(/\b(permanent|static|dynamic)\b/i);
      var key = ip + "|" + mac;
      if (seen[key]) return;
      seen[key] = true;
      entries.push({
        ip: ip,
        mac: mac,
        interfaceName: ifMatch ? ifMatch[1].toLowerCase() : "",
        state: stateMatch ? stateMatch[1].toLowerCase() : "",
        raw: line.trim(),
      });
    });
    entries.sort(function (a, b) { return (ipv4ToInt(a.ip) || 0) - (ipv4ToInt(b.ip) || 0); });
    return entries;
  }

  // ARPにあってリースに無いものを返す（予約の有無を注記付きで）。
  function arpWithoutLease(arpEntries, leases, binds) {
    var leaseIps = {};
    (leases || []).forEach(function (l) { leaseIps[l.ip] = true; });
    return (arpEntries || []).filter(function (e) { return !leaseIps[e.ip]; })
      .map(function (e) {
        var bind = (binds || []).filter(function (b) {
          return b.ip === e.ip ||
            (b.ipMode === "range" && b.ipStart && ipInRange(e.ip, b.ipStart, b.ipEnd));
        })[0] || null;
        return {
          ip: e.ip, mac: e.mac, interfaceName: e.interfaceName, state: e.state,
          vendor: vendorLabel(e.mac),
          bound: Boolean(bind),
          boundMac: bind ? bind.mac : null,
        };
      });
  }

  function scopeSize(scope) {
    if (!scope || !scope.start || !scope.end) return 0;
    return Math.abs(ipv4ToInt(scope.end) - ipv4ToInt(scope.start)) + 1;
  }
  function isExcepted(scope, ip) {
    return (scope.excepts || []).some(function (r) { return ipInRange(ip, r.start, r.end); });
  }

  /*
   * アドレスマップ用セル列を作る。範囲が上限を超える場合は先頭 cap 件までとし、
   * truncated=true と総数を返す（UI側で注記する）。
   */
  function buildAddressMap(scope, leases, binds, arpEntries, cap) {
    var limit = cap || ADDRESS_MAP_CAP;
    var total = scopeSize(scope);
    var leaseByIp = {}, bindByIp = {}, arpByIp = {};
    (leases || []).forEach(function (l) { leaseByIp[l.ip] = l; });
    (binds || []).forEach(function (b) {
      if (b.scopeId !== scope.id) return;
      if (b.ip) bindByIp[b.ip] = b;
      else if (b.ipMode === "range" && b.ipStart && b.ipEnd) {
        var from = Math.max(ipv4ToInt(b.ipStart), ipv4ToInt(scope.start));
        var to = Math.min(ipv4ToInt(b.ipEnd), ipv4ToInt(scope.end));
        for (var v = from; v <= to && v - from < ADDRESS_MAP_CAP; v += 1) {
          bindByIp[intToIPv4(v)] = b;
        }
      }
    });
    (arpEntries || []).forEach(function (e) { arpByIp[e.ip] = e; });
    var cells = [];
    if (!scope.start || !scope.end) return { cells: cells, total: 0, truncated: false, cap: limit };
    var startInt = Math.min(ipv4ToInt(scope.start), ipv4ToInt(scope.end));
    var count = Math.min(total, limit);
    for (var i = 0; i < count; i += 1) {
      var ip = intToIPv4(startInt + i);
      var state = "free";
      if (isExcepted(scope, ip)) state = "except";
      else if (bindByIp[ip] && leaseByIp[ip]) state = "both";
      else if (bindByIp[ip]) state = "bind";
      else if (leaseByIp[ip]) state = "lease";
      else if (arpByIp[ip]) state = "arp";
      cells.push({
        ip: ip,
        state: state,
        hostname: leaseByIp[ip] ? leaseByIp[ip].hostname : "",
        mac: (leaseByIp[ip] && leaseByIp[ip].mac) ||
             (bindByIp[ip] && bindByIp[ip].mac) ||
             (arpByIp[ip] && arpByIp[ip].mac) || null,
        vendor: vendorLabel((leaseByIp[ip] && leaseByIp[ip].mac) ||
             (bindByIp[ip] && bindByIp[ip].mac) ||
             (arpByIp[ip] && arpByIp[ip].mac) || ""),
      });
    }
    return { cells: cells, total: total, truncated: total > limit, cap: limit };
  }

  /*
   * バインド入力の検証。
   * input: { scopeId, idType, ipMode, ip, ipEnd, mac, textId, rawHex, oui }
   *        旧形式 { scopeId, ip, mac } も受け付ける（idType は useClientId から推定）。
   * context: { scopes, binds, leases, editingKey, useClientId }
   * 戻り値: { ok, errors: [], warnings: [], normalized | null }
   */
  function validateBindInput(input, context) {
    var errors = [];
    var warnings = [];
    var scopes = (context && context.scopes) || [];
    var binds = (context && context.binds) || [];
    var leases = (context && context.leases) || [];
    var editingKey = context && context.editingKey;
    var useClientId = context ? context.useClientId : undefined;
    var scope = scopes.filter(function (s) { return s.id === Number(input.scopeId); })[0] || null;

    var idType = input.idType || (useClientId === false ? "mac" : "ethernet");
    if (["ethernet", "mac", "text", "raw", "ipcp", "oui"].indexOf(idType) === -1) {
      idType = "ethernet";
    }
    var ipMode = input.ipMode || (idType === "oui" ? "range" : "single");
    if (idType === "oui") ipMode = "range";
    if (idType === "ipcp") ipMode = "single";
    if (["single", "range", "any"].indexOf(ipMode) === -1) ipMode = "single";

    var ip = parseIPv4(typeof input.ip === "string" ? input.ip.trim() : "");
    var ipEnd = parseIPv4(typeof input.ipEnd === "string" ? input.ipEnd.trim() : "");
    var mac = normalizeMac(typeof input.mac === "string" ? input.mac : "");
    var textId = typeof input.textId === "string" ? input.textId.trim() : "";
    var rawHex = normalizeRawHex(typeof input.rawHex === "string" ? input.rawHex : "");
    var oui = normalizeOui(typeof input.oui === "string" ? input.oui : "");

    if (!scope) errors.push(t("errSelectScope"));
    if (ipMode !== "any" && !ip) errors.push(t("errIpFormat"));
    if (ipMode === "range") {
      if (!ipEnd) errors.push(t("errIpFormat"));
      else if (ip && ipv4ToInt(ip) > ipv4ToInt(ipEnd)) errors.push(t("errIpRangeOrder"));
    }
    if ((idType === "ethernet" || idType === "mac") && !mac) errors.push(t("errMacFormat"));
    if (idType === "text" && !isValidTextId(textId)) errors.push(t("errTextId"));
    if (idType === "raw" && !rawHex) errors.push(t("errRawId"));
    if (idType === "oui" && !oui) errors.push(t("errOui"));
    if (!scope || errors.length > 0) {
      return { ok: false, errors: errors, warnings: warnings, normalized: null };
    }

    var normalized = {
      scopeId: scope.id,
      idType: idType,
      kind: idType === "oui" ? "oui-pool" : idType,
      ipMode: ipMode,
      ip: ipMode === "single" ? ip : null,
      ipStart: ipMode === "range" ? ip : null,
      ipEnd: ipMode === "range" ? ipEnd : null,
      mac: (idType === "ethernet" || idType === "mac") ? mac
        : (idType === "raw" && rawHex && rawHex.split(" ")[0] === "01" &&
           rawHex.split(" ").length === 7
          ? normalizeMac(rawHex.split(" ").slice(1).join("")) : null),
      textId: idType === "text" ? textId : null,
      rawHex: idType === "raw" ? rawHex : null,
      oui: idType === "oui" ? oui : null,
    };
    normalized.identifier = identifierLabelOf(normalized);
    normalized.identifierKey = identifierKeyOf(normalized);
    normalized.ipToken = bindTargetOf(normalized);

    // スコープ範囲・except・ゲートウェイ
    if (ipMode !== "any") {
      if (!scope.start || !scope.end) {
        errors.push(t("errScopeRangeUnknown", { id: scope.id }));
      } else if (ipMode === "single") {
        if (!ipInRange(ip, scope.start, scope.end)) {
          errors.push(t("errIpOutsideScope",
            { ip: ip, id: scope.id, start: scope.start, end: scope.end }));
        } else if (isExcepted(scope, ip)) {
          errors.push(t("errIpExcepted", { ip: ip, id: scope.id }));
        }
      } else {
        if (!ipInRange(ip, scope.start, scope.end) || !ipInRange(ipEnd, scope.start, scope.end)) {
          errors.push(t("errRangeOutsideScope",
            { start: ip, end: ipEnd, id: scope.id, scopeStart: scope.start, scopeEnd: scope.end }));
        } else if ((scope.excepts || []).some(function (r) {
          return ipv4ToInt(ip) <= ipv4ToInt(r.end) && ipv4ToInt(r.start) <= ipv4ToInt(ipEnd);
        })) {
          errors.push(t("errRangeExcepted", { start: ip, end: ipEnd, id: scope.id }));
        }
      }
      if (scope.gateway && ipMode === "single" && ip === scope.gateway) {
        warnings.push(t("warnGatewayIp", { ip: ip }));
      }
    }

    // use-clientid との整合
    if (useClientId === false &&
        (idType === "ethernet" || idType === "text" || idType === "raw")) {
      warnings.push(t("warnClientIdDisabled"));
    }
    if (useClientId === true && (idType === "mac" || idType === "oui")) {
      warnings.push(t("warnChaddrWithClientId"));
    }

    // 重複チェック（タイプ横断・識別子同一視）
    binds.forEach(function (b) {
      if (editingKey && b.key === editingKey) return;
      var bKey = b.identifierKey || identifierKeyOf(b);
      if (ipMode === "single" && b.ip && b.ip === ip) {
        errors.push(t("errIpAlreadyBound",
          { ip: ip, id: b.scopeId, identifier: b.identifier }));
      }
      if (ipMode === "range" && b.scopeId === scope.id) {
        var bStart = b.ip || b.ipStart, bEnd = b.ip || b.ipEnd;
        if (bStart && bEnd &&
            ipv4ToInt(ip) <= ipv4ToInt(bEnd) && ipv4ToInt(bStart) <= ipv4ToInt(ipEnd)) {
          errors.push(t("errRangeOverlapBound",
            { start: ip, end: ipEnd, id: b.scopeId, target: bindTargetOf(b) }));
        }
      }
      if (ipMode === "single" && b.ipMode === "range" && b.scopeId === scope.id &&
          b.ipStart && ipInRange(ip, b.ipStart, b.ipEnd)) {
        errors.push(t("errIpAlreadyBound",
          { ip: ip, id: b.scopeId, identifier: b.identifier }));
      }
      var identifierDupAllowed = idType === "oui" || idType === "ipcp";
      if (!identifierDupAllowed && bKey && normalized.identifierKey &&
          bKey === normalized.identifierKey) {
        if (b.scopeId === scope.id) {
          errors.push(t("errIdentifierBoundSameScope",
            { identifier: normalized.identifier, id: b.scopeId, target: bindTargetOf(b) }));
        } else {
          warnings.push(t("warnIdentifierBoundOtherScope",
            { identifier: normalized.identifier, id: b.scopeId }));
        }
      }
    });

    // リース中IPへの予約は警告
    if (ipMode === "single") {
      leases.forEach(function (l) {
        if (l.ip !== ip) return;
        var leaseKey = leaseIdentifierKey(l);
        if (leaseKey && normalized.identifierKey && leaseKey === normalized.identifierKey) {
          warnings.push(t("warnLeaseSameDevice", { ip: ip, identifier: normalized.identifier }));
        } else {
          warnings.push(t("warnLeaseOtherDevice", {
            ip: ip,
            mac: l.mac ? "（" + l.mac + "）" : "",
            hostname: l.hostname ? "「" + l.hostname + "」" : "",
          }));
        }
      });
    }

    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      normalized: normalized,
    };
  }

  // リースの識別子キー（Client-ID優先、無ければMAC）
  function leaseIdentifierKey(lease) {
    if (!lease) return null;
    if (lease.clientIdType !== null && lease.clientIdType !== undefined &&
        lease.clientIdBytes && lease.clientIdBytes.length > 0) {
      var typeHex = lease.clientIdType.toString(16).padStart(2, "0");
      return "cid:" + typeHex + lease.clientIdBytes.join("");
    }
    if (lease.mac) return "cid:01" + macToHex(lease.mac);
    return null;
  }

  function buildBindCommand(normalized, useClientId) {
    var n = normalized;
    if (!n.idType) {
      // 旧形式 {scopeId, ip, mac}
      var base = "dhcp scope bind " + n.scopeId + " " + n.ip + " ";
      return useClientId ? base + "ethernet " + n.mac : base + n.mac;
    }
    return "dhcp scope bind " + n.scopeId + " " + bindTargetOf(n) + " " +
      identifierLabelOf(n);
  }
  function buildDeleteCommand(bind) {
    if (bind.ipMode === "any") {
      return "no dhcp scope bind " + bind.scopeId + " * " + identifierLabelOf(bind);
    }
    return "no dhcp scope bind " + bind.scopeId + " " + bindTargetOf(bind);
  }
  // 編集用コマンド列。対象（スコープ/IP/範囲/*）が変わる場合は旧予約を消してから追加する。
  function buildEditCommands(original, normalized, useClientId) {
    var commands = [];
    if (original) {
      var sameTarget = original.scopeId === normalized.scopeId &&
        bindTargetOf(original) === bindTargetOf(normalized) &&
        (normalized.ipMode === "single" || !normalized.ipMode);
      if (!sameTarget) commands.push(buildDeleteCommand(original));
    }
    commands.push(buildBindCommand(normalized, useClientId));
    return commands;
  }
  function verifyBindPresent(binds, normalized) {
    var n = normalized.idType ? normalized : {
      scopeId: normalized.scopeId, ipMode: "single", ip: normalized.ip,
      idType: "ethernet", mac: normalized.mac,
    };
    var key = identifierKeyOf(n);
    return (binds || []).some(function (b) {
      return b.scopeId === n.scopeId &&
        bindTargetOf(b) === bindTargetOf(n) &&
        (b.identifierKey || identifierKeyOf(b)) === key;
    });
  }
  function verifyBindAbsent(binds, target) {
    return !(binds || []).some(function (b) {
      if (b.scopeId !== target.scopeId) return false;
      if (target.ipMode === "any") {
        return b.ipMode === "any" &&
          (b.identifierKey || identifierKeyOf(b)) ===
            (target.identifierKey || identifierKeyOf(target));
      }
      return bindTargetOf(b) === bindTargetOf(target);
    });
  }

  /*
   * 書き込み系コマンドの応答からエラーらしき行を拾う。
   * 正常時は応答が空（または保存完了メッセージのみ）の想定。
   */
  function detectCommandError(text) {
    var lines = String(text || "").split(/\r?\n/)
      .map(function (l) { return l.trim(); })
      .filter(Boolean);
    var errorLines = lines.filter(function (l) {
      return /エラー|error|不適当|invalid|failed|失敗|確認してください|permission denied/i.test(l);
    });
    return { hasError: errorLines.length > 0, errorLines: errorLines, lines: lines };
  }

  function filterLeases(leases, query) {
    var q = String(query || "").trim().toLowerCase();
    if (!q) return (leases || []).slice();
    return (leases || []).filter(function (l) {
      return [l.ip, l.mac, l.clientId, l.hostname, String(l.scopeId),
        vendorForMac(l.mac || ""), vendorLabel(l.mac || "")]
        .join(" ").toLowerCase().indexOf(q) !== -1;
    });
  }
  function sortLeases(leases, key, direction) {
    var dir = direction === "desc" ? -1 : 1;
    return (leases || []).slice().sort(function (a, b) {
      var cmp = 0;
      if (key === "ip") cmp = (ipv4ToInt(a.ip) || 0) - (ipv4ToInt(b.ip) || 0);
      else if (key === "remainingSec") {
        var av = a.remainingSec === null ? Infinity : a.remainingSec;
        var bv = b.remainingSec === null ? Infinity : b.remainingSec;
        cmp = av - bv;
      } else if (key === "scopeId") cmp = (a.scopeId || 0) - (b.scopeId || 0);
      else cmp = String(a[key] || "").localeCompare(String(b[key] || ""), "ja");
      if (cmp === 0) cmp = (ipv4ToInt(a.ip) || 0) - (ipv4ToInt(b.ip) || 0);
      return cmp * dir;
    });
  }


  // ---- スコープ編集ロジック ----

  // ネットマスク入力（"24" / "/24" / "255.255.255.0"）を検証する。
  // 戻り値: { prefix, dotted, token } | null（tokenはコマンド生成に使う表記）
  function parseNetmask(value) {
    if (value === null || value === undefined) return null;
    var text = String(value).trim();
    if (!text) return null;
    var prefix = null;
    var token = null;
    var m = text.match(/^\/?(\d{1,2})$/);
    if (m) {
      prefix = Number(m[1]);
      if (prefix > 32) return null;
      token = String(prefix);
    } else if (parseIPv4(text)) {
      var maskInt = ipv4ToInt(text);
      // 連続した1の後に0が続く形か（非連続マスクは弾く）
      var seenZero = false;
      prefix = 0;
      for (var i = 31; i >= 0; i -= 1) {
        var bit = Math.floor(maskInt / Math.pow(2, i)) % 2;
        if (bit === 1) {
          if (seenZero) return null;
          prefix += 1;
        } else {
          seenZero = true;
        }
      }
      token = text;
    } else {
      return null;
    }
    var dotted = intToIPv4(prefix === 0 ? 0 : 4294967296 - Math.pow(2, 32 - prefix));
    return { prefix: prefix, dotted: dotted, token: token };
  }
  function subnetBounds(ip, prefix) {
    var v = ipv4ToInt(ip);
    if (v === null || prefix === null || prefix === undefined) return null;
    var size = Math.pow(2, 32 - prefix);
    var network = Math.floor(v / size) * size;
    return { network: network, broadcast: network + size - 1 };
  }

  var EXPIRE_DEFAULT_MINUTES = 72 * 60;
  // expire/maxexpire 入力: 空（初期値72:00）/ 分 / H:MM / infinity
  function parseExpireValue(value) {
    var text = value === null || value === undefined ? "" : String(value).trim();
    if (!text) return { raw: null, minutes: EXPIRE_DEFAULT_MINUTES, explicit: false };
    if (/^infinity$/i.test(text)) return { raw: "infinity", minutes: Infinity, explicit: true };
    if (/^\d+$/.test(text)) {
      var minutes = Number(text);
      if (minutes < 1 || minutes > 2147483647) return { error: true };
      return { raw: String(minutes), minutes: minutes, explicit: true };
    }
    var m = text.match(/^(\d+):(\d{1,2})$/);
    if (m && Number(m[2]) <= 59) {
      var total = Number(m[1]) * 60 + Number(m[2]);
      if (total < 1) return { error: true };
      return { raw: Number(m[1]) + ":" + String(Number(m[2])).padStart(2, "0"), minutes: total, explicit: true };
    }
    return { error: true };
  }

  // except 入力（カンマ/空白区切り、IPまたはIP-IP範囲）をパースし正規化する
  function parseExceptInput(value) {
    var errors = [];
    var ranges = [];
    var tokens = String(value || "").split(/[\s,]+/).filter(Boolean);
    tokens.forEach(function (tok) {
      var parts = tok.split("-");
      if (parts.length === 1 && parseIPv4(parts[0])) {
        ranges.push({ start: parseIPv4(parts[0]), end: parseIPv4(parts[0]) });
      } else if (parts.length === 2 && parseIPv4(parts[0]) && parseIPv4(parts[1])) {
        if (ipv4ToInt(parts[0]) > ipv4ToInt(parts[1])) {
          errors.push(t("errExceptRangeOrder", { token: tok }));
        } else {
          ranges.push({ start: parseIPv4(parts[0]), end: parseIPv4(parts[1]) });
        }
      } else {
        errors.push(t("errExceptFormat", { token: tok }));
      }
    });
    return { excepts: canonicalExcepts(ranges), errors: errors };
  }
  // except 範囲列をソートし、重なり・隣接をマージした正規形にする
  function canonicalExcepts(ranges) {
    var sorted = (ranges || []).filter(function (r) { return r && r.start && r.end; })
      .map(function (r) {
        return ipv4ToInt(r.start) <= ipv4ToInt(r.end)
          ? { start: r.start, end: r.end } : { start: r.end, end: r.start };
      })
      .sort(function (a, b) { return ipv4ToInt(a.start) - ipv4ToInt(b.start); });
    var merged = [];
    sorted.forEach(function (r) {
      var last = merged[merged.length - 1];
      if (last && ipv4ToInt(r.start) <= ipv4ToInt(last.end) + 1) {
        if (ipv4ToInt(r.end) > ipv4ToInt(last.end)) last.end = r.end;
      } else {
        merged.push({ start: r.start, end: r.end });
      }
    });
    return merged;
  }
  function exceptsEqual(a, b) {
    var ca = canonicalExcepts(a), cb = canonicalExcepts(b);
    if (ca.length !== cb.length) return false;
    return ca.every(function (r, i) { return r.start === cb[i].start && r.end === cb[i].end; });
  }

  // パース済みスコープを、入力正規化形と同じ形へ変換する（差分比較・照合用）
  function scopeToNormalized(scope) {
    if (!scope) return null;
    var mask = scope.netmask ? parseNetmask(scope.netmask) : null;
    var expire = parseExpireValue(scope.expire || "");
    var maxexpire = parseExpireValue(scope.maxexpire || "");
    return {
      id: scope.id,
      start: scope.start, end: scope.end,
      prefix: mask ? mask.prefix : null,
      netmaskToken: mask ? mask.token : null,
      excepts: canonicalExcepts(scope.excepts || []),
      gateway: scope.gateway ? (parseIPv4(scope.gateway) || scope.gateway) : null,
      expireRaw: expire.error ? scope.expire : expire.raw,
      expireMinutes: expire.error ? null : expire.minutes,
      maxexpireRaw: maxexpire.error ? scope.maxexpire : maxexpire.raw,
      maxexpireMinutes: maxexpire.error ? null : maxexpire.minutes,
      leaseType: scope.leaseType || "bind-priority",
      fallback: scope.fallback || null,
    };
  }

  // 既存スコープと正規化入力の差分。lease typeだけの変更を本体再定義と分ける。
  function compareScope(original, normalized) {
    if (!original) return { bodyChanged: true, leaseTypeChanged: normalized.leaseType === "bind-only", changed: true };
    var o = scopeToNormalized(original);
    var bodyChanged =
      o.start !== normalized.start || o.end !== normalized.end ||
      (o.prefix !== null && normalized.prefix !== null && o.prefix !== normalized.prefix) ||
      !exceptsEqual(o.excepts, normalized.excepts) ||
      o.gateway !== normalized.gateway ||
      o.expireMinutes !== normalized.expireMinutes ||
      o.maxexpireMinutes !== normalized.maxexpireMinutes;
    var leaseTypeChanged =
      o.leaseType !== normalized.leaseType || o.fallback !== normalized.fallback;
    return { bodyChanged: bodyChanged, leaseTypeChanged: leaseTypeChanged, changed: bodyChanged || leaseTypeChanged };
  }

  /*
   * スコープ入力の検証。
   * input: { id, start, end, netmask, excepts(文字列), gateway, expire, maxexpire, leaseType, fallback }
   * context: { scopes, binds, editingId }  editingId があれば編集、無ければ追加。
   */
  function validateScopeInput(input, context) {
    var errors = [];
    var warnings = [];
    var scopes = (context && context.scopes) || [];
    var binds = (context && context.binds) || [];
    var editingId = context && context.editingId !== undefined && context.editingId !== null
      ? Number(context.editingId) : null;
    var original = editingId !== null
      ? scopes.filter(function (s) { return s.id === editingId; })[0] || null : null;

    var idText = String(input.id === undefined || input.id === null ? "" : input.id).trim();
    var id = /^\d+$/.test(idText) ? Number(idText) : null;
    if (id === null || id < 1 || id > 65535) errors.push(t("errScopeNumber"));
    if (editingId !== null && id !== editingId) errors.push(t("errScopeNumberImmutable"));
    if (editingId === null && id !== null &&
        scopes.some(function (s) { return s.id === id; })) {
      errors.push(t("errScopeNumberUsed", { id: id }));
    }
    if (editingId !== null && !original) errors.push(t("errScopeNotFound", { id: editingId }));

    var start = parseIPv4(String(input.start || "").trim());
    var end = parseIPv4(String(input.end || "").trim());
    if (!start) errors.push(t("errStartIpFormat"));
    if (!end) errors.push(t("errEndIpFormat"));
    if (start && end && ipv4ToInt(start) > ipv4ToInt(end)) {
      errors.push(t("errRangeOrder"));
    }

    var netmaskText = String(input.netmask || "").trim();
    var mask = netmaskText ? parseNetmask(netmaskText) : null;
    if (netmaskText && !mask) {
      errors.push(t("errNetmaskFormat"));
    }
    if (editingId === null && !netmaskText) errors.push(t("errNetmaskRequired"));

    var exceptResult = parseExceptInput(input.excepts);
    errors = errors.concat(exceptResult.errors);
    var excepts = exceptResult.excepts;

    var gatewayText = String(input.gateway || "").trim();
    var gateway = gatewayText ? parseIPv4(gatewayText) : null;
    if (gatewayText && !gateway) errors.push(t("errGatewayFormat"));

    var expire = parseExpireValue(input.expire);
    if (expire.error) errors.push(t("errExpireFormat"));
    var maxexpire = parseExpireValue(input.maxexpire);
    if (maxexpire.error) errors.push(t("errMaxexpireFormat"));
    var expireOrderError = !expire.error && !maxexpire.error &&
      expire.minutes > maxexpire.minutes;
    if (expireOrderError) {
      errors.push(t("errExpireOrder"));
    }

    var leaseType = String(input.leaseType || "bind-priority").trim().toLowerCase();
    if (["bind-priority", "bind-only"].indexOf(leaseType) === -1) {
      errors.push(t("errLeaseType"));
      leaseType = "bind-priority";
    }
    var fallbackText = String(input.fallback === undefined || input.fallback === null ? "" : input.fallback).trim();
    var fallback = null;
    if (fallbackText) {
      if (!/^\d+$/.test(fallbackText)) {
        errors.push(t("errFallbackInteger"));
      } else {
        fallback = Number(fallbackText);
      }
    }
    if (leaseType === "bind-priority" && fallback !== null) {
      errors.push(t("errFallbackOnlyBindOnly"));
    }
    if (fallback !== null) {
      if (fallback === id) {
        errors.push(t("errFallbackSelf"));
      } else if (!scopes.some(function (s) { return s.id === fallback; })) {
        errors.push(t("errFallbackMissing", { id: fallback }));
      }
    }

    if (!start || !end || id === null) {
      return { ok: false, errors: errors, warnings: warnings, normalized: null, changes: null };
    }

    // サブネット整合
    if (mask) {
      var bounds = subnetBounds(start, mask.prefix);
      if (ipv4ToInt(end) > bounds.broadcast) {
        errors.push(t("errSubnetCross", { prefix: mask.prefix }));
      } else {
        if (ipv4ToInt(start) === bounds.network) {
          warnings.push(t("warnNetworkAddress", { ip: intToIPv4(bounds.network) }));
        }
        if (ipv4ToInt(end) === bounds.broadcast) {
          warnings.push(t("warnBroadcastAddress", { ip: intToIPv4(bounds.broadcast) }));
        }
      }
      if (gateway) {
        var gw = ipv4ToInt(gateway);
        if (gw < bounds.network || gw > bounds.broadcast) {
          errors.push(t("errGatewayOutsideSubnet", { ip: gateway, prefix: mask.prefix }));
        } else {
          if (!ipInRange(gateway, start, end)) {
            warnings.push(t("warnGatewayOutsideScope", { ip: gateway }));
          }
          if (gw === bounds.network || gw === bounds.broadcast) {
            warnings.push(t("warnGatewayNetworkBroadcast"));
          }
        }
      }
    } else if (gateway && !ipInRange(gateway, start, end)) {
      warnings.push(t("warnGatewayOutsideScope", { ip: gateway }));
    }
    if (gateway && excepts.some(function (r) { return ipInRange(gateway, r.start, r.end); })) {
      warnings.push(t("warnGatewayExcepted", { ip: gateway }));
    }

    // except は範囲内
    excepts.forEach(function (r) {
      if (!ipInRange(r.start, start, end) || !ipInRange(r.end, start, end)) {
        errors.push(t("errExceptOutsideScope",
          { range: r.start === r.end ? r.start : r.start + "–" + r.end }));
      }
    });
    var exceptCount = excepts.reduce(function (acc, r) {
      return acc + (ipv4ToInt(r.end) - ipv4ToInt(r.start) + 1);
    }, 0);
    if (exceptCount >= ipv4ToInt(end) - ipv4ToInt(start) + 1) {
      warnings.push(t("warnExceptCoversAll"));
    }

    // 他スコープとの範囲重複
    var rangeUnchanged = original && original.start === start && original.end === end;
    scopes.forEach(function (s) {
      if (s.id === id || !s.start || !s.end) return;
      var overlaps = ipv4ToInt(start) <= ipv4ToInt(s.end) && ipv4ToInt(s.start) <= ipv4ToInt(end);
      if (!overlaps) return;
      if (rangeUnchanged) {
        warnings.push(t("warnScopeOverlapExisting", { id: s.id, start: s.start, end: s.end }));
      } else {
        errors.push(t("errScopeOverlap", { id: s.id, start: s.start, end: s.end }));
      }
    });

    // 既存バインドが新範囲/exceptに収まるか（勝手に消さずエラーで止める）
    if (editingId !== null) {
      var orphaned = [];
      binds.filter(function (b) { return b.scopeId === editingId; }).forEach(function (b) {
        var rangeMatch = String(b.ipToken || "").match(/^(\d+\.\d+\.\d+\.\d+)-(\d+\.\d+\.\d+\.\d+)$/);
        if (b.ip) {
          if (!ipInRange(b.ip, start, end)) orphaned.push(t("orphanOutside", { target: b.ip, identifier: b.identifier }));
          else if (excepts.some(function (r) { return ipInRange(b.ip, r.start, r.end); })) {
            orphaned.push(t("orphanExcept", { target: b.ip, identifier: b.identifier }));
          }
        } else if (rangeMatch && parseIPv4(rangeMatch[1]) && parseIPv4(rangeMatch[2])) {
          if (!ipInRange(rangeMatch[1], start, end) || !ipInRange(rangeMatch[2], start, end)) {
            orphaned.push(t("orphanOutside", { target: b.ipToken, identifier: b.identifier }));
          } else if (excepts.some(function (r) {
            return ipv4ToInt(rangeMatch[1]) <= ipv4ToInt(r.end) &&
              ipv4ToInt(r.start) <= ipv4ToInt(rangeMatch[2]);
          })) {
            orphaned.push(t("orphanExceptOverlap", { target: b.ipToken, identifier: b.identifier }));
          }
        }
        // "*" 形式はIPを持たないため対象外
      });
      if (orphaned.length > 0) {
        errors.push(t("errOrphanedBinds", { list: orphaned.join(" / ") }));
      }
    }

    var normalized = {
      id: id, start: start, end: end,
      prefix: mask ? mask.prefix : (original ? scopeToNormalized(original).prefix : null),
      netmaskToken: mask ? mask.token : null,
      excepts: excepts,
      gateway: gateway,
      expireRaw: expire.error ? null : expire.raw,
      expireMinutes: expire.error ? null : expire.minutes,
      maxexpireRaw: maxexpire.error ? null : maxexpire.raw,
      maxexpireMinutes: maxexpire.error ? null : maxexpire.minutes,
      leaseType: leaseType,
      fallback: leaseType === "bind-only" ? fallback : null,
    };
    if (expireOrderError && original) {
      var originalNorm = scopeToNormalized(original);
      if (originalNorm.expireMinutes === expire.minutes &&
          originalNorm.maxexpireMinutes === maxexpire.minutes) {
        // 既存設定のままなら、リース種別だけの変更等を止めない
        errors = errors.filter(function (e) {
          return e !== t("errExpireOrder");
        });
        warnings.push(t("warnExpireOrderExisting"));
      }
    }
    var changes = compareScope(original, normalized);
    if (changes.bodyChanged && !normalized.netmaskToken) {
      errors.push(t("errNetmaskRequiredBody"));
    }
    if (original && original.start && !original.netmask && mask) {
      warnings.push(t("warnNetmaskUnknown"));
    }
    if (changes.bodyChanged) {
      warnings.push(t("warnScopeRedefine"));
    }
    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      normalized: normalized,
      changes: changes,
    };
  }

  function buildScopeCommand(normalized) {
    var cmd = "dhcp scope " + normalized.id + " " + normalized.start + "-" + normalized.end +
      "/" + normalized.netmaskToken;
    if (normalized.excepts.length > 0) {
      cmd += " except " + normalized.excepts.map(function (r) {
        return r.start === r.end ? r.start : r.start + "-" + r.end;
      }).join(" ");
    }
    if (normalized.gateway) cmd += " gateway " + normalized.gateway;
    if (normalized.expireRaw) cmd += " expire " + normalized.expireRaw;
    if (normalized.maxexpireRaw) cmd += " maxexpire " + normalized.maxexpireRaw;
    return cmd;
  }
  function buildLeaseTypeCommand(normalized) {
    if (normalized.leaseType === "bind-only") {
      return "dhcp scope lease type " + normalized.id + " bind-only" +
        (normalized.fallback ? " fallback=" + normalized.fallback : "");
    }
    return "no dhcp scope lease type " + normalized.id;
  }
  // 追加/編集コマンド列。本体変更時のみ dhcp scope を再定義する。
  function buildScopeCommands(original, normalized) {
    var changes = compareScope(original, normalized);
    var commands = [];
    if (!original) {
      commands.push(buildScopeCommand(normalized));
      if (normalized.leaseType === "bind-only") commands.push(buildLeaseTypeCommand(normalized));
      return commands;
    }
    if (changes.bodyChanged) commands.push(buildScopeCommand(normalized));
    if (changes.leaseTypeChanged) commands.push(buildLeaseTypeCommand(normalized));
    return commands;
  }

  /*
   * スコープ削除コマンド列: バインド → オプション → lease type → スコープ。
   * 削除コマンドを安全に生成できない予約（"*"形式など）や、
   * 他スコープのfallback参照がある場合は blockers を返して削除を止める。
   */
  function buildScopeDeleteCommands(scope, scopes, binds) {
    var commands = [];
    var blockers = [];
    if ((scopes || []).length <= 1) {
      blockers.push(t("errScopeDeleteLast"));
    }
    (scopes || []).forEach(function (s) {
      if (s.id !== scope.id && s.fallback === scope.id) {
        blockers.push(t("errScopeFallbackBlocker", { id: s.id }));
      }
    });
    var seenCommands = {};
    (binds || []).filter(function (b) { return b.scopeId === scope.id; })
      .slice()
      .sort(function (a, b) {
        var av = ipv4ToInt(a.ip || a.ipStart);
        var bv = ipv4ToInt(b.ip || b.ipStart);
        av = av === null ? Infinity : av;
        bv = bv === null ? Infinity : bv;
        return av - bv;
      })
      .forEach(function (b) {
        if (!b.editable) {
          blockers.push(t("errScopeDeleteUnknownBind", { raw: b.raw, kind: b.kind }));
          return;
        }
        var cmd = buildDeleteCommand(b);
        if (!seenCommands[cmd]) {
          seenCommands[cmd] = true;
          commands.push(cmd);
        }
      });
    (scope.options || []).forEach(function (option) {
      commands.push("no dhcp scope option " + scope.id + (option.text ? " " + option.text : ""));
    });
    if (scope.leaseType) commands.push("no dhcp scope lease type " + scope.id);
    commands.push("no dhcp scope " + scope.id);
    return { ok: blockers.length === 0, commands: commands, blockers: blockers };
  }

  function verifyScopePresent(scopes, normalized) {
    var found = (scopes || []).filter(function (s) { return s.id === normalized.id; })[0];
    if (!found || !found.start) return false;
    var actual = scopeToNormalized(found);
    return actual.start === normalized.start && actual.end === normalized.end &&
      (normalized.prefix === null || actual.prefix === normalized.prefix) &&
      exceptsEqual(actual.excepts, normalized.excepts) &&
      actual.gateway === normalized.gateway &&
      actual.expireMinutes === normalized.expireMinutes &&
      actual.maxexpireMinutes === normalized.maxexpireMinutes &&
      actual.leaseType === normalized.leaseType &&
      actual.fallback === normalized.fallback;
  }
  function verifyScopeAbsent(scopes, binds, scopeId) {
    var scopeGone = !(scopes || []).some(function (s) { return s.id === scopeId && s.start; });
    var bindsGone = !(binds || []).some(function (b) { return b.scopeId === scopeId; });
    return scopeGone && bindsGone;
  }
  // 本体再定義後も既存バインドが保持されているか
  function verifyBindsPreserved(beforeBinds, afterBinds, scopeId) {
    var afterKeys = {};
    (afterBinds || []).forEach(function (b) { afterKeys[b.key] = true; });
    return (beforeBinds || []).filter(function (b) { return b.scopeId === scopeId; })
      .every(function (b) { return afterKeys[b.key]; });
  }

  /*
   * モックモード用合成データ（192.168.1.0/24、架空のMAC/ホスト名のみ）。
   * 実在のネットワーク情報は含まない。
   */

  var MOCK = {
    config: [
      "# RTX1300 Rev.23.00.19 (mock)",
      "dhcp service server",
      "dhcp server rfc2131 compliant except remain-silent",
      "dhcp scope 1 192.168.1.2-192.168.1.191/24 except 192.168.1.2-192.168.1.9 gateway 192.168.1.1 expire 72:00 maxexpire 72:00",
      "dhcp scope 2 192.168.1.192-192.168.1.254/24 gateway 192.168.1.1 expire 24:00",
      "dhcp scope lease type 2 bind-only fallback=1",
      "dhcp scope bind 1 192.168.1.10 ethernet aa:bb:cc:00:00:01",
      "dhcp scope bind 1 192.168.1.11 ethernet aa:bb:cc:00:00:02",
      "dhcp scope bind 2 192.168.1.200 ethernet aa:bb:cc:00:00:03",
      "dhcp scope bind 1 192.168.1.20 text mock-printer",
      "dhcp scope bind 1 192.168.1.21 02 6d 6f 63 6b 2d 69 64",
      "dhcp scope bind 1 192.168.1.22 ipcp",
      "dhcp scope bind 1 192.168.1.30-192.168.1.39 b8:27:eb:*",
      "dhcp scope bind 1 * text mock-wildcard",
      "dhcp scope option 1 dns=192.168.1.1",
      "dhcp scope option 2 domain=mock.example",
    ].join("\n"),
    status: [
      "DHCPスコープ番号: 1",
      "  ネットワークアドレス: 192.168.1.0",
      "  全アドレス数: 182",
      "  割り当て中アドレス数: 4",
      "  空きアドレス数: 178",
      "  割り当て中アドレス: 192.168.1.10",
      "    クライアントイーサネットアドレス: aa:bb:cc:00:00:01",
      "    ホスト名: mock-desktop",
      "    リース残時間: 2日 3時間 4分 5秒",
      "  割り当て中アドレス: 192.168.1.50",
      "    (タイプ) クライアントID: (01) aa bb cc 00 00 10",
      "    ホスト名: mock-phone",
      "    リース残時間: 20時間 15分 0秒",
      "  割り当て中アドレス: 192.168.1.51",
      "    クライアントイーサネットアドレス: aa:bb:cc:00:00:11",
      "    ホスト名: mock-laptop",
      "    リース残時間: 5時間 0分 30秒",
      "  割り当て中アドレス: 192.168.1.52",
      "    クライアントイーサネットアドレス: b8:27:eb:00:00:12",
      "    ホスト名: mock-raspberrypi",
      "    リース残時間: 0日 0時間 45分 10秒",
      "  割り当て中アドレス: 192.168.1.53",
      "    (タイプ) クライアントID: (00) 6d 6f 63 6b 2d 70 72 69 6e 74 65 72",
      "    ホスト名: mock-text-client",
      "    リース残時間: 1時間 0分 0秒",
      "  割り当て中アドレス: 192.168.1.54",
      "    (タイプ) クライアントID: (02) 6d 6f 63 6b 2d 69 64",
      "    ホスト名: mock-raw-client",
      "    リース残時間: 2時間 0分 0秒",
      "DHCPスコープ番号: 2",
      "  ネットワークアドレス: 192.168.1.0",
      "  全アドレス数: 63",
      "  割り当て中アドレス数: 1",
      "  空きアドレス数: 62",
      "  割り当て中アドレス: 192.168.1.200",
      "    クライアントイーサネットアドレス: aa:bb:cc:00:00:03",
      "    ホスト名: mock-server",
      "    リース残時間: 23時間 59分 59秒",
    ].join("\n"),
    arp: [
      "192.168.1.1    aa:bb:cc:00:00:fe  lan1",
      "192.168.1.10   aa:bb:cc:00:00:01  lan1",
      "192.168.1.50   aa:bb:cc:00:00:10  lan1",
      "192.168.1.80   aa:bb:cc:00:00:20  lan1",
      "192.168.1.81   b8:27:eb:00:00:21  lan1 permanent",
      "192.168.1.200  aa:bb:cc:00:00:03  lan1",
    ].join("\n"),
  };

  var api = {
    ADDRESS_MAP_CAP: ADDRESS_MAP_CAP,
    escapeHtml: escapeHtml,
    parseIPv4: parseIPv4,
    ipv4ToInt: ipv4ToInt,
    intToIPv4: intToIPv4,
    ipInRange: ipInRange,
    normalizeMac: normalizeMac,
    isMac: isMac,
    STRINGS: STRINGS,
    OUI_META: OUI_META,
    setLanguage: setLanguage,
    getLanguage: getLanguage,
    t: t,
    vendorForMac: vendorForMac,
    vendorDisplayName: vendorDisplayName,
    vendorLabel: vendorLabel,
    isLocallyAdministeredMac: isLocallyAdministeredMac,
    normalizeOui: normalizeOui,
    normalizeRawHex: normalizeRawHex,
    isValidTextId: isValidTextId,
    identifierKeyOf: identifierKeyOf,
    identifierLabelOf: identifierLabelOf,
    bindTargetOf: bindTargetOf,
    leaseIdentifierKey: leaseIdentifierKey,
    classifyBind: classifyBind,
    parseRfc2131: parseRfc2131,
    parseConfig: parseConfig,
    parseLeaseRemaining: parseLeaseRemaining,
    formatRemaining: formatRemaining,
    parseDhcpStatus: parseDhcpStatus,
    parseArp: parseArp,
    arpWithoutLease: arpWithoutLease,
    scopeSize: scopeSize,
    isExcepted: isExcepted,
    buildAddressMap: buildAddressMap,
    validateBindInput: validateBindInput,
    buildBindCommand: buildBindCommand,
    buildDeleteCommand: buildDeleteCommand,
    buildEditCommands: buildEditCommands,
    parseNetmask: parseNetmask,
    parseExpireValue: parseExpireValue,
    parseExceptInput: parseExceptInput,
    canonicalExcepts: canonicalExcepts,
    scopeToNormalized: scopeToNormalized,
    compareScope: compareScope,
    validateScopeInput: validateScopeInput,
    buildScopeCommand: buildScopeCommand,
    buildLeaseTypeCommand: buildLeaseTypeCommand,
    buildScopeCommands: buildScopeCommands,
    buildScopeDeleteCommands: buildScopeDeleteCommands,
    verifyScopePresent: verifyScopePresent,
    verifyScopeAbsent: verifyScopeAbsent,
    verifyBindsPreserved: verifyBindsPreserved,
    verifyBindPresent: verifyBindPresent,
    verifyBindAbsent: verifyBindAbsent,
    detectCommandError: detectCommandError,
    filterLeases: filterLeases,
    sortLeases: sortLeases,
    MOCK: MOCK,
  };
  global.DhcpPanel = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
