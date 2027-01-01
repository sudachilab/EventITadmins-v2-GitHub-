# EventITadmins 開発引継書

## 作業場所と保護事項

- Gitルート: `C:\Users\haruy\Downloads\EventITadmins-main (2)`
- アプリ本体: `EventITadmins-main\`
- 既存の未コミット変更を維持すること。今回の作業ではcommit、push、deploy、本番接続・読み取り・同期、IAMやGitHub設定の変更をしていない。
- `firestore.rules` と既存EventIT本体は変更していない。共有 `demo-eventitadmins` Emulatorデータは保持。Rulesテストは毎回固有projectを使用し、そのテストデータだけを後片付けする。
- `pages-public/` はローカル生成物で、公開成果物として登録・デプロイしない。

## 実装状況

- JSON参加者インポートは schemaVersion 1、新規作成のみ。participantsと必要なcreator_authを同一Firestore transactionで処理し、既存レコードの更新・削除、受付・QR・カード割当・セッション・集合・点呼データの変更をしない。
- ローカルインポートブリッジは認証済み管理者、固定の `demo-eventitadmins`、loopback Emulatorに限定。通常のPages成果物へローカル専用ログイン資材を含めない。
- EventIT同期はGitHub Actions手動専用。既定の `dry-run` は同期フラグOFFでも候補数のみを出し、書き込まない。`sync` は明示確認、対象repository/`main`、`PARTICIPANT_SYNC_ENABLED=true` を要求する。両方の実行に `eventit-participant-sync` Environmentの承認を要求する構成。同期先はtransactionで存在確認し、新規文書のみcreate、既存は内容にかかわらずスキップ。更新・削除権限は不要。WIF認証・project ID検査・個人情報を出さないログを実装済み。
- 同期の参加者任意項目（SNS名、年齢、都道府県、メッセージ、同意状態、作成日時、質問）は未設定/nullをEventITadmins側でnullに正規化する。これはアプリAPIが既に提供する欠損値の扱いに合わせたもの。必須の `creatorName`、`authCode`、`name` およびcreator_authレコードは検証し、型不整合時は書込み前に拒否する。
- `EventITadmins-main/DEPLOYMENT.md` にPages公開、Emulator、WIF、手動同期、運用上の制約を記載。

## 確認結果

- Auth/Firestore Emulator (`127.0.0.1:9099`, `127.0.0.1:8080`) を使った `npm test`: **54件成功、失敗0、スキップ0**。以前スキップされていたFirestore Rules、JSON import、ローカル認証ブリッジのEmulatorテストも実行済み。
- EventITの既存アプリ契約に沿う合成Firestoreスナップショット（participantsのcamelCase項目、Timestamp、creator_authのauthCode/creatorName/expiresAt/used、任意値の欠損）をEmulatorで同期。dry-runは書込なし、新規作成、既存データ不変更、再実行時のスキップを確認。
- QR発行からID token付きAPI呼出しによる受付・集合・点呼、進行プレビュー、リクエスト冪等性までをAuth/Firestore Emulatorの結合テストで確認。
- `node --check` と `git diff --check` 成功。YAML/actionlintパーサーは環境にないためWorkflowは目視検査のみ。実際のGitHub Environment承認動作は未確認。
- 本番データ、GitHub Actions上のWIF接続・dry-run・同期は試していない。

## 管理者による残作業（コード変更では行わない）

本番アクセス・IAM変更・同期有効化が禁止されていたため、下記は未実施。個別承認までは本番公開・接続しないこと。

1. **実データ互換性の最終確認:** Emulatorの合成テストは既存アプリのフィールド契約を再現したもので、EventIT本番文書は読んでいない。権限を持つ管理者が個人情報/authCodeを除いた実フィールド名・型・欠損を照合し、相違時はコード/fixtureを修正してEmulatorテストを再実行する。
2. **IAM権限のリスク承認:** EventIT側 `datastore.entities.get/list` はプロジェクト全体の読み取り、EventITadmins側 `datastore.entities.get/create` はFirestore全体の読み取り・新規作成で、コレクション単位に制限できない。管理者が範囲を承認し最小権限を設定する。拒否する場合は同期を使わない。鍵は作成しない。
3. **GitHub同期Environment:** `eventit-participant-sync` のRequired reviewersとDeployment branches=`main`、WIF Provider条件・SA委任・Repository Variables・main保護を管理者が設定/確認する。Workflow YAMLだけではEnvironment保護は有効にならない。
4. **管理者dry-run:** 上記承認後、Actionsの既定dry-runをEnvironment承認のもとで実行し、作成候補・スキップ数だけ確認する。これは本番全件読み取りであり、この作業では未実行。
5. **同期実行承認:** 作成対象を承認した場合だけ、管理者が `PARTICIPANT_SYNC_ENABLED=true` にして `sync` を手動実行し、完了後 `false` に戻す。既存文書は更新されないため、既存参加者へのsource変更反映は別途承認された運用が必要。
6. **Pages/Firebase管理設定:** [DEPLOYMENT.md](EventITadmins-main/DEPLOYMENT.md) の本番公開手順に従い、Pages Source、`github-pages` Environment保護、Firebase Web設定・承認ドメイン、Rules/Indexes、初期Ownerを確認する。公開・Rules適用は個別承認後に管理者が実施する。

## 次回のローカル検証

```powershell
cd EventITadmins-main\functions
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
$env:FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099"
$env:GCLOUD_PROJECT = "demo-eventitadmins"
npm test
Remove-Item Env:FIRESTORE_EMULATOR_HOST, Env:FIREBASE_AUTH_EMULATOR_HOST, Env:GCLOUD_PROJECT
```

Emulator統合テストはAuth/Firestore Emulatorをloopback (`127.0.0.1:9099`, `127.0.0.1:8080`) で起動して実行する。Rulesテストは毎回ランダムなproject IDを使い、その隔離projectのデータだけを消去する。`demo-eventitadmins` の既存データは消去しない。

## 禁止事項

- 明示承認なしの本番Firestoreアクセス・同期・公開・デプロイ。
- 明示承認なしのIAM、GitHub Secrets/Variables、Rules、Indexesの変更。
- commit、push、既存EventIT本体の改修、Firestore Rules変更。
- Emulator全データ消去、または受付・QR・カード割当・セッション・集合・点呼データの変更。
- JSON、個人情報、authCode、秘密鍵、認証情報をログ・成果物・GitHubへ出力または登録すること。
