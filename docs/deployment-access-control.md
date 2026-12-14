# アプリ配布・アクセス制限運用ガイド

Skopos Publisher を VPS やクラウド環境へ公開し、チーム・組織向けに配布する際のアクセス制限設計およびデータ保護の運用仕様です。

---

## 1. データ保護原則（クライアント完結・サーバー非保存）

Skopos Publisher は、**文書データをサーバーのディスクやデータベースに一切保存しない（クライアント完結）設計**を採用しています。VPS／クラウドへ公開して運用する場合も、この設計原則を維持してください。

### データの保存範囲とサーバーの役割

| 項目 | 保存・処理場所 | サーバー側での保持 |
| :--- | :--- | :--- |
| Markdown 本文・フロントマター | ブラウザ内 IndexedDB（`idb-keyval`） | **なし** |
| インライン画像・共通画像ライブラリ | ブラウザ内 IndexedDB（`idb-keyval`） | **なし** |
| UI 設定・カスタム NG ワード・ファイル名規則 | ブラウザ内 IndexedDB（`idb-keyval`） | **なし** |
| PDF 生成・組版処理 | ブラウザ内（Paged.js・ブラウザ印刷機能） | **なし** |
| アプリケーション本体（HTML / JS / CSS / 静的資産） | Next.js `standalone` サーバー | 配信用静的資産のみ |

### サーバー侵害時のリスク極小化

- 本アプリは文書保存用の API ルートやサーバー側 DB を持たず、編集中の原稿や画像がサーバーへ送信・永続化されることはありません。
- これにより、**万一公開サーバーやコンテナが侵害された場合でも、サーバー側から利用者の機密文書・画像が漏洩するリスクを極小化**できます。
- ただし、サーバー侵害によって配信される HTML / JavaScript 自体が改ざんされた場合はクライアント側へ影響が及ぶため、以下の防御策を必ず併用してください。
  - リバースプロキシ／Zero Trust によるアクセス制限と HTTPS 終端
  - OS・Docker・リバースプロキシの継続的なセキュリティアップデート
  - コンテナの非 root 実行（`Dockerfile` の `nextjs` ユーザーを維持）
  - 独自改修による文書保存 API・外部 DB・外部送信処理の追加禁止

> [!NOTE]
> 複数人が同一の端末・ブラウザプロファイルを共有して利用する場合は、IndexedDB がプロファイル単位で共有されるため、ブラウザプロファイルを分離するか、利用終了時に左サイドバーの「文書」タブから「全ドキュメントを消去・初期化」を実行してください。なお、「全ドキュメントを消去・初期化」で削除されるのは文書と独立画像のみであり、共通画像（ロゴ・表紙・裏表紙）は保持されるため、共有端末ではあわせて左サイドバーの「画像」タブ（共通画像）から「共通画像を全削除」も実行してください。

---

## 2. 公開時の基本ネットワーク設計

1. **アプリ本体を直接インターネットに露出しない**
   Next.js サーバー（ポート `3000`）はループバックアドレス（`127.0.0.1`）またはプライベートネットワークにのみバインドし、必ず前段のリバースプロキシ／トンネル経由で配信します。
   ```bash
   docker run -d --restart unless-stopped \
     -p 127.0.0.1:3000:3000 \
     --name skopos-publisher \
     skopos-publisher
   ```
2. **HTTPS（TLS）を必須化する**
   Basic 認証の資格情報保護および改ざん防止のため、Let's Encrypt やマネージド証明書で TLS 終端を行い、HTTP は HTTPS へリダイレクトします（HSTS の設定を推奨）。
3. **アプリのセキュリティヘッダーを維持する**
   アプリ側（`next.config.ts` / `src/lib/security-headers.ts`）で `Content-Security-Policy`、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Permissions-Policy` を付与しています。リバースプロキシ側でこれらを削除・弱体化しないでください。

---

## 3. アクセス制限の設計パターン

運用規模や組織の認証基盤に応じて、以下のパターンから選択・組み合わせてください。

| パターン | 想定ユースケース | 主なメリット | 主な注意点 |
| :--- | :--- | :--- | :--- |
| **A. Nginx + Basic 認証（＋IP 制限）** | VPS 単体・小規模チーム | 構築が容易で外部サービス依存が少ない | ユーザー増減時のパスワード管理・ローテーション運用が必要 |
| **B. Cloudflare Access（Zero Trust）** | 社内 IdP 連携・中〜大規模チーム | SSO / MFA / 監査ログ対応。Tunnel 併用で VPS の公開ポート不要 | Cloudflare アカウントおよびドメイン管理が必要 |
| **C. VPN / クラウド閉域構成** | インターネット公開を避けたい環境 | 攻撃対象面を最小化（WireGuard / Tailscale / Private ALB / IAP 等） | 利用者端末への VPN クライアント導入等が必要 |

### パターン A: Nginx リバースプロキシ（HTTPS + Basic 認証 + IP 制限）

VPS 上で Nginx をリバースプロキシとして配置し、TLS 終端・Basic 認証・送信元 IP 制限を行います。

1. **認証ファイルの作成（bcrypt 推奨）**
   ```bash
   sudo apt install apache2-utils
   sudo htpasswd -cB /etc/nginx/.htpasswd_skopos <username>
   sudo chmod 640 /etc/nginx/.htpasswd_skopos
   sudo chown root:www-data /etc/nginx/.htpasswd_skopos
   ```

2. **Nginx 設定例**
   ```nginx
   server {
       listen 80;
       server_name publisher.example.com;
       return 301 https://$host$request_uri;
   }

   server {
       listen 443 ssl;
       http2 on;
       server_name publisher.example.com;
       server_tokens off;

       ssl_certificate     /etc/letsencrypt/live/publisher.example.com/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/publisher.example.com/privkey.pem;
       add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

       # アクセス制限（IP 制限と Basic 認証の両方を要求する場合は satisfy all）
       satisfy all;
       allow 203.0.113.0/24;   # 許可する社内固定 IP / VPN 出口 IP
       deny all;

       auth_basic "Restricted Access";
       auth_basic_user_file /etc/nginx/.htpasswd_skopos;

       location / {
           proxy_pass http://127.0.0.1:3000;
           proxy_http_version 1.1;
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
       }
   }
   ```
   - 固定 IP を持たないリモート利用者を含む場合は、`allow` / `deny` を外して強固なパスワードの Basic 認証（＋Fail2ban による総当たり対策）とするか、パターン B（Cloudflare Access）または VPN を利用してください。

### パターン B: Cloudflare Access（Zero Trust）＋ Cloudflare Tunnel

社内 IdP（Google Workspace / Microsoft Entra ID / Okta 等）やメールワンタイムパスコードによる認証を前段に配置する構成です。

1. **Cloudflare Tunnel（`cloudflared`）による非公開接続**
   VPS 上で `cloudflared` を稼働させ、ローカルの `http://127.0.0.1:3000` へトラフィックを転送します。VPS 側のファイアウォールで `80` / `443` / `3000` のインバウンドポートを開放する必要がなく、オリジン IP の露出を防げます。
2. **Access Application / Policy の設定**
   - Cloudflare Zero Trust 管理画面で Self-hosted Application を作成し、対象ホスト名（例: `publisher.example.com`）を指定します。
   - **Allow ポリシー**で許可するメールドメイン、IdP グループ、必要に応じて MFA・クライアント証明書（mTLS）・国／IP 条件を設定します。
   - セッション有効期限（例: 8〜24 時間）を業務要件に合わせて設定します。
3. **運用上の留意点**
   - セッション期限切れ後にページを再読み込みすると再認証画面へ遷移しますが、編集中の文書はブラウザの IndexedDB に自動保存されているため、再認証後も同じオリジンであれば文書データは保持されます。

### パターン C: VPN・クラウド認証プロキシ構成

AWS ALB（OIDC / Cognito 認証）、Google Cloud IAP、Tailscale / WireGuard 等の前段認証・閉域網もそのまま適用できます。本アプリはサーバー側セッションや認証ヘッダーに依存せず動作するため、アプリ側の追加改修なしに認証プロキシ配下へ配置可能です。

---

## 4. 公開前チェックリスト

- [ ] コンテナ／アプリが `127.0.0.1:3000`（またはプライベート IP）のみにバインドされており、外部からポート `3000` に直接到達できない
- [ ] HTTPS が強制されており、HTTP アクセスは HTTPS へリダイレクトされる
- [ ] 未認証アクセスが `401` / `403` または認証プロバイダへのリダイレクトで確実に拒否される
- [ ] ブラウザ開発者ツールの Network タブで、アプリが付与するセキュリティヘッダー（CSP 等）が保持されている
- [ ] サーバー側に文書保存 API や DB が追加されておらず、クライアント完結（IndexedDB のみ）の設計が維持されている
- [ ] コンテナは非 root ユーザー（`nextjs`）で実行され、不要なポート・デバッグ設定が無効化されている
