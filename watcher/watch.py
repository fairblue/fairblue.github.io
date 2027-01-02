#!/usr/bin/env python3
"""ブランド新着ウォッチ 定期検知・メール通知 MVP（Python標準ライブラリのみ）."""

from __future__ import annotations

import argparse
import email.message
import hashlib
import json
import os
import smtplib
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Callable, Mapping, TextIO

USER_AGENT = "BrandNotifyWatcher/1.0 (+https://fairblue.github.io/tools/brand-notify/)"
HTTP_TIMEOUT_SECONDS = 15
MAX_ITEMS_PER_SUBSCRIBER = 10
MAX_SEEN_HASHES_PER_WATCH = 500
ENV_SUBSCRIBERS = "BRAND_NOTIFY_SUBSCRIBERS"
SMTP_ENV_KEYS = ("SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM")


def mask_email(address: str) -> str:
    """ログ出力用にメールアドレスをマスクする（平文を出さない）."""
    raw = str(address or "").strip()
    if "@" not in raw:
        return "***"
    local, domain = raw.split("@", 1)
    if not domain:
        return "***"
    if len(local) <= 1:
        return f"***@{domain}"
    return f"{local[0]}***@{domain}"


def build_query(name: str, keywords: list[str] | None = None) -> str:
    """フロントエンドと同一ルールで Google News 検索クエリを組み立てる."""
    clean_name = str(name or "").strip()
    if not clean_name:
        return ""
    effective: list[str] = []
    seen: set[str] = set()
    for kw in keywords or []:
        clean_kw = str(kw or "").strip()
        if clean_kw and clean_kw != clean_name and clean_kw not in seen:
            seen.add(clean_kw)
            effective.append(clean_kw)
    if not effective:
        return clean_name
    if len(effective) == 1:
        return f"{clean_name} {effective[0]}"
    return f"{clean_name} ({' OR '.join(effective)})"


def build_google_news_rss_url(name: str, keywords: list[str] | None = None) -> str:
    """Google News RSS（日本語・日本向け）の URL を生成する."""
    query = build_query(name, keywords)
    encoded = urllib.parse.quote(query, safe="")
    return f"https://news.google.com/rss/search?q={encoded}&hl=ja&gl=JP&ceid=JP:ja"


def hash_text(value: str) -> str:
    """既出判定・匿名キー用の SHA-256 ハッシュを返す."""
    return hashlib.sha256(value.strip().encode("utf-8")).hexdigest()


def subscriber_state_key(address: str) -> str:
    """状態ファイル内で平文メールアドレスを保持しないための匿名キー."""
    return hash_text(str(address or "").strip().lower())[:16]


def watch_state_key(name: str, keywords: list[str] | None = None) -> str:
    """ウォッチ単位の既出管理キー."""
    return hash_text(build_query(name, keywords))[:16]


def parse_rss_xml(xml_text: str) -> list[dict[str, str]]:
    """Google News RSS XML をパースし title/link/pubDate/source を抽出する."""
    root = ET.fromstring(xml_text)
    items: list[dict[str, str]] = []
    for item_el in root.findall(".//item"):
        title = (item_el.findtext("title") or "").strip()
        link = (item_el.findtext("link") or "").strip()
        pub_date = (item_el.findtext("pubDate") or "").strip()
        source_el = item_el.find("source")
        source = (source_el.text or "").strip() if source_el is not None and source_el.text else ""
        if not link or not title:
            continue
        items.append(
            {
                "title": title,
                "link": link,
                "pubDate": pub_date,
                "source": source,
            }
        )
    return items


def fetch_rss_xml(url: str, timeout: int = HTTP_TIMEOUT_SECONDS) -> str:
    """urllib で公開 RSS フィードを取得する（User-Agent 明記・15秒タイムアウト）."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        charset = resp.headers.get_content_charset() or "utf-8"
        return raw.decode(charset, errors="replace")


def load_state(state_path: Path) -> dict[str, Any]:
    """状態ファイル（state.json）を読み込む。存在しない・破損時は初期構造を返す."""
    if not state_path.exists():
        return {"version": 1, "subscribers": {}}
    try:
        data = json.loads(state_path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("subscribers"), dict):
            return data
    except (OSError, json.JSONDecodeError):
        pass
    return {"version": 1, "subscribers": {}}


def save_state(state_path: Path, state: dict[str, Any]) -> None:
    """状態ファイルを UTF-8 JSON で保存する."""
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(
        json.dumps(state, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )


def detect_new_items(
    items: list[dict[str, str]],
    seen_hashes: list[str] | None,
    notify_first: bool = False,
) -> tuple[list[dict[str, str]], list[str]]:
    """既出ハッシュ一覧と照合し、(通知対象の新着リスト, 更新後の既出ハッシュ一覧) を返す."""
    is_first_run = seen_hashes is None
    existing_list = list(seen_hashes) if seen_hashes is not None else []
    existing_set = set(existing_list)

    new_items: list[dict[str, str]] = []
    updated_hashes = list(existing_list)

    for item in items:
        link_hash = hash_text(item["link"])
        if link_hash in existing_set:
            continue
        existing_set.add(link_hash)
        updated_hashes.append(link_hash)
        if not is_first_run or notify_first:
            new_items.append(item)

    if len(updated_hashes) > MAX_SEEN_HASHES_PER_WATCH:
        updated_hashes = updated_hashes[-MAX_SEEN_HASHES_PER_WATCH:]

    return new_items, updated_hashes


def build_notification_email(items: list[dict[str, str]]) -> tuple[str, str]:
    """日本語の通知メール件名・本文を組み立てる（配信停止案内つき）."""
    count = len(items)
    subject = f"【ブランド新着ウォッチ】新着 {count} 件のお知らせ"
    lines = [
        "ブランド新着ウォッチより、登録中のブランド・トピックの新着情報をお届けします。",
        "",
        f"今回の新着件数：{count}件",
        "",
    ]
    for idx, entry in enumerate(items, start=1):
        watch_name = entry.get("watch_name", "")
        title = entry.get("title", "")
        source = entry.get("source", "")
        pub_date = entry.get("pubDate", "")
        link = entry.get("link", "")

        lines.append(f"{idx}. [{watch_name}] {title}")
        meta_parts = [p for p in (source, pub_date) if p]
        if meta_parts:
            lines.append(f"   媒体・日時：{' / '.join(meta_parts)}")
        lines.append(f"   URL：{link}")
        lines.append("")

    lines.extend(
        [
            "----------------------------------------",
            "※本メールは公開RSSをもとに自動検知しています。すべての新着を保証するものではありません。",
            "※発売日・価格・抽選条件などは必ず各ブランドの公式発表をご確認ください。",
            "配信停止をご希望の場合は、このメールに「配信停止」とご返信ください。",
        ]
    )
    return subject, "\n".join(lines)


def has_smtp_config(env: Mapping[str, str]) -> bool:
    """SMTP 送信に必要な5つの環境変数がすべて設定されているか判定する."""
    return all(bool(str(env.get(key, "")).strip()) for key in SMTP_ENV_KEYS)


def deliver_email(
    to_email: str,
    subject: str,
    body: str,
    env: Mapping[str, str],
    out_stream: TextIO = sys.stdout,
    smtp_factory: Callable[..., Any] = smtplib.SMTP,
) -> str:
    """SMTP 設定が揃っていれば STARTTLS 送信、未設定ならドライラン出力する."""
    masked = mask_email(to_email)
    if not has_smtp_config(env):
        out_stream.write(
            f"[DRY-RUN] 宛先: {masked}\n"
            f"[DRY-RUN] 件名: {subject}\n"
            f"{body}\n"
            "========================================\n"
        )
        return "dry-run"

    host = str(env["SMTP_HOST"]).strip()
    port = int(str(env["SMTP_PORT"]).strip())
    user = str(env["SMTP_USER"]).strip()
    password = str(env["SMTP_PASS"]).strip()
    sender = str(env["SMTP_FROM"]).strip()

    msg = email.message.EmailMessage()
    msg["Subject"] = subject
    msg["From"] = sender
    msg["To"] = to_email
    msg.set_content(body)

    with smtp_factory(host, port, timeout=HTTP_TIMEOUT_SECONDS) as client:
        client.ehlo()
        client.starttls()
        client.ehlo()
        client.login(user, password)
        client.send_message(msg)

    out_stream.write(f"[SENT] 宛先: {masked} / 件名: {subject}\n")
    return "sent"


def parse_subscribers_env(raw_json: str | None) -> list[dict[str, Any]] | None:
    """環境変数 BRAND_NOTIFY_SUBSCRIBERS をパースする。未設定・空なら None を返す."""
    if raw_json is None or not str(raw_json).strip():
        return None
    data = json.loads(raw_json)
    if not isinstance(data, list):
        raise ValueError("BRAND_NOTIFY_SUBSCRIBERS は JSON 配列である必要があります。")
    if len(data) == 0:
        return None
    return data


def run_watch(
    state_path: Path,
    notify_first: bool = False,
    env: Mapping[str, str] | None = None,
    fetcher: Callable[[str], str] = fetch_rss_xml,
    out_stream: TextIO = sys.stdout,
    err_stream: TextIO = sys.stderr,
    smtp_factory: Callable[..., Any] = smtplib.SMTP,
) -> int:
    """定期検知・通知のメイン処理を実行し終了コードを返す."""
    environ = env if env is not None else os.environ
    raw_subscribers = environ.get(ENV_SUBSCRIBERS)

    try:
        subscribers = parse_subscribers_env(raw_subscribers)
    except (json.JSONDecodeError, ValueError) as exc:
        err_stream.write(f"[ERROR] {ENV_SUBSCRIBERS} の形式が不正です: {exc}\n")
        return 1

    if subscribers is None:
        out_stream.write(f"{ENV_SUBSCRIBERS} が未設定のためスキップします。\n")
        return 0

    state = load_state(state_path)
    state_subs = state.setdefault("subscribers", {})

    for sub in subscribers:
        if not isinstance(sub, dict):
            continue
        to_email = str(sub.get("email", "")).strip()
        watches = sub.get("watches", [])
        if not to_email or not isinstance(watches, list):
            continue

        masked = mask_email(to_email)
        sub_key = subscriber_state_key(to_email)
        sub_state = state_subs.setdefault(sub_key, {"watches": {}})
        watch_map = sub_state.setdefault("watches", {})

        collected_notifications: list[dict[str, str]] = []

        for watch in watches:
            if not isinstance(watch, dict) or watch.get("paused"):
                continue
            name = str(watch.get("name", "")).strip()
            if not name:
                continue
            keywords = watch.get("keywords") if isinstance(watch.get("keywords"), list) else []
            url = build_google_news_rss_url(name, keywords)
            w_key = watch_state_key(name, keywords)

            try:
                xml_text = fetcher(url)
                parsed_items = parse_rss_xml(xml_text)
            except Exception as exc:  # noqa: BLE001 - 1ウォッチの失敗で全体を止めない
                err_stream.write(
                    f"[WARN] RSS取得・解析に失敗したためスキップします "
                    f"(subscriber={masked}, watch={name}, error={exc})\n"
                )
                continue

            prev_hashes = watch_map.get(w_key)
            new_items, updated_hashes = detect_new_items(
                parsed_items,
                prev_hashes if isinstance(prev_hashes, list) else None,
                notify_first=notify_first,
            )
            watch_map[w_key] = updated_hashes

            for item in new_items:
                if len(collected_notifications) >= MAX_ITEMS_PER_SUBSCRIBER:
                    break
                entry = dict(item)
                entry["watch_name"] = name
                collected_notifications.append(entry)

        if collected_notifications:
            subject, body = build_notification_email(collected_notifications)
            try:
                deliver_email(
                    to_email=to_email,
                    subject=subject,
                    body=body,
                    env=environ,
                    out_stream=out_stream,
                    smtp_factory=smtp_factory,
                )
            except Exception as exc:  # noqa: BLE001 - 送信失敗時も他登録者を止めない
                err_stream.write(
                    f"[ERROR] メール送信に失敗しました (subscriber={masked}, error={exc})\n"
                )
        else:
            out_stream.write(f"[INFO] 新着通知なし (subscriber={masked})\n")

    save_state(state_path, state)
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """コマンドライン引数を解析する."""
    parser = argparse.ArgumentParser(
        description="ブランド新着ウォッチ 定期検知・メール通知スクリプト"
    )
    parser.add_argument(
        "--state",
        default="state.json",
        help="既出リンクハッシュを保存する状態ファイルパス（既定: state.json）",
    )
    parser.add_argument(
        "--notify-first",
        action="store_true",
        help="初回実行時にも既存フィード記事を通知対象に含める",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    return run_watch(state_path=Path(args.state), notify_first=args.notify_first)


if __name__ == "__main__":
    raise SystemExit(main())
