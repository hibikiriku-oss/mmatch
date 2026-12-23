# 2026-12-23 PC不要監査・修整引継ぎ

対象: `feature/group-chat-engine`  
監査対象コミット: `15832edd526cf26582514714cc693915024850e7`  
DB対象: Preview Supabase `ejrprzejzypjkpcynhtf` の読み取り専用確認  
Production: 変更なし。SQL実行・migration適用・deployなし。

## 実施済みの読み取り監査

### 1. レッスン完了・異議申し立て
- Previewの `lesson_applications` に完了報告・完了時刻・異議申し立て列は存在しない。
- Preview DBにレッスン専用完了／異議申し立てRPCは存在しない。
- 現行管理者異議申し立てAPIは `completion_dispute_admin_cases.match_id` を起点とする演奏案件専用で、レッスン申込単位には流用できない。
- したがって、完了列、レッスン専用RPC、管理者ケース／アクション、API、画面、Cronを一体で追加する必要がある。

### 2. グループチャット
- 現行APIはレッスン申込の `status='matched'` のみで参加資格を判断し、完了済み申込を読み取り専用にする処理がない。
- DBトリガー `guard_group_chat_message_insert()` も `matched` のみを確認し、完了状態を確認しない。
- 現行トリガーはメンバー行を先にロックする。完了・取消処理と競合させないため、完了系RPCと共通のロック順序を設計し直す必要がある。アプリ側チェックだけの修正では不十分。

### 3. レッスン取消・返金・通知
- `cancel_lesson_application_with_refund` は共通mutation gate取得後、申込行→募集行の順でロックする。
- 取消RPCの完了済み判定は旧 `status='completed'` に依存しており、承認済み仕様の `completed_at` と異議申し立て状態を判定しない。
- 取消RPCにOutbox通知登録はなく、取消APIもOutbox drainを呼び出さない。
- `refund_coin_transaction` のsource ID・冪等性検証と二重返金防止は現状維持する。返金処理自体は変更対象にしない。

### 4. 募集住所更新・更新通知
- 募集詳細GETは `address` を返す。
- 募集更新APIは `address` を受け取らず、`update_lesson_offer_with_levels` RPCにも住所引数・更新処理がない。
- 更新通知トリガーは住所と募集statusの変更を比較していない。
- API、RPC、通知トリガーを同じmigrationで整合させる必要がある。

### 5. LINE通知Outbox
- Preview DBのOutboxはイベントID固定、recipient user ID紐付け、lease tokenによるfencing、再試行上限8回、指数バックオフを実装している。
- claim時に退会・LINE未連携アカウント宛てのpending/processing通知をfailedへ移す。
- complete/retryはIDとlease tokenの両方を要求する。
- PreviewのACL確認では、Outboxテーブルへのanon/authenticated/service_role直接権限は表示されず、enqueue/claim/complete/retry RPCのEXECUTEはservice_roleのみ。
- 管理者向け失敗一覧・安全な手動再送UIは確認できない。手動再送を追加する場合は送信済み再送禁止、recipient再検証、イベント冪等性を維持する必要がある。

### 6. Cron
- `/api/cron/auto-complete` は演奏案件の `complete_match_with_fee` を呼ぶ。レッスン完了処理には流用しない。
- `vercel.json` の演奏案件自動完了はUTC 00:00（日本時間09:00）の毎日実行。
- レッスン用は手数料・コイン処理を一切呼ばない専用RPC／Cronを追加する。
- LINE Outbox CronはCRON_SECRET認証後、最大8バッチ×5件、最大45秒でdrainする。

### 7. Preview DB migration履歴
確認できた履歴:
- `20261222112240 sync_production_schema_20261222`
- `20261222112408 align_public_table_permissions_with_production_20261222`
- `20261222121016 20261222_001_group_chat_engine`

DB実体にはOutbox・グループチャット関連テーブル／関数／トリガーが存在する。migration履歴だけを根拠にオブジェクトの不存在を判断しない。今後のmigrationは実DB定義と照合して作成する。

## 承認済み仕様として維持すること
- 教師・生徒双方の完了報告で即時完了。
- 片側報告のみなら最初の報告から7日後に自動完了。
- 異議申し立て中は完了保留。
- 完了済み生徒はチャット履歴閲覧可・投稿不可。他の未完了生徒と教師は継続投稿可。
- 完了済みレッスンは退会を妨げない。
- 完了処理でコイン徴収・Stripe処理・レッスン料金徴収を行わない。
- 完了時も `lesson_applications.status='matched'` を維持し、完了判定は `completed_at` を使う。
- 管理者が「未完了」と判定した場合、両方の旧報告時刻をリセットして再報告可能にする。
- 既存返金RPCは変更しない。

## PCなしで安全に完了したこと
- Preview DBのスキーマ、関数、トリガー、ACL、migration履歴の読み取り確認。
- GitHub対象コミットのAPI、Cron、Outbox、グループチャットmigration、管理者異議申し立てAPIの静的確認。
- 修整が必要な箇所と依存関係、ロック順序上の注意点を特定。

## PCが使えるまで保留する修整
これらはDBスキーマ変更を伴うため、正式migration作成・Preview適用・postflightをまとめて実施する。DBへの直接SQL実行や、migrationを介さない本番修正は行わない。

1. レッスン完了列・専用RPC・7日Cron・通知Outbox連携。
2. レッスン異議申し立てテーブル／RPC／管理者API・画面。
3. チャットAPIとDBトリガーの完了状態チェックおよび共通ロック順序統一。
4. 退会判定で完了済みレッスンを除外。
5. 取消RPCに `completed_at`／異議申し立てガードと取消通知Outbox登録を追加し、APIからOutbox drain。
6. 募集住所更新をAPI・RPC・通知トリガーへ追加。
7. 通知失敗の管理者確認・安全な再送機能。

## 変更・検証していないこと
- GitHubアプリケーションコードの修正・build・test。
- SupabaseへのSQL実行・migration適用。
- Vercel設定変更・deploy。
- LINE実機検証。
- Productionへのアクセス・変更。

**判定:** PCなしで可能な読み取り監査は今回の対象範囲で完了。DBと密結合したコード修整は、Preview用migrationとセットで行う必要があるため安全上保留。Productionは未変更。
