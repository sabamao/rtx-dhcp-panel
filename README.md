# RTX DHCP管理パネル（カスタムGUI）

[English README](README.en.md)

ヤマハRTシリーズのカスタムGUI機能に組み込むDHCP管理パネルです。
DHCPスコープ・リース・予約（バインド）・ARPを1画面で確認でき、
予約やスコープの追加/編集/削除まで、コマンドプレビューと確認付きで
ブラウザから行えます。

外部サーバーや外部リソース（CDN等）には依存しません。パネル一式を
ルーターのRTFSに置くだけで動作します。

> 状態: v0.1。**RTX1300 Rev.23.00.19 で実機検証済み**
> （表示取得、バインド追加・削除の書き込み経路まで確認）。
> それ以外の機種・ファームウェアでは未検証です。

**モックデモ（合成データ、ブラウザでそのまま触れます）:**
<https://sabamao.github.io/rtx-dhcp-panel/?mock=1>

## スクリーンショット

メイン画面（ダークテーマ、日本語。モックモードの合成データ）:

![メイン画面（ダーク・日本語）](docs/screenshots/main-dark-ja.png)

予約の編集ダイアログ（実行コマンドのプレビュー付き）:

![予約編集ダイアログ](docs/screenshots/bind-edit-dialog-ja.png)

ライトテーマ・英語表示:

![メイン画面（ライト・英語）](docs/screenshots/main-light-en.png)

## 特徴

- **スコープ一覧＋アドレスマップ**: スコープの使用状況と、アドレスごとの
  状態（空き / リース中 / 予約のみ / 予約+リース中 / ARPのみ / 除外）を
  色分け表示。スコープ一覧の直下にマップを表示します。
- **リース一覧**: 検索（IP / MAC / ホスト名 / ベンダー）、列ソート対応。
  行からその端末の識別子を引き継いで予約フォームを開けます。
- **予約（バインド）一覧と編集**: 追加・編集・削除を、入力検証・重複チェック・
  実行コマンドプレビュー・適用後の再取得照合付きで行えます。
  識別子タイプは全形式に対応します。
  - ethernet（MACアドレス）
  - text（文字列ID、Client-Identifier type 0x00）
  - 生Client-Identifier（16進列）
  - ipcp
  - OUIプール（`xx:xx:xx:*` ＋ IP範囲）
  - IP固定なし（`*`、主に bind-only スコープの許可リスト用）
- **スコープの追加・編集・削除**: 範囲・except・gateway・expire・
  lease type（bind-priority / bind-only / fallback）に対応。
  本体再定義時はリース情報が消去される旨を警告し、lease type のみの
  変更では再定義しません。最後の1スコープは削除できません。
- **ARP一覧**: DHCPリースは無いがARP表に現れているアドレス
  （静的IP設定の端末や、リース切れ後も通信している端末）を表示し、
  そのまま予約へ進めます。
- **MACベンダー変換**: IEEE MA-Lレジストリを `oui-data.js` に同梱し、
  ベンダー名を表示します。ランダムMAC（ローカル管理）の判定付きです。
- **日本語 / 英語切り替え**、**Light / Dark / 自動テーマ切り替え**
  （選択はブラウザに保存されます）。
- **`save` は手動**: 設定変更は running-config に適用され、保存は
  明示的なボタン操作でのみ行います（自動保存しません）。
- **モックモード**: `?mock=1` で合成データのデモ表示になり、
  ルーター無しでも画面確認ができます（書き込みは送信されません）。

### できないこと

- DHCPオプション（dns/domain等）の編集（表示のみ。スコープ削除時は
  あわせて削除されます）
- ping / traceroute（カスタムGUIから直接実行できないコマンドのため）

## 導入要件

### 対応機種・ファームウェア

- カスタムGUI機能に対応したヤマハRTシリーズが対象です
  （RTX1300 / RTX840 / RTX1220 / RTX1210 / RTX830 / NVR510 / NVR700W 等）。
- **実機検証済みは RTX1300 Rev.23.00.19 のみ**です。他機種では
  未検証のため、動作しない可能性があります。特に次の機種差に注意してください。
  - `user attribute` の administrator 属性: RTX1300 / RTX840 は
    `administrator=2`、それ以外の機種は `administrator=on`
  - 無名（anonymous）ユーザー: RTX1300 / RTX840 では使えません
- カスタムGUIは HTTP + Basic認証です。**HTTPS対応ファームウェアの利用を
  推奨します**（RTX1300 は Rev.23.00.20 以降、RTX840 は Rev.23.02.03 以降で
  Web GUI の HTTPS に対応）。

### 必要なもの

- ルーターの管理権限（管理モードに入れること）
- RTFS の空き容量 **約1MB**（パネル一式で約990KB。うち大半が
  `oui-data.js` です）
- ファイル配置の手段（パターンA: TFTPクライアント等。
  Windows標準の `tftp` コマンドでも可 / パターンB: USBメモリ）
- モダンブラウザ（`<dialog>` 要素や `fetch` に対応したもの。
  近年の Chrome / Edge / Firefox / Safari で動作する想定です）

### ファイル構成

全ファイルをルーター上の**同じディレクトリ**に配置してください。

| ファイル | 内容 |
|---|---|
| `index.html` | 骨格（HTML） |
| `style.css` | スタイル |
| `i18n.js` | 日本語/英語辞書 |
| `oui-data.js` | MACベンダー（IEEE OUI）データ。生成物、手編集しない |
| `core.js` | 純粋ロジック（パーサ・検証・コマンド生成） |
| `app.js` | UI（描画・ダイアログ・ルーター通信） |

読み込み順は `i18n.js` → `oui-data.js` → `core.js` → `app.js` です
（`index.html` に記載済み）。`oui-data.js` が無い場合もパネルは動作し、
ベンダー名だけ「不明」表示になります。

## 導入方法（RTX1300 の例）

### 1. ファイルを配置する

配置方法は2通りあります。どちらか一方を選んでください。

- **パターンA（TFTP転送）**: ルーター内蔵フラッシュROM（RTFS）に置く。
  USBメモリを挿しっぱなしにする必要がありません。
- **パターンB（USBメモリ）**: USBメモリ上のファイルをそのまま配信する。
  転送作業が不要な代わり、USBメモリを挿したままにする必要があります。

#### パターンA: TFTP で RTFS へ転送する

管理モードでディレクトリを作成します。

```
make directory /gui
make directory /gui/dhcpgui
```

ファイル転送は TFTP が確実です（RTX1300 Rev.23.00.19 で実機確認済み）。
管理モードで転送元を許可してから、各ファイルを転送します。
以下の `192.168.100.1` はヤマハルーターの工場出荷時デフォルトIPです。
LAN側IPを変更している場合は読み替えてください。

```
# ルーター側（管理モード）
tftp host <転送元IP>
```

```
# 転送元PC側
tftp 192.168.100.1 put index.html /gui/dhcpgui/index.html
tftp 192.168.100.1 put style.css /gui/dhcpgui/style.css
tftp 192.168.100.1 put i18n.js /gui/dhcpgui/i18n.js
tftp 192.168.100.1 put oui-data.js /gui/dhcpgui/oui-data.js
tftp 192.168.100.1 put core.js /gui/dhcpgui/core.js
tftp 192.168.100.1 put app.js /gui/dhcpgui/app.js
```

- 管理パスワードを設定している場合は、転送先パスの末尾に
  `/<管理パスワード>` を付けてください。
- 転送が終わったら、ルーター側で `tftp host none` に戻してください
  （TFTPの受け付けを閉じます）。
- SFTP でも転送できる場合がありますが、`sftpd host` と
  `connection=sftp` の設定が必要なうえ、管理モードで作ったディレクトリへ
  一般ユーザーが書き込めず Permission denied になる場合があります。

#### パターンB: USBメモリに置く

1. PCでUSBメモリに `gui/dhcpgui/` フォルダを作り、6ファイル
   （`index.html`、`style.css`、`i18n.js`、`oui-data.js`、`core.js`、
   `app.js`）をコピーします。ファイル名・フォルダ名に日本語は
   使わないでください（URLに日本語が含まれると動作しません）。
2. USBメモリをルーターのUSBポートに挿します。
3. 手順3の `directory` には `usb1:/gui/dhcpgui` を指定します
   （microSDの場合は `sd1:/gui/dhcpgui`）。

注意点:

- パネルを使う間、USBメモリは挿したままにしてください。抜くと
  パネルが表示されなくなります（ルーターの動作自体には影響しません）。
- USBメモリのファイルシステムは、ルーターが対応する形式
  （FAT32等）でフォーマットしてください。
- USBメモリから RTFS へコピーして使うこともできます。その場合は
  管理モードで `copy usb1:/gui/dhcpgui/index.html /gui/dhcpgui/index.html`
  のように各ファイルをコピーし、手順3ではパターンAと同じ
  `directory=/gui/dhcpgui` を指定します。

### 2. 専用ユーザーを作成する

カスタムGUI専用のユーザーを作成します（パスワードは各自で設定）。

```
login user dhcpgui <password>
user attribute dhcpgui administrator=2 connection=http
```

- **カスタムGUIを割り当てたユーザーは通常のWeb GUIに入れなくなります。**
  普段の管理ユーザーには割り当てず、必ず専用ユーザーを用意してください。
- 設定変更まで行うには administrator 権限が必要です
  （RTX1300 / RTX840 は `administrator=2`、他機種は `administrator=on`）。
- 読み取り専用で使う場合は `administrator=1`（他機種は `off`）に
  してください。その場合、設定変更はできません。

### 3. カスタムGUIを有効化する

```
# パターンA（RTFS）の場合
httpd custom-gui user dhcpgui directory=/gui/dhcpgui index=index.html
# パターンB（USBメモリ）の場合
httpd custom-gui user dhcpgui directory=usb1:/gui/dhcpgui index=index.html

httpd custom-gui use on
```

### 4. ログインして動作確認する

ブラウザで `http://192.168.100.1/` を開き、dhcpgui でログインします。
パネルが表示され、スコープ・リース・予約が取得できれば成功です。

注意点:

- トップページはログインユーザーごとに `/custom/<ユーザー名>/` へ
  振り分けられる仕様です。管理ユーザーの認証では `/custom/dhcpgui/` を
  開けませんし、逆に dhcpgui では通常のWeb GUIを開けません。
- **同じIPアドレスから複数ユーザーで同時ログインできません。**
  通常のWeb GUIに管理ユーザーでログイン中のPCからは、dhcpgui で
  ログインできません。先にログアウトするか（ログインタイマーの
  タイムアウトでも可）、別の端末からアクセスしてください。
- 最初の設定変更時に認証ダイアログがもう一度表示される場合があります
  （管理権限への昇格）。同じユーザー名とパスワードを再入力してください。
  昇格はログインタイマーの間有効です。

### 5. 設定を保存する

動作を確認したら、設定を不揮発メモリーへ保存します。パネル上の
「設定を保存（save）」ボタンでも、CLIの `save` でも構いません。
保存しないと、ルーター再起動時にユーザーとカスタムGUIの設定が
元に戻ります（RTFS上のファイル自体は残ります）。

## アップデート手順

1. 変更されたファイルを上書きする。パターンAは TFTP で同じパスへ
   上書き転送（手順は導入時と同じ。転送後は `tftp host none` に戻す）、
   パターンBはUSBメモリ上のファイルをPCで差し替えて挿し直す。
2. ブラウザで再読み込みする。キャッシュが残る場合があるため、
   Ctrl+F5 等の強制再読み込みを推奨します。

設定（ユーザー・httpd）の変更は不要です。

## OUIデータの更新

IEEE の oui.txt を取得し、生成スクリプトで `oui-data.js` を作り直します。

```
# oui.txt: https://standards-oui.ieee.org/oui/oui.txt
python3 tools/build-oui.py oui.txt
```

出力先は既定で `oui-data.js`（`index.html` と同じ場所）、
スナップショット日付は既定で実行日です（`--snapshot YYYY-MM-DD` で
指定可）。生成後は `oui-data.js` だけをルーターへ転送すれば更新完了です。

## ロールバック（アンインストール）

```
no httpd custom-gui user dhcpgui
httpd custom-gui use off
no login user dhcpgui
delete /gui/dhcpgui/index.html
delete /gui/dhcpgui/style.css
delete /gui/dhcpgui/i18n.js
delete /gui/dhcpgui/oui-data.js
delete /gui/dhcpgui/core.js
delete /gui/dhcpgui/app.js
save
```

## セキュリティ上の注意

- カスタムGUIは HTTP + Basic認証です。**LAN内からのみアクセスできる構成にし、
  インターネット側へ公開しないでください。** `httpd host` でアクセス元を
  絞ることもできます。
- RTX1300 は Rev.23.00.20 以降、RTX840 は Rev.23.02.03 以降で
  Web GUI の HTTPS に対応します。設定変更まで使う場合は
  HTTPS 対応ファームウェアの利用を推奨します。
- `/custom/api`（セッションID不要のREST API）は CSRF対策が無いため、
  このパネルでは使用しません。**有効化もしないでください。**
- 専用ユーザーのパスワードは十分に強いものにしてください。
  このユーザーは設定変更権限を持ちます。
- RTFS は頻繁な書き込みで消耗します。ファイルの更新は
  必要なときだけ行ってください。

## デモモード

`index.html?mock=1` で合成データのデモ表示になります。
全ファイルを同じフォルダに置いたままブラウザで開けば、ルーター無しでも
スクリーンショットや動作確認に使えます。書き込み操作は
コマンドプレビューまでで、どこにも送信されません。

## 開発

- テスト（Node.js が必要）:

  ```
  node --test tests/app.test.mjs
  ```

  パーサ・検証・コマンド生成などの純粋ロジック（`core.js`）を
  合成データで検証します。実機へのアクセスは行いません。
- 仕様の詳細は [SPEC.md](SPEC.md) を参照してください。
- `oui-data.js` は生成物です。手編集せず
  `tools/build-oui.py` で再生成してください。

## ライセンス

[MIT License](LICENSE) です。自由に使用・改変・再配布できます（著作権表示の保持のみ必要）。
なお、本ソフトウェアは無保証です。ルーターの設定変更を伴うため、使用は自己責任でお願いします。

同梱の `oui-data.js` は IEEE Registration Authority の MA-L レジストリ
（<https://standards-oui.ieee.org/oui/oui.txt>）を変換したものです。
