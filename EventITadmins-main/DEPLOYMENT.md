# EventITadmins 本番運用準備・GitHub Pages公開手順

## GitHub Pagesのビルドと公開

- 公開URLは `https://sudachilab.github.io/EventITadmins-v2-GitHub-/` です。リポジトリの `main` ブランチへのpushでGitHub Actionsがビルド・デプロイし、`workflow_dispatch`からの手動実行にも対応します。
- 既存の公開許可リストを使い、ビルド成果物を `pages-public/` に生成します。ソースを変更した後は `npm run pages:build` を実行してください。開発中は `npm run pages:watch` で `html/`、`css/`、`js/` の変更を監視できます。
- GitHub ActionsのRepository secretsに次のFirebase Web設定値を登録してください。ビルド時に `pages-public/js/home/firebase-config.js` へ出力され、ブラウザーから参照できる設定です。秘密鍵やOAuth client secretは登録しないでください。
  - `FIREBASE_API_KEY`
  - `FIREBASE_AUTH_DOMAIN`
  - `FIREBASE_PROJECT_ID`
  - `FIREBASE_APP_ID`
- 必要なActions secretsがない場合、ビルドは失敗し、デプロイされません。
- `pages-public/` は生成物でGit管理対象外です。手編集せず、元の `html/`、`css/`、`js/` を編集してください。公開許可リスト外の `.env`、認証情報、ログ、Rules、Indexes、運用手順書、Functions、開発用ページは成果物に含めません。
- Firebaseのサービスアカウント鍵、秘密鍵、OAuth client secretはActions secretsや公開成果物に置かないでください。Web API keyは公開値ですが、Firebase/Google Cloud側で利用APIや必要な制限を確認してください。
- 公開前の承認を必須にするため、GitHubの `github-pages` EnvironmentにRequired reviewersを設定し、設定完了前はWorkflowを有効化しないでください。Workflowファイル作成だけではGitHubリポジトリのEnvironment保護設定は変更されません。
- GitHubの **Settings > Pages > Build and deployment** でSourceを **GitHub Actions** に設定してください。Workflowの対象ブランチは `main` です。既定ブランチが異なる場合はWorkflowのブランチ名を合わせてください。
- Firebase Hostingは公開先として使用しません。`firebase.json`のHosting設定と `pages-public/` は、Firebase Emulatorでのローカル確認用です。誤操作防止のため、Firebase Hostingのpredeploy hookは公開を拒否します。

## Firebase Console初期設定チェックリスト

Console権限を持つ管理者が、EventIT本体ではなくEventITadmins専用プロジェクトで確認します。

- [ ] プロジェクトIDが `eventitadmins-87e10` であり、EventIT本体と別プロジェクトであることを照合する。
- [ ] Sparkプランであることを確認する。Blazeへの変更、課金設定、Functionsの追加は行わない。
- [ ] Firestoreの既定データベース `(default)` とリージョン `asia-northeast2` を確認する。
- [ ] Firebase AuthenticationでGoogleプロバイダーのみを有効化し、サポートメールを設定する。Microsoftプロバイダーは有効化しない。
- [ ] Authenticationの承認済みドメインに `sudachilab.github.io` を追加する。`/EventITadmins-v2-GitHub-/` のパスは登録しない。カスタムドメインを使う場合はそのホスト名も登録する。
- [ ] Firebase Webアプリの設定からAPI key、Auth domain、Project ID、App IDを取得し、対応するGitHub Actions Repository secretsに登録する。サービスアカウント鍵やOAuth secretは登録しない。
- [ ] OAuth同意画面／ブランド設定が求められた場合はEventITadmins用プロジェクトで設定する。
- [ ] `firestore.rules` と `firestore.indexes.json` をレビューし、適用承認を得る。本作業では本番へ適用していない。

## 初期オーナー登録手順

アプリからの自己昇格はできません。最初のオーナーのみ、信頼されたEventITadminsプロジェクト管理者がConsoleで登録します。

1. GitHub Pages公開後、初期オーナー本人がEventITadminsのログイン画面でGoogleログインします。
2. 未登録案内に表示されたUIDと確認済みメールアドレスを、信頼できるプロジェクト管理者へ安全に伝えます。認証トークンやパスワードは共有しません。
3. 管理者はFirebase ConsoleでEventITadminsの `(default)` Firestoreを開き、コレクション `adminUsers`、ドキュメントIDをそのUIDとして作成します。
4. 次のフィールドを設定します。
   - `active`: boolean `true`
   - `email`: Authentication上の確認済みメールアドレスと完全一致する文字列
   - `role`: string `"owner"`
5. 本人がログインし直し、管理画面へ入れることを確認します。その後、管理者管理画面から必要最小限のユーザーを登録します。

このConsole登録は本番データ作成にあたるため、この準備作業では実施していません。EventIT本体のFirestoreは変更しません。

## リリース前チェックリスト

- [x] 公開許可リストとGitHub Pages専用成果物生成を用意
- [x] `/EventITadmins-v2-GitHub-/` のサブパスに対応した内部遷移とQR URLを生成
- [x] Firebase Web設定をGitHub ActionsのRepository secretsから成果物へ注入
- [x] Actionsでビルド・Pages artifact作成・デプロイするWorkflowを用意
- [ ] Firebase Consoleでプロジェクト、Spark、Firestore、Google Authentication、承認済みドメインを確認
- [ ] Repository secretsを登録し、GitHub PagesのSourceをGitHub Actionsに設定
- [ ] `github-pages` EnvironmentにRequired reviewersを設定し、公開承認ゲートを有効化
- [ ] Rules・Indexesを承認済みの手順で本番適用
- [ ] 初期オーナーをConsole登録し、ログインを確認
- [ ] 公開承認後にGitHub Actionsを実行

## 本番公開手順

1. ローカルEmulatorでFunctionsの全テストを実行し、GitHub Pages成果物のallowlistテストを含め成功を確認します。Auth/Firestore Emulatorがloopbackで起動している状態で、`EventITadmins-main\functions` から `npm test` を実行します。
2. この文書のFirebase Consoleチェックリスト、Pages Source、Firebase Web設定、Rules/Indexes適用承認、初期Owner登録準備を確認します。実行者は、差分にローカル用HTML/JS、Emulator設定、JSON、ログ、秘密情報、`pages-public/` が含まれないことをレビューします。
3. `main` への承認済み変更でPages Workflowがビルドし、`github-pages` Environmentのdeploy jobを待機させます。Required reviewersとDeployment branches (`main`) が管理者設定済みであることを先に確認します。Firebase設定Secretsが未設定ならビルドは失敗し、公開されません。
4. 権限のあるReviewerがビルド成功と公開対象を確認してからdeploy jobを承認します。公開後は管理者がログイン・主要画面の最小限の動作確認を行い、初期Ownerを登録します。公開は本番操作として明示承認後に限ります。

## EventIT参加者情報の読み取り連携

同期はルートの `.github/workflows/sync-participants.yml` から手動実行します。実行モードは読み取り専用の `dry-run` が既定で、明示確認と `eventit-participant-sync` Environmentの承認が必要です。`sync` モードはこれらに加えて `PARTICIPANT_SYNC_ENABLED=true` が必要です。両モードとも対象リポジトリの `main` に限定し、定期実行はありません。dry-runもEventITの全対象文書と同期先の存在確認を行うため、本番データへの読み取り権限が必要です。

GitHubの **Settings > Environments** で `eventit-participant-sync` を作り、Required reviewersを指定し、Deployment branchesを `main` に限定してください。Workflow YAMLにEnvironment名を書くだけでは承認者やブランチ保護は設定されません。管理者がこの保護設定を確認するまで、WIF接続を実行しないでください。

管理者がEventITの実データ構造を個人情報・authCodeなしで照合し、IAM範囲を承認した後、Actionsの **Sync EventIT Participants** でまず既定の `dry-run` と確認 `yes` を選択します。EnvironmentのReviewer承認後、作成候補・スキップ件数だけを確認します。差異や疑義があれば中止してください。実作成が個別承認された場合のみRepository Variable `PARTICIPANT_SYNC_ENABLED` を `true` にし、`sync` と確認 `yes` を選んで手動実行します。完了後は変数を `false` に戻し、件数を確認します。dry-runもEventITの文書を読むため、禁止中は実行してはいけません。

GitHub ActionsのOIDCとWorkload Identity Federation (WIF) を使い、サービスアカウント鍵は作成・保存しません。ソースEventIT (`eventit-b170f`) から `participants` と `creator_auth` を読み、EventITadmins (`eventitadmins-87e10`) の同名コレクションへ同期します。EventIT側には書き込みません。Cloud Functions、Cloud Scheduler、Firebase Hostingは同期に使用しません。

### Google Cloud Consoleの設定

以下は設定手順です。本書の更新だけではGoogle CloudやGitHubの設定は変更されません。

1. WIF用のGoogle Cloudプロジェクトを選び、専用サービスアカウント（例: `github-participant-sync`）を作成します。GoogleのWIF手順ではBilling有効化の確認が必要です。FirebaseのSparkプロジェクトにBillingを関連付けないでください。必要な場合はFirebaseプロジェクトとは別のWIF専用プロジェクトだけで扱い、請求が発生するリソースを作らないでください。サービスアカウント鍵は発行しません。
2. EventITプロジェクトでカスタムロールを作り、`datastore.entities.get` と `datastore.entities.list` のみを含めて専用サービスアカウントに付与します。これは読み取り専用ですが、Firestore IAMではコレクション単位に制限できず、プロジェクト内の文書を読み取れる権限です。
3. EventITadminsプロジェクトで別のカスタムロールを作り、`datastore.entities.get` と `datastore.entities.create` のみを含めて専用サービスアカウントに付与します。dry-runで既存文書の有無を確認し、同期で新規作成するために必要です。更新・削除権限は付与しません。ただし、get/createもコレクション単位に制限できず、Firestore全体に及びます。Admin SDKはSecurity Rulesを迂回するため、この制約を許容できることと `main` の保護を確認するまで有効化しないでください。
4. WIF用プロジェクトでWorkload Identity FederationのPoolとGitHub OIDC Providerを作ります。Issuer URLは `https://token.actions.githubusercontent.com` です。必要な場合はIAM、Resource Manager、IAM Service Account Credentials、Security Token Service APIを有効にします。Googleの[WIF設定手順](https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)を参照してください。属性マッピングは次のとおりです。
   - `google.subject` = `assertion.sub`
   - `attribute.repository_id` = `assertion.repository_id`
   - `attribute.repository_owner_id` = `assertion.repository_owner_id`
   - `attribute.ref` = `assertion.ref`
   - `attribute.workflow_ref` = `assertion.workflow_ref`
5. Providerの属性条件を次の値に限定します。
   `assertion.repository_id == '1485682191' && assertion.repository_owner_id == '315747704' && assertion.ref == 'refs/heads/main' && assertion.workflow_ref == 'sudachilab/EventITadmins-v2-GitHub-/.github/workflows/sync-participants.yml@refs/heads/main'`
6. 専用サービスアカウントに `roles/iam.workloadIdentityUser` を付与し、対象Poolの `attribute.repository_id/1485682191` に限定します。SA鍵の発行や `roles/owner` / `roles/editor` の付与は不要です。`main` に対するレビュー・保護ルールも設定してください。
7. GitHubの **Settings > Secrets and variables > Actions > Variables** に以下を登録します。機密値ではないためRepository Variablesを使い、SecretsやWeb公開用Firebase設定とは分けます。
   - `GCP_WORKLOAD_IDENTITY_PROVIDER`: `projects/<WIF用プロジェクトの数値Project Number>/locations/global/workloadIdentityPools/<Pool ID>/providers/<Provider ID>`
   - `GCP_SYNC_SERVICE_ACCOUNT`: 専用サービスアカウントのメールアドレス
   - `EVENTIT_SOURCE_PROJECT_ID`: `eventit-b170f`
   - `EVENTITADMINS_PROJECT_ID`: `eventitadmins-87e10`
   - `PARTICIPANT_SYNC_ENABLED`: 初期値は `false`。レビューと権限確認後に限り `true` にします。

### 同期動作と制約

- ソース文書パスから決定的なIDを作ります。dry-runは検証後に同期先文書の有無を読み取り、作成候補・既存スキップ件数だけを報告して終了し、書き込みません。syncはトランザクション内で既存文書を読み取り、新しい文書だけを作成します。同じIDが既にあれば内容にかかわらず変更せずスキップするため、既存の受付・チェックイン情報や他の業務データを更新・削除しません。ソース側で後から更新された内容も既存文書へ自動反映しません。
- `creatorName`、`authCode`、`name` と `creator_auth` の認証情報は必須です。参加者の任意項目（SNS名、年齢、都道府県、メッセージ、同意状態、作成日時、質問）が未設定またはnullの場合は、EventITadmins側でnullとして扱います。値が存在する場合は型を検証し、不整合があれば書き込み前に失敗します。
- 同期は個人情報をログへ出さず、件数と時刻のみを記録します。成果物アップロードもありません。
- ソース削除を同期先から削除する処理はありません。参加者をカードやセッションへ割り当てる処理もありません。削除・割当・受付操作は従来の管理画面仕様に従ってください。
- Workflowは手動実行時に全件読み込みを行います。dry-runでもEventIT全件読み取りと同期先の存在確認が発生し、データ量に応じてFirestoreの無料枠を消費します。SparkのままCloud Functions等を追加せずに運用できます。

### JSONインポートのローカルプレビュー

参加者一覧のJSONインポートは、ローカルFirebase Emulator専用です。Firestore Rulesは `participants` の書き込みと `creator_auth` のアクセスを許可していないため、ブラウザーから直接書き込まず、Emulatorに限定したローカルブリッジを使用します。このブリッジはAdmin SDKでRulesを迂回しますが、認証済み・有効な管理者だけを受け付け、固定された `demo-eventitadmins` とloopback Emulatorに接続します。Cloud Functionとしてexportせず、非loopbackの起動・通信は拒否します。

#### 起動・操作

1. 補助ログイン画面を含むローカル専用Pagesビルドを作成します。実行シェルに `FIREBASE_API_KEY`、`FIREBASE_AUTH_DOMAIN`、`FIREBASE_PROJECT_ID`、`FIREBASE_APP_ID` が設定されていないことを確認してください。ビルドは固定のダミー設定を使い、いずれかの値が設定されている場合やGitHub Actions上では拒否されます。
   ```powershell
   $env:LOCAL_EMULATOR_LOGIN = "true"
   npm run pages:build
   Remove-Item Env:LOCAL_EMULATOR_LOGIN
   ```
   通常ビルドとGitHub Actionsの公開成果物にはローカル専用ログイン画面・スクリプトは含まれません。`pages-public/` のローカル生成物をGitHubへ登録しないでください。
2. プロジェクトディレクトリでFirebase Emulatorを起動します。
   ```powershell
   firebase emulators:start --only auth,firestore,hosting --project demo-eventitadmins
   ```
3. 別のPowerShellで同じプロジェクトディレクトリからローカルブリッジを起動します。
   ```powershell
   node functions/scripts/local-participant-import-server.js
   ```
   Auth Emulator (`127.0.0.1:9099`) とFirestore Emulator (`127.0.0.1:8080`) が起動していない場合や、Firebase環境設定がEmulator専用値と異なる場合、ブリッジは起動しません。サービスは `127.0.0.1:8787` のみで待ち受けます。
4. `http://127.0.0.1:5000/local-emulator-login.html` からEmulatorの管理者としてログインし、参加者管理を開きます。ブリッジはログインユーザーのID tokenと `adminUsers/{uid}` の有効状態・メールアドレスを確認します。
5. JSONファイルを選択してプレビューし、内容を確認してから「Emulatorへ新規登録」を押します。未参照の `creator_auth` は登録せずスキップします。

schemaVersion 1の必須項目・型、authCode対応、有効期限、使用済み状態を検証します。同期と同じSHA-256 IDを使い、participantsとcreator_authを1つのFirestore transactionで作成します。一回のtransactionは合計400文書までです。既存文書は作成前に読み取り、同一内容ならスキップし、同じIDで異なる内容なら関連レコードを登録せずエラーにします。transaction自体が失敗した場合は新規作成もすべてロールバックされます。既存文書の更新・削除、カード割当、受付・QR・セッション・集合・点呼データの変更は行いません。

JSONは個人情報を含み得るためローカルだけで扱い、ログ、成果物、GitHubへ出さないでください。本機能は本番Firebaseへの登録経路を持たず、本番管理者データの移行には使用できません。

## ローカルコマンド

```powershell
npm run pages:build
npm run pages:watch
firebase emulators:start --only auth,firestore,hosting --project demo-eventitadmins
```

ローカルHosting Emulatorは `pages-public/` を配信します。Firebase Emulator接続はローカルホストで `?emulator=1` を指定してください。本番資格情報・本番データを使わないでください。Rules Emulatorテストは `functions` ディレクトリで `npm run test:rules` を実行します。
