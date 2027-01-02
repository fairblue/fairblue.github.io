# ブランド新着ウォッチ 通知エンジン（watcher）運用手順

`watcher/watch.py` は、Google News RSS を定期チェックして新着記事をメール通知する MVP スクリプトです。Python 標準ライブラリのみで動作し、外部パッケージのインストールは不要です。

---

## 1. GitHub Actions Secret の設定

リポジトリの **Settings → Secrets and variables → Actions → New repository secret** から以下を登録します。

| Secret 名 | 必須 | 内容・例 |
|---|---|---|
| `BRAND_NOTIFY_SUBSCRIBERS` | 必須（未設定時は正常終了でスキップ） | 登録者リストの JSON 文字列（形式は下記） |
| `SMTP_HOST` | 送信時必須（未設定時はドライラン） | SMTP サーバーホスト名（例：`smtp.gmail.com`） |
| `SMTP_PORT` | 送信時必須 | STARTTLS ポート（例：`587`） |
| `SMTP_USER` | 送信時必須 | SMTP 認証ユーザー名 |
| `SMTP_PASS` | 送信時必須 | SMTP アプリパスワード等 |
| `SMTP_FROM` | 送信時必須 | 差出人メールアドレス（例：`Brand Notify <notify@example.com>`） |

### `BRAND_NOTIFY_SUBSCRIBERS` の JSON 形式

```json
[
  {
    "email": "subscriber@example.com",
    "watches": [
      {
        "name": "Nike Air Max",
        "keywords": ["新作", "発売日", "抽選"],
        "frequency": "each"
      },
      {
        "name": "YOASOBI",
        "keywords": ["ライブ", "ツアー"],
        "frequency": "daily"
      }
    ]
  }
]
```

- `SMTP_*` の5つがすべて揃っている場合のみ `STARTTLS` で実送信します。1つでも欠けている場合はドライランとなり、マスク済み宛先とメール本文を標準出力に表示します。
- `BRAND_NOTIFY_SUBSCRIBERS` が未設定または空配列 `[]` の場合、`watch.py` は「未設定のためスキップ」と出力して終了コード `0` で終了します。

---

## 2. 登録者情報（個人情報）の保管方法

1. **リポジトリへ平文コミット禁止**：
   - 登録者のメールアドレスや `BRAND_NOTIFY_SUBSCRIBERS` の生データは、絶対に Git リポジトリ内のファイルに保存しないこと。
   - 必ず GitHub Actions Secrets（または暗号化されたパスワードマネージャ）のみで管理する。
2. **ログと状態ファイルの保護**：
   - `watch.py` は標準出力・エラー出力のすべてでメールアドレスをマスク（例：`a***@example.com`）し、平文を出力しない。
   - 既出リンク管理用の `state.json` も、登録者キー・リンクともに SHA-256 ハッシュのみを保存するため、平文メールアドレスは含まれない。
3. **申込受付からの反映手順**：
   - `velvet-orbit-317@muse.ai` に申込メールが届いたら、内容（無料枠5件以内・不適切な内容でないか）を確認する。
   - 登録者の JSON エントリを `BRAND_NOTIFY_SUBSCRIBERS` Secret へ追加・更新する。
   - 初回実行時は既存記事を既出として記録するだけで大量送信しない設計のため、そのまま次回の定期実行を待つか手動実行（`workflow_dispatch`）で初期化する。

---

## 3. 配信停止の扱い

- 送信するすべての通知メール末尾に「配信停止をご希望の場合は、このメールに『配信停止』とご返信ください。」を自動挿入する。
- 登録者から配信停止（または登録削除）の返信を受領したら、**速やかに以下の手順を実行する**：
  1. GitHub Secrets の `BRAND_NOTIFY_SUBSCRIBERS` から該当登録者のオブジェクトを削除して保存する。
  2. 次回実行時から該当者への通知が完全に止まる。必要に応じてキャッシュ（`state.json`）も削除する。
  3. 登録者へ「配信停止・登録削除を完了しました」と返信する。
- 収集したメールアドレスは新着通知および試験運用連絡の目的のみに使用し、第三者提供は行わない。

---

## 4. ローカル実行・単体テスト

```bash
# 単体テスト（ネットワーク不要）
cd watcher
python3 -m unittest -v

# Secret 未設定時のスキップ確認
python3 watch.py

# ドライラン動作確認（初回記録＋通知テスト）
BRAND_NOTIFY_SUBSCRIBERS='[{"email":"test@example.com","watches":[{"name":"Nike Air Max","keywords":["新作"],"frequency":"each"}]}]' \
  python3 watch.py --state /tmp/test_state.json --notify-first
```

---

## 5. GitHub Actions への配置

`watcher/brand-notify.yml` をリポジトリの `.github/workflows/brand-notify.yml` にコピーし、上記の Secrets を設定すると毎時実行（`0 * * * *`）が有効になります。
