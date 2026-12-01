# 部署到一台 Linux 服务器

适用于自有 VPS，或是家里闲置的机器。目标是：手机能从外网打开批准页，同时 broker 不对公网暴露任何可写接口。

## 0. 前置

- Ubuntu 22.04 / 24.04，1C1G 起步
- Node 22+
- 一个能解析到这台机器的域名，例如 `mayfly.example.com`
- （推荐）Tailscale，把云电脑和 broker 放进同一个 tailnet

## 1. 起服务

```bash
git clone <repo> /opt/mayfly && cd /opt/mayfly
node bin/mayfly.mjs serve --port 7419 --host 127.0.0.1
```

第一条命令先手动跑一遍，确认输出正常。数据落在 `~/.mayfly/`（`state.json`、`secrets.enc`、`audit.jsonl`、`master.key`）。

初始化：

```bash
node bin/mayfly.mjs init
```

打印的链接在**同一台机器的浏览器**里打开即可（localhost 是合法 WebAuthn 源）。远程机器可以在本地做 SSH 端口转发：

```bash
ssh -L 7419:127.0.0.1:7419 you@vps
# 然后本地打开 http://localhost:7419/approve?...
```

## 2. systemd

`/etc/systemd/system/mayfly.service`：

```ini
[Unit]
Description=Mayfly credential broker
After=network-online.target

[Service]
Type=simple
User=mayfly
WorkingDirectory=/opt/mayfly
Environment=MAYFLY_PUBLIC_ORIGIN=https://mayfly.example.com
ExecStart=/usr/bin/node /opt/mayfly/bin/mayfly.mjs serve --port 7419 --host 127.0.0.1
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=/home/mayfly/.mayfly
CapabilityBoundingSet=
AmbientCapabilities=

[Install]
WantedBy=multi-user.target
```

```bash
sudo useradd -r -m -d /home/mayfly mayfly
sudo chown -R mayfly:mayfly /opt/mayfly /home/mayfly
sudo systemctl enable --now mayfly
```

`MAYFLY_PUBLIC_ORIGIN` **必须设**。不设的时候 broker 会跳过 origin 校验——那是一个安全降级，只应出现在本机演示。

## 3. Caddy 反代

`/etc/caddy/Caddyfile`：

```
mayfly.example.com {
    reverse_proxy 127.0.0.1:7419
    header {
        Strict-Transport-Security "max-age=31536000"
        X-Frame-Options "DENY"
    }
}
```

```bash
sudo systemctl reload caddy
```

Caddy 自动签证书。批准页必须 HTTPS——WebAuthn 的硬性要求，没有例外。

## 4. 防火墙

```bash
sudo ufw default deny incoming
sudo ufw allow 22/tcp
sudo ufw allow 80,443/tcp
sudo ufw enable
```

7419 不对外。它只监听 127.0.0.1。

## 5. 云电脑怎么连

两条路，选一条：

**A. Tailscale（推荐）**

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

在 tailnet 里给 broker 一个固定名，然后：

```bash
mayfly enroll --name claude-01 --server http://mayfly:7419
```

注意：通过 tailnet 的 `http://mayfly:7419` 打开批准页时，hostname 是 `mayfly`，WebAuthn 的 RP ID 也会是 `mayfly`。要在云电脑的浏览器里完成注册/批准，这个短名必须能解析且是合法域名格式。最稳的做法是用 `https://mayfly.example.com` 访问批准页，`--server` 指向 tailnet 地址只用于 API。

实践中建议：**API 走 tailnet，批准页走公网 HTTPS 域名**。两者的 rpId 都以浏览器实际访问的 hostname 为准。

**B. 只用公网 HTTPS**

```bash
mayfly enroll --name claude-01 --server https://mayfly.example.com
```

把 7419 通过反代暴露出去时，务必确认 `MAYFLY_PUBLIC_ORIGIN` 已设置，并且 Caddy 只代理必要路径。

## 6. 验证

```bash
curl -s https://mayfly.example.com/ | head -20     # 控制台应能打开
node bin/mayfly.mjs status --server https://mayfly.example.com
```

再看一眼审计：

```bash
tail -n 20 ~/.mayfly/audit.jsonl
```

## 7. 备份

需要备份的只有 `~/.mayfly/` 整个目录。其中 `master.key` 与 `secrets.enc` 必须一起备份，分开存等于都废掉。

`audit.jsonl` 建议单独同步到对象存储——它是防抵赖的那一份。

## 8. 升级

```bash
cd /opt/mayfly && git pull && sudo systemctl restart mayfly
```

`state.json` 结构向后兼容；新增字段都有默认值。
