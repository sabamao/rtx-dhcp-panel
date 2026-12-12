// DHCP管理パネル 純粋ロジックのテスト（Node標準テストランナー）
// 実行: node --test tests/app.test.mjs
// フィクスチャはすべて合成データ（192.168.1.0/24、架空MAC/ホスト名）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const readPanel = (name) => readFileSync(join(here, "..", name), "utf8");
const html = readPanel("index.html");
const css = readPanel("style.css");
const i18nJs = readPanel("i18n.js");
const ouiJs = readPanel("oui-data.js");
const coreJs = readPanel("core.js");
const appJs = readPanel("app.js");
// 静的チェック用: 全配布ファイルの連結
const all = [html, css, i18nJs, ouiJs, coreJs, appJs].join("\n");

// index.html と同じ読み込み順（i18n -> oui-data -> core）で評価する
const sandbox = { console };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
for (const src of [i18nJs, ouiJs, coreJs]) vm.runInContext(src, sandbox);
const P = sandbox.DhcpPanel;
assert.ok(P, "DhcpPanel API must be exported");
// vm realm の配列/オブジェクトは prototype が異なるため、deepEqual 前に素の値へ変換する
const plain = (v) => JSON.parse(JSON.stringify(v));

const CONFIG = [
  "# RTX1300 Rev.23.00.19 (synthetic)",
  "ip lan1 address 192.168.1.1/24",
  "dhcp service server",
  "dhcp server rfc2131 compliant except remain-silent",
  "dhcp scope 1 192.168.1.2-192.168.1.191/24 except 192.168.1.2-192.168.1.9 192.168.1.100 gateway 192.168.1.1 expire 72:00 maxexpire 96:00",
  "dhcp scope 2 192.168.1.192-192.168.1.254/24 gateway 192.168.1.1 expire infinity",
  "dhcp scope lease type 1 bind-priority",
  "dhcp scope lease type 2 bind-only fallback=1",
  "dhcp scope bind 1 192.168.1.10 ethernet aa:bb:cc:00:00:01",
  "dhcp scope bind 1 192.168.1.11 aa:bb:cc:00:00:02",
  "dhcp scope bind 1 192.168.1.20 text synthetic-printer",
  "dhcp scope bind 1 192.168.1.30-192.168.1.39 ipcp",
  "dhcp scope bind 2 192.168.1.200 ethernet aa:bb:cc:00:00:03",
  "dhcp scope bind 2 * text synthetic-wildcard",
  "dhcp scope bind 2 192.168.1.201 01 aa bb cc 00 00 04",
  "dhcp scope option 1 dns=192.168.1.1",
].join("\n");

const STATUS = [
  "DHCPスコープ番号: 1",
  "  ネットワークアドレス: 192.168.1.0",
  "  全アドレス数: 181",
  "  割り当て中アドレス数: 3",
  "  空きアドレス数: 178",
  "  割り当て中アドレス: 192.168.1.10",
  "    クライアントイーサネットアドレス: aa:bb:cc:00:00:01",
  "    ホスト名: synthetic-desktop",
  "    リース残時間: 2日 3時間 4分 5秒",
  "  割り当て中アドレス: 192.168.1.50",
  "    (タイプ) クライアントID: (01) aa bb cc 00 00 10",
  "    ホスト名: synthetic-phone",
  "    リース残時間: 20時間 15分 0秒",
  "  割り当て中アドレス: 192.168.1.51",
  "    クライアントイーサネットアドレス: aa:bb:cc:00:00:11",
  "    何か未知の行: xyz",
  "    リース残時間: 45分 10秒",
  "DHCPスコープ番号: 2",
  "  ネットワークアドレス: 192.168.1.0",
  "  全アドレス数: 63",
  "  割り当て中アドレス数: 1",
  "  空きアドレス数: 62",
  "  割り当て中アドレス: 192.168.1.200",
  "    クライアントイーサネットアドレス: aa:bb:cc:00:00:03",
  "    ホスト名: synthetic-server",
  "    リース残時間: 無期限",
].join("\n");

const ARP = [
  "192.168.1.1    aa:bb:cc:00:00:fe  lan1",
  "192.168.1.10   aa:bb:cc:00:00:01  lan1",
  "192.168.1.80   aa:bb:cc:00:00:20  lan1",
  "192.168.1.81   aa:bb:cc:00:00:21  lan1 permanent",
  "garbage line without addresses",
].join("\n");

test("IPv4 / MAC の正規化と検証", () => {
  assert.equal(P.parseIPv4("192.168.1.10"), "192.168.1.10");
  assert.equal(P.parseIPv4("192.168.1.256"), null);
  assert.equal(P.parseIPv4("192.168.01.1"), null);
  assert.equal(P.parseIPv4("not-an-ip"), null);
  assert.equal(P.intToIPv4(P.ipv4ToInt("192.168.1.254")), "192.168.1.254");
  assert.equal(P.ipInRange("192.168.1.50", "192.168.1.2", "192.168.1.191"), true);
  assert.equal(P.ipInRange("192.168.1.200", "192.168.1.2", "192.168.1.191"), false);

  assert.equal(P.normalizeMac("AA-BB-CC-00-00-01"), "aa:bb:cc:00:00:01");
  assert.equal(P.normalizeMac("aabb.cc00.0001"), "aa:bb:cc:00:00:01");
  assert.equal(P.normalizeMac("aabbcc000001"), "aa:bb:cc:00:00:01");
  assert.equal(P.normalizeMac("aa bb cc 00 00 01"), "aa:bb:cc:00:00:01");
  assert.equal(P.normalizeMac("aa:bb:cc:00:00"), null);
  assert.equal(P.normalizeMac("zz:bb:cc:00:00:01"), null);
});

test("rfc2131 compliant から use-clientid を判定する", () => {
  assert.equal(P.parseRfc2131(["on"]).useClientId, true);
  assert.equal(P.parseRfc2131(["off"]).useClientId, false);
  assert.equal(P.parseRfc2131(["use-clientid"]).useClientId, true);
  assert.equal(P.parseRfc2131(["except", "remain-silent"]).useClientId, true);
  assert.equal(P.parseRfc2131(["except", "use-clientid"]).useClientId, false);
  assert.equal(P.parseRfc2131(["except", "remain-silent", "use-clientid"]).useClientId, false);
  assert.equal(P.parseRfc2131([]).useClientId, null);
});

test("show config パース: service / scope / except / lease type / bind", () => {
  const cfg = P.parseConfig(CONFIG);
  assert.equal(cfg.service, "server");
  assert.equal(cfg.rfc2131.useClientId, true);
  assert.equal(cfg.scopes.length, 2);

  const s1 = cfg.scopes[0];
  assert.equal(s1.id, 1);
  assert.equal(s1.start, "192.168.1.2");
  assert.equal(s1.end, "192.168.1.191");
  assert.equal(s1.netmask, "24");
  assert.deepEqual(
    plain(s1.excepts.map((r) => [r.start, r.end])),
    [["192.168.1.2", "192.168.1.9"], ["192.168.1.100", "192.168.1.100"]],
  );
  assert.equal(s1.gateway, "192.168.1.1");
  assert.equal(s1.expire, "72:00");
  assert.equal(s1.maxexpire, "96:00");
  assert.equal(s1.leaseType, "bind-priority");
  assert.equal(s1.fallback, null);

  const s2 = cfg.scopes[1];
  assert.equal(s2.leaseType, "bind-only");
  assert.equal(s2.fallback, 1);
  assert.equal(s2.expire, "infinity");
});

test("bind 分類: 全形式が編集可（ethernet/MAC/text/ipcp/range/*/raw）", () => {
  const cfg = P.parseConfig(CONFIG);
  const byIp = Object.fromEntries(cfg.binds.filter((b) => b.ip).map((b) => [b.ip, b]));

  assert.equal(byIp["192.168.1.10"].kind, "ethernet");
  assert.equal(byIp["192.168.1.10"].editable, true);
  assert.equal(byIp["192.168.1.10"].mac, "aa:bb:cc:00:00:01");

  assert.equal(byIp["192.168.1.11"].kind, "mac");
  assert.equal(byIp["192.168.1.11"].editable, true);

  assert.equal(byIp["192.168.1.20"].kind, "text");
  assert.equal(byIp["192.168.1.20"].idType, "text");
  assert.equal(byIp["192.168.1.20"].textId, "synthetic-printer");
  assert.equal(byIp["192.168.1.20"].editable, true);

  const range = cfg.binds.find((b) => b.ipToken === "192.168.1.30-192.168.1.39");
  assert.equal(range.ipMode, "range");
  assert.equal(range.ipStart, "192.168.1.30");
  assert.equal(range.ipEnd, "192.168.1.39");
  assert.equal(range.idType, "ipcp");
  assert.equal(range.editable, true);
  assert.equal(range.ip, null);

  const wildcard = cfg.binds.find((b) => b.ipToken === "*");
  assert.equal(wildcard.ipMode, "any");
  assert.equal(wildcard.idType, "text");
  assert.equal(wildcard.textId, "synthetic-wildcard");
  assert.equal(wildcard.editable, true);

  assert.equal(byIp["192.168.1.201"].kind, "raw");
  assert.equal(byIp["192.168.1.201"].idType, "raw");
  assert.equal(byIp["192.168.1.201"].rawHex, "01 aa bb cc 00 00 04");
  assert.equal(byIp["192.168.1.201"].editable, true);
  assert.equal(byIp["192.168.1.201"].mac, "aa:bb:cc:00:00:04");
});

test("show status dhcp パース", () => {
  const status = P.parseDhcpStatus(STATUS);
  assert.equal(status.scopes.length, 2);
  assert.equal(status.scopes[0].total, 181);
  assert.equal(status.scopes[0].used, 3);
  assert.equal(status.scopes[0].free, 178);
  assert.equal(status.leases.length, 4);

  const desktop = status.leases.find((l) => l.ip === "192.168.1.10");
  assert.equal(desktop.scopeId, 1);
  assert.equal(desktop.mac, "aa:bb:cc:00:00:01");
  assert.equal(desktop.hostname, "synthetic-desktop");
  assert.equal(desktop.remainingSec, 2 * 86400 + 3 * 3600 + 4 * 60 + 5);

  const phone = status.leases.find((l) => l.ip === "192.168.1.50");
  assert.equal(phone.clientId, "(01) aa bb cc 00 00 10");
  assert.equal(phone.mac, "aa:bb:cc:00:00:10");

  const noHost = status.leases.find((l) => l.ip === "192.168.1.51");
  assert.equal(noHost.hostname, "");
  assert.equal(noHost.remainingSec, 45 * 60 + 10);

  const server = status.leases.find((l) => l.ip === "192.168.1.200");
  assert.equal(server.scopeId, 2);
  assert.equal(server.remainingSec, Infinity);
});

test("リース残時間のパースと整形", () => {
  assert.equal(P.parseLeaseRemaining("1日 0時間 0分 0秒"), 86400);
  assert.equal(P.parseLeaseRemaining("3時間 4分"), 3 * 3600 + 4 * 60);
  assert.equal(P.parseLeaseRemaining("無期限"), Infinity);
  assert.equal(P.parseLeaseRemaining("不明"), null);
  assert.equal(P.formatRemaining(86400 + 3600 + 60), "1日 1時間 1分");
  assert.equal(P.formatRemaining(Infinity), "無期限");
  assert.equal(P.formatRemaining(null), "—");
});

test("show arp パースとリースなしARPの突き合わせ", () => {
  const arp = P.parseArp(ARP);
  assert.equal(arp.length, 4);
  assert.equal(arp[0].interfaceName, "lan1");
  assert.equal(arp.find((e) => e.ip === "192.168.1.81").state, "permanent");

  const cfg = P.parseConfig(CONFIG);
  const status = P.parseDhcpStatus(STATUS);
  const only = P.arpWithoutLease(arp, status.leases, cfg.binds);
  assert.deepEqual(plain(only.map((e) => e.ip)), ["192.168.1.1", "192.168.1.80", "192.168.1.81"]);
  assert.equal(only[0].bound, false);
});

test("バインド入力検証: 正常系とコマンド生成（ethernet / MACのみ）", () => {
  const cfg = P.parseConfig(CONFIG);
  const status = P.parseDhcpStatus(STATUS);
  const ctx = { scopes: cfg.scopes, binds: cfg.binds, leases: status.leases };

  const ok = P.validateBindInput(
    { scopeId: 1, ip: "192.168.1.60", mac: "AA-BB-CC-00-00-60" }, ctx);
  assert.equal(ok.ok, true);
  assert.deepEqual(plain(ok.errors), []);
  assert.equal(ok.normalized.mac, "aa:bb:cc:00:00:60");
  assert.equal(P.buildBindCommand(ok.normalized, true),
    "dhcp scope bind 1 192.168.1.60 ethernet aa:bb:cc:00:00:60");
  const macOnly = P.validateBindInput(
    { scopeId: 1, ip: "192.168.1.60", mac: "aa:bb:cc:00:00:60" },
    { ...ctx, useClientId: false });
  assert.equal(macOnly.normalized.idType, "mac");
  assert.equal(P.buildBindCommand(macOnly.normalized, false),
    "dhcp scope bind 1 192.168.1.60 aa:bb:cc:00:00:60");
});

test("バインド入力検証: 範囲外 / except / 重複 / 形式不正", () => {
  const cfg = P.parseConfig(CONFIG);
  const status = P.parseDhcpStatus(STATUS);
  const ctx = { scopes: cfg.scopes, binds: cfg.binds, leases: status.leases };

  const outside = P.validateBindInput(
    { scopeId: 1, ip: "192.168.1.220", mac: "aa:bb:cc:00:00:61" }, ctx);
  assert.equal(outside.ok, false);
  assert.match(outside.errors.join("\n"), /範囲.*外/);

  const excepted = P.validateBindInput(
    { scopeId: 1, ip: "192.168.1.5", mac: "aa:bb:cc:00:00:61" }, ctx);
  assert.equal(excepted.ok, false);
  assert.match(excepted.errors.join("\n"), /except/);

  const dupIp = P.validateBindInput(
    { scopeId: 1, ip: "192.168.1.10", mac: "aa:bb:cc:00:00:61" }, ctx);
  assert.equal(dupIp.ok, false);
  assert.match(dupIp.errors.join("\n"), /すでに.*予約/);

  const dupMac = P.validateBindInput(
    { scopeId: 1, ip: "192.168.1.61", mac: "aa:bb:cc:00:00:01" }, ctx);
  assert.equal(dupMac.ok, false);
  assert.match(dupMac.errors.join("\n"), /識別子.*予約/);

  const bad = P.validateBindInput({ scopeId: 1, ip: "999.1.1.1", mac: "xyz" }, ctx);
  assert.equal(bad.ok, false);
  assert.equal(bad.normalized, null);
  assert.ok(bad.errors.length >= 2);
});

test("バインド入力検証: リース中IPは警告（同一MAC/別MAC）", () => {
  const cfg = P.parseConfig(CONFIG);
  const status = P.parseDhcpStatus(STATUS);
  const ctx = { scopes: cfg.scopes, binds: cfg.binds, leases: status.leases };

  const other = P.validateBindInput(
    { scopeId: 1, ip: "192.168.1.50", mac: "aa:bb:cc:00:00:62" }, ctx);
  assert.equal(other.ok, true);
  assert.match(other.warnings.join("\n"), /別の端末.*リース中/);

  const same = P.validateBindInput(
    { scopeId: 1, ip: "192.168.1.51", mac: "aa:bb:cc:00:00:11" }, ctx);
  assert.equal(same.ok, true);
  assert.match(same.warnings.join("\n"), /リース中/);
});

test("編集・削除コマンド生成と照合", () => {
  const cfg = P.parseConfig(CONFIG);
  const original = cfg.binds.find((b) => b.ip === "192.168.1.10");

  assert.equal(P.buildDeleteCommand(original), "no dhcp scope bind 1 192.168.1.10");

  // 同一IPでMACだけ変更 → 追加コマンドのみ
  assert.deepEqual(
    plain(P.buildEditCommands(original,
      { scopeId: 1, ip: "192.168.1.10", mac: "aa:bb:cc:00:00:99" }, true)),
    ["dhcp scope bind 1 192.168.1.10 ethernet aa:bb:cc:00:00:99"],
  );
  // IP変更 → 削除してから追加
  assert.deepEqual(
    plain(P.buildEditCommands(original,
      { scopeId: 1, ip: "192.168.1.12", mac: "aa:bb:cc:00:00:01" }, true)),
    ["no dhcp scope bind 1 192.168.1.10",
     "dhcp scope bind 1 192.168.1.12 ethernet aa:bb:cc:00:00:01"],
  );
  // 編集中の自分自身とは重複判定しない
  const ctx = {
    scopes: cfg.scopes, binds: cfg.binds, leases: [], editingKey: original.key,
  };
  const selfEdit = P.validateBindInput(
    { scopeId: 1, ip: "192.168.1.10", mac: "aa:bb:cc:00:00:01" }, ctx);
  assert.equal(selfEdit.ok, true);

  assert.equal(P.verifyBindPresent(cfg.binds,
    { scopeId: 1, ip: "192.168.1.10", mac: "aa:bb:cc:00:00:01" }), true);
  assert.equal(P.verifyBindPresent(cfg.binds,
    { scopeId: 1, ip: "192.168.1.10", mac: "aa:bb:cc:00:00:99" }), false);
  assert.equal(P.verifyBindAbsent(cfg.binds, original), false);
  assert.equal(P.verifyBindAbsent([], original), true);
});

test("アドレスマップ: 状態判定と上限", () => {
  const cfg = P.parseConfig(CONFIG);
  const status = P.parseDhcpStatus(STATUS);
  const arp = P.parseArp(ARP);
  const map = P.buildAddressMap(cfg.scopes[0], status.leases, cfg.binds, arp);
  assert.equal(map.total, 190);
  assert.equal(map.truncated, false);
  const byIp = Object.fromEntries(map.cells.map((c) => [c.ip, c.state]));
  assert.equal(byIp["192.168.1.5"], "except");
  assert.equal(byIp["192.168.1.10"], "both");
  assert.equal(byIp["192.168.1.11"], "bind");
  assert.equal(byIp["192.168.1.50"], "lease");
  assert.equal(byIp["192.168.1.80"], "arp");
  assert.equal(byIp["192.168.1.60"], "free");

  const bigScope = {
    id: 9, start: "10.0.0.0", end: "10.0.255.255", excepts: [],
  };
  const big = P.buildAddressMap(bigScope, [], [], [], 256);
  assert.equal(big.total, 65536);
  assert.equal(big.truncated, true);
  assert.equal(big.cells.length, 256);
});

test("エラー応答検出 / 検索 / ソート / エスケープ", () => {
  assert.equal(P.detectCommandError("").hasError, false);
  assert.equal(P.detectCommandError("設定を保存しました").hasError, false);
  const err = P.detectCommandError("エラー: パラメータの数が不適当です");
  assert.equal(err.hasError, true);
  assert.equal(err.errorLines.length, 1);

  const status = P.parseDhcpStatus(STATUS);
  assert.equal(P.filterLeases(status.leases, "synthetic-phone").length, 1);
  assert.equal(P.filterLeases(status.leases, "AA:BB:CC:00:00:01").length, 1);
  assert.equal(P.filterLeases(status.leases, "").length, 4);

  const sorted = P.sortLeases(status.leases, "remainingSec", "asc");
  assert.equal(sorted[0].ip, "192.168.1.51");
  assert.equal(sorted[sorted.length - 1].ip, "192.168.1.200");

  assert.equal(P.escapeHtml('<script>"x"</script>'),
    "&lt;script&gt;&quot;x&quot;&lt;/script&gt;");
});

test("モックデータがパースでき、合成ネットワークである", () => {
  const cfg = P.parseConfig(P.MOCK.config);
  const status = P.parseDhcpStatus(P.MOCK.status);
  const arp = P.parseArp(P.MOCK.arp);
  assert.equal(cfg.scopes.length, 2);
  assert.ok(status.leases.length >= 4);
  assert.ok(arp.length >= 4);
  assert.ok(cfg.binds.every((b) => b.editable), "全形式が編集可");
  for (const kind of ["ethernet", "text", "raw", "ipcp", "oui-pool"]) {
    assert.ok(cfg.binds.some((b) => b.kind === kind), `モックに ${kind} 形式を含む`);
  }
  assert.ok(cfg.binds.some((b) => b.ipMode === "any"), "モックに * 形式を含む");
  const piLease = status.leases.find((l) => l.hostname === "mock-raspberrypi");
  assert.equal(P.vendorForMac(piLease.mac), "Raspberry Pi Foundation");
  const textLease = status.leases.find((l) => l.hostname === "mock-text-client");
  assert.equal(textLease.clientIdType, 0);
  assert.equal(textLease.clientIdText, "mock-printer");
  const rawLease = status.leases.find((l) => l.hostname === "mock-raw-client");
  assert.equal(rawLease.clientIdType, 2);
  assert.deepEqual(plain(rawLease.clientIdBytes), ["6d", "6f", "63", "6b", "2d", "69", "64"]);
  assert.equal(cfg.scopes[0].options.length, 1, "モックにオプション行を含む");
  assert.equal(cfg.scopes[1].leaseType, "bind-only");
  assert.equal(cfg.scopes[1].fallback, 1);
  assert.ok(cfg.scopes[0].excepts.length >= 1, "モックにexceptを含む");
  const allText = P.MOCK.config + P.MOCK.status + P.MOCK.arp;
  assert.ok(!/192\.168\.(?!1\.)/.test(allText), "モックは 192.168.1.0/24 のみ");
});

test("静的チェック: 外部リソースなし / innerHTML不使用 / 必須仕様の痕跡", () => {
  assert.ok(!/innerHTML/.test(all), "innerHTML を使わない");
  assert.ok(!/https?:\/\//.test(html + css + appJs + coreJs), "外部URLを参照しない");
  const scriptSrcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(scriptSrcs,
    ["/custom/custom_gui_lib.js", "i18n.js", "oui-data.js", "core.js", "app.js"],
    "読み込み順: custom_gui_lib -> i18n -> oui-data -> core -> app");
  assert.ok(appJs.includes("getSessionId()"), "セッションIDを使う");
  assert.ok(appJs.includes('"#" + window.getSessionId()'),
    "セッションID行に # を付ける（無いと506になる、実機確認済み）");
  assert.ok(appJs.includes('"/custom/execute"'), "executeへPOSTする");
  assert.ok(appJs.includes('TextDecoder("shift_jis")'), "Shift_JISで読む");
  assert.ok(all.includes("?mock=1"), "モックモードの案内がある");
  assert.ok(!all.includes("スコープの追加・編集・削除は未対応"),
    "スコープ編集未対応の表記が残っていない");
  assert.ok(all.includes("リース情報が消去されます"),
    "スコープ再定義でリースが消える警告がある");
  assert.ok(all.includes("古いファームウェアでは消える場合があります"),
    "古いファームウェアでバインドが消える警告がある");
  assert.ok(html.includes('id="add-scope-btn"'), "スコープ追加導線がある");
  assert.ok(html.includes('id="scope-dialog"'), "スコープ編集ダイアログがある");
});


// ---- スコープ編集 ----

test("/24以外: /25・/23スコープのパース・マップ・検証", () => {
  const cfg = P.parseConfig([
    "dhcp scope 1 192.168.1.2-192.168.1.126/25 gateway 192.168.1.1",
    "dhcp scope 2 10.10.0.2-10.10.1.254/23 gateway 10.10.0.1",
    "dhcp scope 3 172.16.0.2-172.16.0.126/255.255.255.128 gateway 172.16.0.1",
  ].join("\n"));
  assert.equal(cfg.scopes[0].netmask, "25");
  assert.equal(cfg.scopes[1].netmask, "23");
  assert.equal(cfg.scopes[2].netmask, "255.255.255.128");
  assert.equal(P.parseNetmask(cfg.scopes[2].netmask).prefix, 25);

  const map25 = P.buildAddressMap(cfg.scopes[0], [], [], []);
  assert.equal(map25.total, 125);
  assert.equal(map25.truncated, false);
  assert.equal(map25.cells[0].ip, "192.168.1.2");
  assert.equal(map25.cells[124].ip, "192.168.1.126");

  const map23 = P.buildAddressMap(cfg.scopes[1], [], [], []);
  assert.equal(map23.total, 509);
  assert.equal(map23.truncated, false);
  assert.equal(map23.cells[508].ip, "10.10.1.254", "第3オクテットをまたいでも連続する");

  // /25 のサブネット境界をまたぐ範囲はエラー
  const cross = P.validateScopeInput({
    id: 9, start: "192.168.1.100", end: "192.168.1.200", netmask: "25",
    excepts: "", gateway: "192.168.1.1", expire: "", maxexpire: "",
    leaseType: "bind-priority", fallback: "",
  }, { scopes: [], binds: [] });
  assert.equal(cross.ok, false);
  assert.match(cross.errors.join("\n"), /またいでいます/);

  // /23 内で第3オクテットをまたぐ範囲は正常
  const ok23 = P.validateScopeInput({
    id: 9, start: "10.10.0.100", end: "10.10.1.100", netmask: "23",
    excepts: "", gateway: "10.10.0.1", expire: "", maxexpire: "",
    leaseType: "bind-priority", fallback: "",
  }, { scopes: [], binds: [] });
  assert.equal(ok23.ok, true, ok23.errors.join("\n"));
});

const scopeCtx = () => {
  const cfg = P.parseConfig(CONFIG);
  return { cfg, ctx: { scopes: cfg.scopes, binds: cfg.binds } };
};
const scope1Input = (overrides = {}) => ({
  id: 1, start: "192.168.1.2", end: "192.168.1.191", netmask: "24",
  excepts: "192.168.1.2-192.168.1.9, 192.168.1.100",
  gateway: "192.168.1.1", expire: "72:00", maxexpire: "96:00",
  leaseType: "bind-priority", fallback: "",
  ...overrides,
});

test("ネットマスク / expire / except のパース", () => {
  assert.equal(P.parseNetmask("24").prefix, 24);
  assert.equal(P.parseNetmask("/24").token, "24");
  assert.equal(P.parseNetmask("255.255.255.0").prefix, 24);
  assert.equal(P.parseNetmask("255.255.255.0").dotted, "255.255.255.0");
  assert.equal(P.parseNetmask("255.0.255.0"), null, "非連続マスクは弾く");
  assert.equal(P.parseNetmask("33"), null);
  assert.equal(P.parseNetmask(""), null);

  assert.equal(P.parseExpireValue("").minutes, 4320);
  assert.equal(P.parseExpireValue("").raw, null);
  assert.equal(P.parseExpireValue("4320").minutes, 4320);
  assert.equal(P.parseExpireValue("72:00").minutes, 4320);
  assert.equal(P.parseExpireValue("1:30").raw, "1:30");
  assert.equal(P.parseExpireValue("infinity").minutes, Infinity);
  assert.equal(P.parseExpireValue("0").error, true);
  assert.equal(P.parseExpireValue("1:99").error, true);
  assert.equal(P.parseExpireValue("abc").error, true);

  const ex = P.parseExceptInput("192.168.1.10, 192.168.1.2-192.168.1.9 192.168.1.10-192.168.1.12");
  assert.deepEqual(plain(ex.errors), []);
  assert.deepEqual(plain(ex.excepts),
    [{ start: "192.168.1.2", end: "192.168.1.12" }], "ソート・マージされる");
  assert.ok(P.parseExceptInput("192.168.1.9-192.168.1.2").errors.length >= 1);
  assert.ok(P.parseExceptInput("not-an-ip").errors.length >= 1);
});

test("configパース: dhcp scope option を表示用に拾う", () => {
  const { cfg } = scopeCtx();
  assert.equal(cfg.scopes[0].options.length, 1);
  assert.equal(cfg.scopes[0].options[0].text, "dns=192.168.1.1");
  assert.equal(cfg.scopes[1].options.length, 0);
});

test("スコープ検証: 変更なし / lease typeのみ / 本体変更の差分判定", () => {
  const { cfg, ctx } = scopeCtx();
  const editCtx = { ...ctx, editingId: 1 };

  const same = P.validateScopeInput(scope1Input(), editCtx);
  assert.equal(same.ok, true, same.errors.join("\n"));
  assert.deepEqual(plain(same.changes),
    { bodyChanged: false, leaseTypeChanged: false, changed: false });
  assert.deepEqual(plain(P.buildScopeCommands(cfg.scopes[0], same.normalized)), []);

  // expire を分表記に変えても意味が同じなら本体変更にしない
  const sameExpire = P.validateScopeInput(scope1Input({ expire: "4320" }), editCtx);
  assert.equal(sameExpire.changes.bodyChanged, false);

  const leaseOnly = P.validateScopeInput(
    scope1Input({ leaseType: "bind-only", fallback: "2" }), editCtx);
  assert.equal(leaseOnly.ok, true, leaseOnly.errors.join("\n"));
  assert.deepEqual(plain(leaseOnly.changes),
    { bodyChanged: false, leaseTypeChanged: true, changed: true });
  assert.deepEqual(plain(P.buildScopeCommands(cfg.scopes[0], leaseOnly.normalized)),
    ["dhcp scope lease type 1 bind-only fallback=2"],
    "lease typeのみなら再定義しない");

  const body = P.validateScopeInput(scope1Input({ end: "192.168.1.180" }), editCtx);
  assert.equal(body.ok, true, body.errors.join("\n"));
  assert.equal(body.changes.bodyChanged, true);
  assert.match(body.warnings.join("\n"), /リース情報が消去されます/);
  assert.match(body.warnings.join("\n"), /古いファームウェアでは消える場合があります/);
  assert.deepEqual(plain(P.buildScopeCommands(cfg.scopes[0], body.normalized)), [
    "dhcp scope 1 192.168.1.2-192.168.1.180/24 except 192.168.1.2-192.168.1.9 192.168.1.100" +
    " gateway 192.168.1.1 expire 72:00 maxexpire 96:00",
  ]);

  // bind-only → bind-priority は解除コマンド
  const toPriority = P.validateScopeInput({
    id: 2, start: "192.168.1.192", end: "192.168.1.254", netmask: "24",
    excepts: "", gateway: "192.168.1.1", expire: "infinity", maxexpire: "",
    leaseType: "bind-priority", fallback: "",
  }, { ...ctx, editingId: 2 });
  assert.equal(toPriority.ok, true, toPriority.errors.join("\n"));
  assert.deepEqual(plain(P.buildScopeCommands(cfg.scopes[1], toPriority.normalized)),
    ["no dhcp scope lease type 2"]);
});

test("スコープ検証: 重複 / 範囲外バインド / except / expire / fallback", () => {
  const { ctx } = scopeCtx();
  const editCtx = { ...ctx, editingId: 1 };

  const overlap = P.validateScopeInput(scope1Input({ end: "192.168.1.200" }), editCtx);
  assert.equal(overlap.ok, false);
  assert.match(overlap.errors.join("\n"), /スコープ 2.*重複/);

  // 範囲を縮めて既存バインド（.20 text / .30-.39 range）が外れる
  const orphan = P.validateScopeInput(scope1Input({ end: "192.168.1.15" }), editCtx);
  assert.equal(orphan.ok, false);
  assert.match(orphan.errors.join("\n"), /既存予約が収まりません/);
  assert.match(orphan.errors.join("\n"), /192\.168\.1\.20/);
  assert.match(orphan.errors.join("\n"), /192\.168\.1\.30-192\.168\.1\.39/);

  // except に既存バインド .10 を入れる
  const exceptBind = P.validateScopeInput(
    scope1Input({ excepts: "192.168.1.10" }), editCtx);
  assert.equal(exceptBind.ok, false);
  assert.match(exceptBind.errors.join("\n"), /except内/);

  const exceptOutside = P.validateScopeInput(
    scope1Input({ excepts: "192.168.1.220" }), editCtx);
  assert.equal(exceptOutside.ok, false);
  assert.match(exceptOutside.errors.join("\n"), /except.*範囲の外/);

  const expireOrder = P.validateScopeInput(
    scope1Input({ expire: "100:00", maxexpire: "72:00" }), editCtx);
  assert.equal(expireOrder.ok, false);
  assert.match(expireOrder.errors.join("\n"), /expire は maxexpire 以下/);

  const expireInf = P.validateScopeInput(
    scope1Input({ expire: "infinity", maxexpire: "" }), editCtx);
  assert.equal(expireInf.ok, false, "maxexpire空欄=72:00なので infinity は超える");

  const badFallback = P.validateScopeInput(
    scope1Input({ leaseType: "bind-only", fallback: "99" }), editCtx);
  assert.equal(badFallback.ok, false);
  assert.match(badFallback.errors.join("\n"), /fallbackスコープ 99 が存在しません/);

  const selfFallback = P.validateScopeInput(
    scope1Input({ leaseType: "bind-only", fallback: "1" }), editCtx);
  assert.equal(selfFallback.ok, false);

  const gwOutsideSubnet = P.validateScopeInput(
    scope1Input({ gateway: "192.168.2.1" }), editCtx);
  assert.equal(gwOutsideSubnet.ok, false);
  assert.match(gwOutsideSubnet.errors.join("\n"), /サブネット.*外/);

  const crossSubnet = P.validateScopeInput(
    scope1Input({ start: "192.168.1.2", end: "192.168.2.10" }), editCtx);
  assert.equal(crossSubnet.ok, false);
  assert.match(crossSubnet.errors.join("\n"), /サブネット.*またいで/);

  const netBroadcast = P.validateScopeInput(
    scope1Input({ start: "192.168.1.0", end: "192.168.1.191" }), editCtx);
  assert.match(netBroadcast.warnings.join("\n"), /ネットワークアドレス/);
});

test("スコープ追加: コマンド生成と番号重複", () => {
  const { ctx } = scopeCtx();
  const add = P.validateScopeInput({
    id: 3, start: "192.168.2.2", end: "192.168.2.100", netmask: "255.255.255.0",
    excepts: "", gateway: "192.168.2.1", expire: "", maxexpire: "",
    leaseType: "bind-only", fallback: "1",
  }, ctx);
  assert.equal(add.ok, true, add.errors.join("\n"));
  assert.deepEqual(plain(P.buildScopeCommands(null, add.normalized)), [
    "dhcp scope 3 192.168.2.2-192.168.2.100/255.255.255.0 gateway 192.168.2.1",
    "dhcp scope lease type 3 bind-only fallback=1",
  ]);

  const dup = P.validateScopeInput({
    id: 1, start: "192.168.2.2", end: "192.168.2.100", netmask: "24",
    excepts: "", gateway: "", expire: "", maxexpire: "",
    leaseType: "bind-priority", fallback: "",
  }, ctx);
  assert.equal(dup.ok, false);
  assert.match(dup.errors.join("\n"), /すでに使われています/);
});

test("スコープ削除: 順序 / ブロック条件", () => {
  const { cfg } = scopeCtx();

  // スコープ1: バインド（範囲形式含む）→ オプション → lease type → スコープ
  // ただしスコープ2のfallback先なのでブロックされる
  const blockedByFallback = P.buildScopeDeleteCommands(cfg.scopes[0], cfg.scopes, cfg.binds);
  assert.equal(blockedByFallback.ok, false);
  assert.match(blockedByFallback.blockers.join("\n"), /fallback 先/);

  const noFallback = cfg.scopes.map((s) => ({ ...s, fallback: null }));
  const plan = P.buildScopeDeleteCommands(cfg.scopes[0], noFallback, cfg.binds);
  assert.equal(plan.ok, true, plan.blockers.join("\n"));
  assert.deepEqual(plain(plan.commands), [
    "no dhcp scope bind 1 192.168.1.10",
    "no dhcp scope bind 1 192.168.1.11",
    "no dhcp scope bind 1 192.168.1.20",
    "no dhcp scope bind 1 192.168.1.30-192.168.1.39",
    "no dhcp scope option 1 dns=192.168.1.1",
    "no dhcp scope lease type 1",
    "no dhcp scope 1",
  ]);

  // 最後の1スコープは削除ブロック
  const lastScope = P.buildScopeDeleteCommands(cfg.scopes[0], [cfg.scopes[0]], cfg.binds);
  assert.equal(lastScope.ok, false);
  assert.match(lastScope.blockers.join("\n"), /最後のスコープ/);

  // スコープ2の "*" 形式バインドも識別子付きで削除できる
  const wildcard = P.buildScopeDeleteCommands(cfg.scopes[1], cfg.scopes, cfg.binds);
  assert.equal(wildcard.ok, true, wildcard.blockers.join("\n"));
  assert.deepEqual(plain(wildcard.commands), [
    "no dhcp scope bind 2 192.168.1.200",
    "no dhcp scope bind 2 192.168.1.201",
    "no dhcp scope bind 2 * text synthetic-wildcard",
    "no dhcp scope lease type 2",
    "no dhcp scope 2",
  ]);
});

test("スコープ照合: present / absent / バインド保持", () => {
  const { cfg, ctx } = scopeCtx();
  const edit = P.validateScopeInput(scope1Input({ end: "192.168.1.180" }),
    { ...ctx, editingId: 1 });
  assert.equal(edit.ok, true, edit.errors.join("\n"));

  const afterConfig = CONFIG.replace(
    "dhcp scope 1 192.168.1.2-192.168.1.191/24",
    "dhcp scope 1 192.168.1.2-192.168.1.180/24");
  const after = P.parseConfig(afterConfig);
  assert.equal(P.verifyScopePresent(after.scopes, edit.normalized), true);
  assert.equal(P.verifyScopePresent(cfg.scopes, edit.normalized), false);
  assert.equal(P.verifyBindsPreserved(cfg.binds, after.binds, 1), true);

  const wiped = P.parseConfig(afterConfig
    .split("\n").filter((l) => !l.startsWith("dhcp scope bind 1")).join("\n"));
  assert.equal(P.verifyBindsPreserved(cfg.binds, wiped.binds, 1), false,
    "バインドが消えたら照合で検出する");

  assert.equal(P.verifyScopeAbsent(cfg.scopes, cfg.binds, 1), false);
  const deleted = P.parseConfig(CONFIG.split("\n")
    .filter((l) => !/dhcp scope (1 |lease type 1|bind 1|option 1)/.test(l)).join("\n"));
  assert.equal(P.verifyScopeAbsent(deleted.scopes, deleted.binds, 1), true);
});


// ---- ベンダー / i18n / テーマ / レイアウト ----

test("ベンダー照合: 既知OUI / ローカル管理 / 未登録", () => {
  assert.equal(P.vendorForMac("b8:27:eb:00:00:01"), "Raspberry Pi Foundation");
  assert.equal(P.vendorLabel("b8:27:eb:00:00:01"), "Raspberry Pi Foundation");
  assert.equal(P.isLocallyAdministeredMac("02:00:00:00:00:01"), true);
  assert.equal(P.isLocallyAdministeredMac("aa:bb:cc:00:00:01"), true);
  assert.equal(P.vendorLabel("02:00:00:00:00:01"), "ランダムMAC（ローカル管理）");
  assert.equal(P.vendorForMac("00:ff:fe:00:00:01"), "");
  assert.equal(P.vendorLabel("00:ff:fe:00:00:01"), "不明");
  assert.equal(P.vendorForMac("not-a-mac"), "");
  assert.equal(P.vendorLabel(""), "");
  // 検索対象にベンダー名が含まれる
  const leases = [{ ip: "192.168.1.52", mac: "b8:27:eb:00:00:12", hostname: "mock-pi", scopeId: 1 }];
  assert.equal(P.filterLeases(leases, "raspberry").length, 1);
  assert.equal(P.filterLeases(leases, "Raspberry Pi Foundation").length, 1);
});

test("i18n: 辞書キー完全性と切替", () => {
  const jaKeys = Object.keys(P.STRINGS.ja).sort();
  const enKeys = Object.keys(P.STRINGS.en).sort();
  assert.deepEqual(enKeys, jaKeys, "JA/EN両方に全キーがある");
  assert.ok(jaKeys.length > 150);
  P.setLanguage("ja");
  assert.equal(P.t("scopesHeading"), "スコープ一覧");
  assert.equal(P.formatRemaining(Infinity), "無期限");
  P.setLanguage("en");
  assert.equal(P.getLanguage(), "en");
  assert.equal(P.t("scopesHeading"), "Scopes");
  assert.equal(P.t("addBind"), "Add reservation");
  assert.equal(P.formatRemaining(Infinity), "Unlimited");
  assert.equal(P.vendorLabel("02:00:00:00:00:01"),
    "Random MAC (locally administered)");
  // 検証メッセージも英語になる
  const cfg = P.parseConfig(CONFIG);
  const bad = P.validateBindInput(
    { scopeId: 1, ip: "999.1.1.1", mac: "xyz" },
    { scopes: cfg.scopes, binds: cfg.binds, leases: [] });
  assert.match(bad.errors.join("\n"), /IP address format is invalid/);
  P.setLanguage("ja");
  assert.equal(P.t("scopesHeading"), "スコープ一覧");
});

test("静的チェック: レイアウト順 / 言語・テーマトグル", () => {
  const order = ["scopes-heading", "map-heading", "leases-heading",
    "binds-heading", "arp-heading", "help-heading"]
    .map((id) => html.indexOf(`aria-labelledby="${id}"`));
  assert.ok(order.every((v) => v >= 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order,
    "スコープ→マップ→リース→予約→ARP→ヘルプの順");
  assert.ok(html.includes('id="lang-select"'), "言語トグルがある");
  assert.ok(html.includes('id="theme-btn"'), "テーマトグルがある");
  assert.ok(css.includes('data-theme="dark"'), "手動DarkテーマCSSがある");
  assert.ok(css.includes('data-theme="light"'), "手動LightテーマCSSがある");
  assert.ok(css.includes("prefers-color-scheme: dark"), "自動テーマ（OS追従）がある");
  assert.ok(appJs.includes("dhcp-panel-theme"), "テーマをlocalStorageに保存する");
  assert.ok(appJs.includes("dhcp-panel-lang"), "言語をlocalStorageに保存する");
  assert.ok(appJs.includes("navigator.language"), "初期言語はnavigator.language");
  assert.ok(ouiJs.includes('"2026-11-21"'), "OUI出典の取得時期をメタに明記");
  assert.ok(!/https?:\/\/(?!standards-oui\.ieee\.org)/.test(all), "外部URL参照はOUI出典コメントのみ");
});

// ---- 予約識別子タイプ拡張 ----

const bindCtx = (overrides = {}) => {
  const cfg = P.parseConfig(CONFIG);
  return {
    cfg,
    ctx: { scopes: cfg.scopes, binds: cfg.binds, leases: [], useClientId: true, ...overrides },
  };
};

test("バインド各形式: パース / 検証 / コマンド生成 / 削除コマンド", () => {
  const cfg = P.parseConfig([
    "dhcp scope 1 192.168.1.2-192.168.1.191/24 gateway 192.168.1.1",
    "dhcp scope bind 1 192.168.1.30-192.168.1.39 b8:27:eb:*",
    "dhcp scope bind 1 * ethernet aa:bb:cc:00:00:07",
    "dhcp scope bind 1 * 02 6d 6f 63 6b",
  ].join("\n"));
  const pool = cfg.binds.find((b) => b.kind === "oui-pool");
  assert.equal(pool.idType, "oui");
  assert.equal(pool.oui, "b8:27:eb");
  assert.equal(pool.ipMode, "range");
  assert.equal(pool.editable, true);
  assert.equal(P.buildDeleteCommand(pool),
    "no dhcp scope bind 1 192.168.1.30-192.168.1.39");
  const starEth = cfg.binds.find((b) => b.ipMode === "any" && b.idType === "ethernet");
  assert.equal(P.buildDeleteCommand(starEth),
    "no dhcp scope bind 1 * ethernet aa:bb:cc:00:00:07");
  const starRaw = cfg.binds.find((b) => b.ipMode === "any" && b.idType === "raw");
  assert.equal(P.buildDeleteCommand(starRaw),
    "no dhcp scope bind 1 * 02 6d 6f 63 6b");

  const { ctx } = bindCtx();
  const cases = [
    [{ idType: "text", ip: "192.168.1.70", textId: "mock-user-1" },
     "dhcp scope bind 1 192.168.1.70 text mock-user-1"],
    [{ idType: "raw", ip: "192.168.1.71", rawHex: "02:6d:6f:63:6b" },
     "dhcp scope bind 1 192.168.1.71 02 6d 6f 63 6b"],
    [{ idType: "ipcp", ip: "192.168.1.72" },
     "dhcp scope bind 1 192.168.1.72 ipcp"],
    [{ idType: "oui", ip: "192.168.1.80", ipEnd: "192.168.1.89", oui: "b827eb" },
     "dhcp scope bind 1 192.168.1.80-192.168.1.89 b8:27:eb:*"],
    [{ idType: "text", ipMode: "any", textId: "mock-any" },
     "dhcp scope bind 1 * text mock-any"],
    [{ idType: "ethernet", ipMode: "any", mac: "aa:bb:cc:00:00:70" },
     "dhcp scope bind 1 * ethernet aa:bb:cc:00:00:70"],
  ];
  for (const [input, command] of cases) {
    const r = P.validateBindInput({ scopeId: 1, ...input }, ctx);
    assert.equal(r.ok, true, `${command}: ${r.errors.join("\n")}`);
    assert.equal(P.buildBindCommand(r.normalized, true), command);
    assert.equal(P.verifyBindPresent(
      P.parseConfig(`dhcp scope 1 192.168.1.2-192.168.1.191/24\n${command}`).binds,
      r.normalized), true, `照合: ${command}`);
  }
});

test("バインド各形式: 検証エラーとuse-clientid不整合警告", () => {
  const { ctx } = bindCtx();
  const badText = P.validateBindInput(
    { scopeId: 1, idType: "text", ip: "192.168.1.70", textId: "has space" }, ctx);
  assert.equal(badText.ok, false);
  const badRaw = P.validateBindInput(
    { scopeId: 1, idType: "raw", ip: "192.168.1.70", rawHex: "01a" }, ctx);
  assert.equal(badRaw.ok, false, "奇数桁は弾く");
  const shortRaw = P.validateBindInput(
    { scopeId: 1, idType: "raw", ip: "192.168.1.70", rawHex: "01" }, ctx);
  assert.equal(shortRaw.ok, false, "typeのみは弾く");
  const badOui = P.validateBindInput(
    { scopeId: 1, idType: "oui", ip: "192.168.1.80", ipEnd: "192.168.1.89", oui: "b8:27" }, ctx);
  assert.equal(badOui.ok, false);
  const rangeOrder = P.validateBindInput(
    { scopeId: 1, idType: "oui", ip: "192.168.1.89", ipEnd: "192.168.1.80", oui: "b8:27:eb" }, ctx);
  assert.equal(rangeOrder.ok, false);
  const rangeOutside = P.validateBindInput(
    { scopeId: 1, idType: "oui", ip: "192.168.1.180", ipEnd: "192.168.1.200", oui: "b8:27:eb" }, ctx);
  assert.equal(rangeOutside.ok, false);

  const cidOff = P.validateBindInput(
    { scopeId: 1, idType: "text", ip: "192.168.1.70", textId: "mock-user" },
    { ...ctx, useClientId: false });
  assert.equal(cidOff.ok, true);
  assert.match(cidOff.warnings.join("\n"), /use-clientid が無効/);
  const chaddrOn = P.validateBindInput(
    { scopeId: 1, idType: "mac", ip: "192.168.1.70", mac: "aa:bb:cc:00:00:70" }, ctx);
  assert.match(chaddrOn.warnings.join("\n"), /use-clientid が有効/);
});

test("識別子同一視の重複検出（ethernet / raw01 / text / raw00）", () => {
  const { ctx } = bindCtx();
  // 既存 ethernet aa:bb:cc:00:00:01 と raw 01+MAC は同一
  const rawDup = P.validateBindInput(
    { scopeId: 1, idType: "raw", ip: "192.168.1.70", rawHex: "01 aa bb cc 00 00 01" }, ctx);
  assert.equal(rawDup.ok, false);
  assert.match(rawDup.errors.join("\n"), /識別子.*予約/);
  // 既存 text synthetic-printer と raw 00+ASCII は同一
  const hex = [..."synthetic-printer"]
    .map((c) => c.charCodeAt(0).toString(16)).join(" ");
  const textDup = P.validateBindInput(
    { scopeId: 1, idType: "raw", ip: "192.168.1.71", rawHex: "00 " + hex }, ctx);
  assert.equal(textDup.ok, false);
  // OUIプール範囲が既存予約IPと重なる
  const poolOverlap = P.validateBindInput(
    { scopeId: 1, idType: "oui", ip: "192.168.1.5", ipEnd: "192.168.1.15", oui: "b8:27:eb" }, ctx);
  assert.equal(poolOverlap.ok, false);
  // ipcp は複数可
  const ipcp1 = P.validateBindInput(
    { scopeId: 1, idType: "ipcp", ip: "192.168.1.72" }, ctx);
  assert.equal(ipcp1.ok, true, ipcp1.errors.join("\n"));
});

// ---- UI修正（削除ボタン移動 / チェックボックス / IEEE RA） ----

test("削除ボタンは編集ダイアログ内、予約一覧行には無い", () => {
  const dialogStart = html.indexOf('id="bind-dialog"');
  const dialogEnd = html.indexOf('id="scope-dialog"');
  const dialogHtml = html.slice(dialogStart, dialogEnd);
  assert.ok(dialogHtml.includes('id="bind-delete"'), "編集ダイアログに削除ボタン");
  assert.ok(dialogHtml.includes('class="danger"'), "削除ボタンは危険色");
  assert.ok(appJs.includes('$("bind-delete").hidden = !existingBind'),
    "追加時は削除ボタンを隠す");
  assert.ok(appJs.includes('$("bind-delete").addEventListener("click"'),
    "削除ボタンにハンドラがある");
  // 予約一覧の描画コードに削除ボタン生成が残っていない
  const bindsRender = appJs.slice(appJs.indexOf("function renderBinds()"),
    appJs.indexOf("function renderMap()"));
  assert.ok(!bindsRender.includes('t("delete")'), "予約一覧行に削除ボタンなし");
  assert.ok(!bindsRender.includes("confirmDeleteBind"), "一覧から直接削除しない");
  // スコープ一覧の削除は維持
  const scopesRender = appJs.slice(appJs.indexOf("function renderScopes()"),
    appJs.indexOf("function bindForLease"));
  assert.ok(scopesRender.includes("confirmDeleteScope"), "スコープ削除は維持");
});

test("チェックボックス配置: 横並び左寄せCSS", () => {
  assert.ok(html.includes('class="field checkbox-field" id="bind-noip-field"'));
  assert.ok(/\.field input\[type="checkbox"\] \{ width: auto/.test(css),
    "チェックボックスに width:100% を適用しない");
  assert.ok(/\.field\.checkbox-field label \{[^}]*display: flex/.test(css));
  assert.ok(/\.field\.checkbox-field label \{[^}]*justify-content: flex-start/.test(css));
});

test("IEEE RA短縮表示", () => {
  assert.equal(P.vendorDisplayName("IEEE Registration Authority"),
    "IEEE RA（詳細不明）");
  P.setLanguage("en");
  assert.equal(P.vendorDisplayName("IEEE Registration Authority"),
    "IEEE RA (sub-allocated)");
  P.setLanguage("ja");
  assert.equal(P.vendorDisplayName("Raspberry Pi Foundation"),
    "Raspberry Pi Foundation", "通常ベンダーはそのまま");
  assert.equal(P.vendorDisplayName(""), "");
  // 88:c9:b3 は IEEE RA 配下（実機で確認された例）
  assert.equal(P.vendorForMac("88:c9:b3:00:00:01"), "IEEE Registration Authority");
  assert.equal(P.vendorLabel("88:c9:b3:00:00:01"), "IEEE RA（詳細不明）");
});


test("ping / スイープ機能が存在しない（静的確認）", () => {
  const removed = [
    'id="sweep-btn"', "runSweep", "runPing", "pingButton", "actionCellWithPing",
    "buildSweepCommands", "buildPingCommands", "validateSweepRange",
    "parseSweepResult", "parsePingSummary", "newlyDiscoveredIps",
    "sweep.lua", "sweep-result.txt", "discoveredIps",
    "pingResults", "helpSweep", "sweepButton", "pingButton:",
  ];
  for (const needle of removed) {
    assert.ok(!all.includes(needle), needle + " が残っていない");
  }
  // ARP表示とアドレスマップは維持される
  assert.ok(html.includes('id="arp-table"'), "ARP一覧がある");
  assert.ok(html.includes('id="map-grid"'), "アドレスマップがある");
});

test("ファイル分離: index.html は骨格のみ / 参照ファイルが存在する", () => {
  assert.ok(html.length < 30000, "index.html は数十KB以下: " + html.length);
  assert.ok(!html.includes("<style"), "CSSは style.css に分離");
  assert.ok(html.includes('<link rel="stylesheet" href="style.css">'));
  assert.ok(!html.includes("OUI_DATA"), "OUIデータは oui-data.js に分離");
  assert.ok(!html.includes("Raspberry Pi Foundation"), "ベンダー名は index.html に無い");
  assert.ok(!/var STRINGS/.test(html), "辞書は i18n.js に分離");
  for (const src of [css, i18nJs, ouiJs, coreJs, appJs]) {
    assert.ok(src.length > 1000, "分離ファイルが空でない");
  }
  assert.ok(ouiJs.includes("DHCP_PANEL_OUI"));
  assert.ok(i18nJs.includes("DHCP_PANEL_I18N"));
  assert.equal(P.OUI_META.snapshot, "2026-11-21");
  assert.ok(P.OUI_META.entries > 40000);
});

test("oui-data.js 未配置でも core が動作しベンダーは不明になる", () => {
  const bare = { console };
  bare.globalThis = bare;
  vm.createContext(bare);
  vm.runInContext(i18nJs, bare);
  vm.runInContext(coreJs, bare); // oui-data.js を読み込まない
  assert.equal(bare.DhcpPanel.OUI_META, null);
  assert.equal(bare.DhcpPanel.vendorForMac("b8:27:eb:00:00:01"), "");
  assert.equal(bare.DhcpPanel.vendorLabel("b8:27:eb:00:00:01"), "不明");
  assert.equal(bare.DhcpPanel.t("scopesHeading"), "スコープ一覧");
});
